import { describe, expect, it, vi } from 'vitest';
import { ChatHttpError, SpatialChatClient, createChatRequest, type ChatClient } from './client';
import { ChatProtocolError, type ChatStreamEvent } from './protocol';

function event(type: string, sequence: number, extra: Record<string, unknown> = {}) {
  return {
    schema_version: '1.0',
    type,
    sequence,
    timestamp: '2026-09-08T12:00:00.000Z',
    conversation_id: 'conversation-1',
    message_id: 'message-1',
    request_id: 'request-1',
    ...extra,
  };
}

function streamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
  );
}

const request = createChatRequest(
  'Explain this view',
  {
    revision: 4,
    dataset: { uuid: 'dataset-1', label: 'Lung section' },
    viewer: { layers: { tissue: true, cells: true } },
  },
  undefined,
  'message-1',
);

async function collect(stream: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const item of stream) events.push(item);
  return events;
}

describe('SpatialChatClient', () => {
  it('posts the canonical request and parses NDJSON across arbitrary chunk boundaries', async () => {
    const wire = [
      JSON.stringify(event('run.started', 0)),
      JSON.stringify(event('assistant.delta', 1, { delta: 'Hello ' })),
      JSON.stringify(
        event('assistant.completed', 2, { content: 'Hello scientist', finish_reason: 'stop' }),
      ),
    ].join('\n');
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetcher = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return streamResponse([wire.slice(0, 17), wire.slice(17, 143), wire.slice(143)]);
    });
    const client: ChatClient = new SpatialChatClient({
      baseUrl: '/spatial',
      fetch: fetcher,
    });

    const events = await collect(client.stream(request));

    expect(events.map((item) => item.type)).toEqual([
      'run.started',
      'assistant.delta',
      'assistant.completed',
    ]);
    expect(capturedUrl).toBe('/spatial/api/chat');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.credentials).toBe('same-origin');
    expect(JSON.parse(String(capturedInit?.body))).toEqual(request);
    expect(new Headers(capturedInit?.headers).get('Accept')).toBe('application/x-ndjson');
  });

  it('validates monotonic sequences and request correlation', async () => {
    const duplicateSequence = [
      JSON.stringify(event('run.started', 1)),
      JSON.stringify(event('assistant.delta', 1, { delta: 'duplicate' })),
    ].join('\n');
    const sequenceClient = new SpatialChatClient({
      fetch: vi.fn<typeof globalThis.fetch>(async () => streamResponse([duplicateSequence])),
    });
    await expect(collect(sequenceClient.stream(request))).rejects.toThrow(
      'Event sequence 1 did not follow 1',
    );

    const wrongMessage = JSON.stringify({ ...event('run.started', 0), message_id: 'message-2' });
    const correlationClient = new SpatialChatClient({
      fetch: vi.fn<typeof globalThis.fetch>(async () => streamResponse([wrongMessage])),
    });
    await expect(collect(correlationClient.stream(request))).rejects.toThrow(
      'message_id does not match',
    );

    const switchedRequest = [
      JSON.stringify(event('run.started', 0)),
      JSON.stringify({
        ...event('assistant.delta', 1, { delta: 'mixed' }),
        request_id: 'request-2',
      }),
    ].join('\n');
    const switchedRequestClient = new SpatialChatClient({
      fetch: vi.fn<typeof globalThis.fetch>(async () => streamResponse([switchedRequest])),
    });
    await expect(collect(switchedRequestClient.stream(request))).rejects.toThrow(
      'request_id changed within the stream',
    );
  });

  it('rejects a successful non-NDJSON response', async () => {
    const client = new SpatialChatClient({
      fetch: vi.fn<typeof globalThis.fetch>(async () => Response.json({ message: 'not a stream' })),
    });
    await expect(collect(client.stream(request))).rejects.toThrow('Expected an NDJSON response');
  });

  it('enforces a bounded NDJSON line size', async () => {
    const client = new SpatialChatClient({
      maxLineLength: 20,
      fetch: vi.fn<typeof globalThis.fetch>(async () => streamResponse(['x'.repeat(21)])),
    });
    await expect(collect(client.stream(request))).rejects.toThrow(ChatProtocolError);
  });

  it('uses the session, cancellation, action-result, and health endpoints', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/sessions')) {
        return Response.json({
          conversation_id: 'conversation-1',
          expires_at: '2026-09-09T12:00:00.000Z',
        });
      }
      if (url.endsWith('/health')) return Response.json({ status: 'healthy', service: 'chat' });
      return new Response(null, { status: 204 });
    });
    const client = new SpatialChatClient({ baseUrl: '/spatial/', fetch: fetcher });

    await expect(client.createSession()).resolves.toEqual({
      conversation_id: 'conversation-1',
      expires_at: '2026-09-09T12:00:00.000Z',
    });
    await client.cancel('request/1');
    await client.reportActionResult('request/1', {
      action_id: 'action-1',
      status: 'applied',
      new_revision: 8,
    });
    await client.deleteSession('conversation/1');
    await expect(client.health()).resolves.toEqual({
      status: 'healthy',
      service: 'chat',
      ok: true,
    });

    expect(calls.map((call) => [call.init?.method ?? 'GET', call.url])).toEqual([
      ['POST', '/spatial/api/chat/sessions'],
      ['POST', '/spatial/api/chat/request%2F1/cancel'],
      ['POST', '/spatial/api/chat/request%2F1/action-result'],
      ['DELETE', '/spatial/api/chat/sessions/conversation%2F1'],
      ['GET', '/spatial/api/health'],
    ]);
    expect(JSON.parse(String(calls[2].init?.body))).toEqual({
      action_id: 'action-1',
      status: 'applied',
      new_revision: 8,
    });
  });

  it('surfaces bounded HTTP failures with retryability', async () => {
    const client = new SpatialChatClient({
      fetch: vi.fn<typeof globalThis.fetch>(
        async () =>
          new Response('temporarily unavailable', { status: 503, statusText: 'Unavailable' }),
      ),
    });

    try {
      await collect(client.stream(request));
      throw new Error('Expected the request to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ChatHttpError);
      expect((error as ChatHttpError).retryable).toBe(true);
      expect((error as ChatHttpError).responseBody).toBe('temporarily unavailable');
    }
  });
});
