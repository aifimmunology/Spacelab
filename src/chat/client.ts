import {
  CHAT_SCHEMA_VERSION,
  ChatProtocolError,
  type ChatHealth,
  type ChatRequest,
  type ChatSession,
  type ChatStreamEvent,
  type ViewerActionResultRequest,
  parseChatRequest,
  parseChatSession,
  parseChatStreamEvent,
  parseJsonObject,
} from './protocol';

const DEFAULT_MAX_LINE_LENGTH = 1_000_000;

export interface StreamChatOptions {
  signal?: AbortSignal;
}

export interface ChatClient {
  stream(request: ChatRequest, options?: StreamChatOptions): AsyncIterable<ChatStreamEvent>;
  createSession(signal?: AbortSignal): Promise<ChatSession>;
  deleteSession(conversationId: string, signal?: AbortSignal): Promise<void>;
  cancel(requestId: string, signal?: AbortSignal): Promise<void>;
  reportActionResult(
    requestId: string,
    result: ViewerActionResultRequest,
    signal?: AbortSignal,
  ): Promise<void>;
  health(signal?: AbortSignal): Promise<ChatHealth>;
}

export interface SpatialChatClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  headers?: HeadersInit;
  maxLineLength?: number;
}

export class ChatHttpError extends Error {
  readonly status: number;
  readonly responseBody: string;
  readonly retryable: boolean;

  constructor(status: number, statusText: string, responseBody = '') {
    super(`Chat request failed (${status} ${statusText})`);
    this.name = 'ChatHttpError';
    this.status = status;
    this.responseBody = responseBody;
    this.retryable = status === 408 || status === 429 || status >= 500;
  }
}

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${path}`;
}

async function errorFromResponse(response: Response): Promise<ChatHttpError> {
  let body = '';
  try {
    body = (await response.text()).slice(0, 4_000);
  } catch {
    // The status is sufficient when a response body cannot be read.
  }
  return new ChatHttpError(response.status, response.statusText, body);
}

function parseNdjsonLine(line: string, lineNumber: number): ChatStreamEvent | null {
  let payload = line.trim();
  if (!payload || payload.startsWith(':') || payload.startsWith('event:')) return null;
  if (payload.startsWith('data:')) payload = payload.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;

  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ChatProtocolError(`Invalid NDJSON on line ${lineNumber}: ${detail}`);
  }
  return parseChatStreamEvent(value);
}

async function* decodeNdjson(
  body: ReadableStream<Uint8Array>,
  maxLineLength: number,
): AsyncGenerator<ChatStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lineNumber = 0;
  let complete = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
        buffer = buffer.slice(newlineIndex + 1);
        lineNumber += 1;
        if (line.length > maxLineLength) {
          throw new ChatProtocolError(`NDJSON line exceeds ${maxLineLength} characters`);
        }
        const event = parseNdjsonLine(line, lineNumber);
        if (event) yield event;
        newlineIndex = buffer.indexOf('\n');
      }
      if (buffer.length > maxLineLength) {
        throw new ChatProtocolError(`NDJSON line exceeds ${maxLineLength} characters`);
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      lineNumber += 1;
      if (buffer.length > maxLineLength) {
        throw new ChatProtocolError(`NDJSON line exceeds ${maxLineLength} characters`);
      }
      const event = parseNdjsonLine(buffer.replace(/\r$/, ''), lineNumber);
      if (event) yield event;
    }
    complete = true;
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class SpatialChatClient implements ChatClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly headers: Headers;
  private readonly maxLineLength: number;

  constructor(options: SpatialChatClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.headers = new Headers(options.headers);
    this.maxLineLength = options.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
  }

  async *stream(
    request: ChatRequest,
    options: StreamChatOptions = {},
  ): AsyncGenerator<ChatStreamEvent> {
    const validatedRequest = parseChatRequest(request);
    const headers = new Headers(this.headers);
    headers.set('Accept', 'application/x-ndjson');
    headers.set('Content-Type', 'application/json');

    const response = await this.fetcher(joinUrl(this.baseUrl, '/api/chat'), {
      method: 'POST',
      headers,
      body: JSON.stringify(validatedRequest),
      credentials: 'same-origin',
      signal: options.signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    if (!response.body) throw new ChatProtocolError('Chat response did not include a body');
    const contentType = response.headers.get('Content-Type');
    if (contentType && !contentType.toLowerCase().includes('application/x-ndjson')) {
      throw new ChatProtocolError(`Expected an NDJSON response, received "${contentType}"`);
    }

    let previousSequence = -1;
    let streamRequestId: string | undefined;
    let streamConversationId: string | undefined;
    for await (const event of decodeNdjson(response.body, this.maxLineLength)) {
      if (event.sequence <= previousSequence) {
        throw new ChatProtocolError(
          `Event sequence ${event.sequence} did not follow ${previousSequence}`,
          '$.sequence',
        );
      }
      if (validatedRequest.message_id && event.message_id !== validatedRequest.message_id) {
        throw new ChatProtocolError(
          'Response message_id does not match the request',
          '$.message_id',
        );
      }
      if (
        validatedRequest.conversation_id &&
        event.conversation_id !== validatedRequest.conversation_id
      ) {
        throw new ChatProtocolError(
          'Response conversation_id does not match the request',
          '$.conversation_id',
        );
      }
      streamRequestId ??= event.request_id;
      streamConversationId ??= event.conversation_id;
      if (event.request_id !== streamRequestId) {
        throw new ChatProtocolError('request_id changed within the stream', '$.request_id');
      }
      if (event.conversation_id !== streamConversationId) {
        throw new ChatProtocolError(
          'conversation_id changed within the stream',
          '$.conversation_id',
        );
      }
      previousSequence = event.sequence;
      yield event;
    }
  }

  async createSession(signal?: AbortSignal): Promise<ChatSession> {
    const response = await this.fetcher(joinUrl(this.baseUrl, '/api/chat/sessions'), {
      method: 'POST',
      headers: this.jsonHeaders(),
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    return parseChatSession(await response.json());
  }

  async deleteSession(conversationId: string, signal?: AbortSignal): Promise<void> {
    await this.requestWithoutResponse(
      `/api/chat/sessions/${encodeURIComponent(conversationId)}`,
      { method: 'DELETE' },
      signal,
    );
  }

  async cancel(requestId: string, signal?: AbortSignal): Promise<void> {
    await this.requestWithoutResponse(
      `/api/chat/${encodeURIComponent(requestId)}/cancel`,
      { method: 'POST' },
      signal,
    );
  }

  async reportActionResult(
    requestId: string,
    result: ViewerActionResultRequest,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.requestWithoutResponse(
      `/api/chat/${encodeURIComponent(requestId)}/action-result`,
      { method: 'POST', body: JSON.stringify(result) },
      signal,
    );
  }

  async health(signal?: AbortSignal): Promise<ChatHealth> {
    const response = await this.fetcher(joinUrl(this.baseUrl, '/api/health'), {
      headers: this.headers,
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    const health = parseJsonObject(await response.json());
    return {
      ...health,
      ok: health.ok === true || health.status === 'ok' || health.status === 'healthy',
    };
  }

  private jsonHeaders(): Headers {
    const headers = new Headers(this.headers);
    headers.set('Accept', 'application/json');
    headers.set('Content-Type', 'application/json');
    return headers;
  }

  private async requestWithoutResponse(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<void> {
    const response = await this.fetcher(joinUrl(this.baseUrl, path), {
      ...init,
      headers: this.jsonHeaders(),
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
  }
}

export function createChatRequest(
  text: string,
  context: ChatRequest['context'],
  conversationId?: string,
  messageId = createMessageId(),
): ChatRequest {
  return parseChatRequest({
    schema_version: CHAT_SCHEMA_VERSION,
    conversation_id: conversationId,
    message_id: messageId,
    text: text.trim(),
    context,
  });
}

export function createMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `message-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}
