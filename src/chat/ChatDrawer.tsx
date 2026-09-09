import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  LinearProgress,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';
import {
  ChatHttpError,
  SpatialChatClient,
  createChatRequest,
  isAbortError,
  type ChatClient,
} from './client';
import {
  ArtifactList,
  CitationList,
  ContextChips,
  ProvenanceBadge,
  ViewerActionCard,
  type ViewerActionUiStatus,
} from './components';
import {
  ChatProtocolError,
  getViewerActionStaleness,
  parseChatContextSnapshot,
  type ChatArtifact,
  type ChatCitation,
  type ChatContextSnapshot,
  type ProvenanceKind,
  type ToolEventDetail,
  type ViewerAction,
  type ViewerActionResultRequest,
} from './protocol';

const DEFAULT_SUGGESTIONS = [
  'Explain what I am looking at.',
  'Summarize the cell annotations in this dataset.',
  'Which genes or markers would help distinguish the visible cell populations?',
];

const MAX_MESSAGE_LENGTH = 8_000;
const DELTA_FLUSH_MS = 32;

type MessageStatus = 'pending' | 'streaming' | 'complete' | 'cancelled' | 'error';

export type ViewerActionCallbackStatus =
  | 'applied'
  | 'noop'
  | 'rejected'
  | 'stale'
  | 'failed'
  | 'confirmation_required'
  | 'busy'
  | 'unavailable';

/** Accepts the viewer adapter result without coupling this module to viewer implementation files. */
export interface ViewerActionCallbackResult {
  status?: ViewerActionCallbackStatus;
  revision?: number;
  newRevision?: number;
  new_revision?: number;
  undoAvailable?: boolean;
  undo_available?: boolean;
  message?: string;
  error?: { message: string };
}

export type ViewerActionCallbackResponse = ViewerActionCallbackResult | undefined;

interface MessageAction {
  action: ViewerAction;
  requestId: string;
  status: ViewerActionUiStatus;
  statusMessage?: string;
  staleReason?: string;
  receipt?: ViewerActionCallbackResponse;
  undoAvailable?: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  citations: ChatCitation[];
  artifacts: ChatArtifact[];
  actions: MessageAction[];
  tools: ToolEventDetail[];
}

export interface ChatDrawerProps {
  open: boolean;
  onClose: () => void;
  /**
   * Return a small, serializable snapshot. Keep this callback stable and read large viewer
   * arrays only through bounded summaries or IDs supplied by the data service.
   */
  getContextSnapshot: () => ChatContextSnapshot;
  /** Dispatch with explicit confirmation and return the viewer adapter result. */
  onApplyAction: (
    action: ViewerAction,
  ) => ViewerActionCallbackResponse | Promise<ViewerActionCallbackResponse>;
  onDismissAction?: (action: ViewerAction) => void | Promise<void>;
  onUndoAction?: (
    action: ViewerAction,
    applyReceipt: ViewerActionCallbackResponse,
  ) => ViewerActionCallbackResponse | Promise<ViewerActionCallbackResponse>;
  client?: ChatClient;
  apiBaseUrl?: string;
  initialConversationId?: string;
  onConversationIdChange?: (conversationId: string | undefined) => void;
  title?: string;
  welcomeMessage?: string;
  suggestedPrompts?: readonly string[];
  width?: number;
  disabled?: boolean;
  cancelOnClose?: boolean;
}

interface ActiveRun {
  controller: AbortController;
  assistantMessageId: string;
  requestId?: string;
}

function emptyMessage(id: string, role: ChatMessage['role'], content: string): ChatMessage {
  return {
    id,
    role,
    content,
    status: role === 'user' ? 'complete' : 'pending',
    citations: [],
    artifacts: [],
    actions: [],
    tools: [],
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof ChatProtocolError)
    return `The chat service returned invalid data. ${error.message}`;
  if (error instanceof Error && error.message) return error.message;
  return 'The chat request failed. Please try again.';
}

interface ActionCallbackMetadata {
  status?: string;
  newRevision?: number;
  message?: string;
  errorMessage?: string;
  undoAvailable?: boolean;
}

function actionCallbackMetadata(receipt: ViewerActionCallbackResponse): ActionCallbackMetadata {
  if (typeof receipt !== 'object' || receipt === null || Array.isArray(receipt)) return {};
  const value = receipt as Record<string, unknown>;
  const revision = value.newRevision ?? value.new_revision ?? value.revision;
  const error =
    typeof value.error === 'object' && value.error !== null && !Array.isArray(value.error)
      ? (value.error as Record<string, unknown>)
      : undefined;
  return {
    status: typeof value.status === 'string' ? value.status : undefined,
    newRevision:
      typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
        ? revision
        : undefined,
    message: typeof value.message === 'string' ? value.message : undefined,
    errorMessage: typeof error?.message === 'string' ? error.message : undefined,
    undoAvailable:
      typeof value.undoAvailable === 'boolean'
        ? value.undoAvailable
        : typeof value.undo_available === 'boolean'
          ? value.undo_available
          : undefined,
  };
}

function callbackFailureMessage(metadata: ActionCallbackMetadata): string {
  if (metadata.errorMessage || metadata.message) {
    return metadata.errorMessage ?? metadata.message ?? 'The viewer rejected this change.';
  }
  if (metadata.status === 'busy') return 'The viewer is busy. Try applying this change again.';
  if (metadata.status === 'confirmation_required') {
    return 'The viewer adapter still requires confirmation. Pass confirmed: true when dispatching.';
  }
  return 'The viewer could not apply this change.';
}

function messageProvenance(message: ChatMessage): ProvenanceKind[] {
  return Array.from(
    new Set([
      ...message.citations.map((citation) => citation.provenance),
      ...message.artifacts.flatMap((artifact) =>
        artifact.provenance ? [artifact.provenance] : [],
      ),
    ]),
  );
}

interface MessageViewProps {
  message: ChatMessage;
  onApplyAction: (messageId: string, action: MessageAction) => void;
  onDismissAction: (messageId: string, action: MessageAction) => void;
  onUndoAction: (messageId: string, action: MessageAction) => void;
  canUndo: boolean;
}

const MessageView = React.memo(function MessageView({
  message,
  onApplyAction,
  onDismissAction,
  onUndoAction,
  canUndo,
}: MessageViewProps) {
  const isUser = message.role === 'user';
  const provenance = messageProvenance(message);
  const activeTools = message.tools.filter((tool) => tool.status === 'started');

  return (
    <Stack
      spacing={1}
      sx={{
        alignSelf: isUser ? 'flex-end' : 'stretch',
        maxWidth: isUser ? '88%' : '100%',
        minWidth: 0,
      }}
    >
      <Paper
        elevation={0}
        sx={{
          px: 1.5,
          py: 1.25,
          bgcolor: isUser ? 'primary.main' : 'action.hover',
          color: isUser ? 'primary.contrastText' : 'text.primary',
          borderRadius: isUser ? '16px 16px 4px 16px' : '4px 16px 16px 16px',
        }}
      >
        {!isUser && provenance.length > 0 && (
          <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mb: 0.75 }}>
            {provenance.map((item) => (
              <ProvenanceBadge key={item} provenance={item} />
            ))}
          </Stack>
        )}
        <Typography
          variant="body2"
          component="div"
          sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {message.content || (message.status === 'pending' ? 'Thinking…' : '')}
        </Typography>
        {!isUser && message.status === 'streaming' && message.content.length === 0 && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
            <CircularProgress size={14} />
            <Typography variant="caption" color="text.secondary">
              Working with the current view…
            </Typography>
          </Stack>
        )}
        {activeTools.map((tool) => (
          <Chip
            key={tool.call_id}
            size="small"
            icon={<CircularProgress size={11} />}
            label={tool.summary || tool.name}
            sx={{ mt: 0.75, mr: 0.5 }}
          />
        ))}
        {message.status === 'cancelled' && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            Cancelled
          </Typography>
        )}
      </Paper>

      {!isUser && <CitationList citations={message.citations} />}
      {!isUser && <ArtifactList artifacts={message.artifacts} />}
      {!isUser &&
        message.actions.map((entry) => (
          <ViewerActionCard
            key={entry.action.actionId}
            action={entry.action}
            status={entry.status}
            statusMessage={entry.statusMessage}
            staleReason={entry.staleReason}
            onApply={() => onApplyAction(message.id, entry)}
            onDismiss={() => onDismissAction(message.id, entry)}
            onUndo={
              canUndo && entry.undoAvailable !== false
                ? () => onUndoAction(message.id, entry)
                : undefined
            }
          />
        ))}
    </Stack>
  );
});

function ChatDrawerComponent({
  open,
  onClose,
  getContextSnapshot,
  onApplyAction,
  onDismissAction,
  onUndoAction,
  client,
  apiBaseUrl = '',
  initialConversationId,
  onConversationIdChange,
  title = 'Spatial assistant',
  welcomeMessage = 'Ask about the current dataset, visible layers, cell annotations, or transcript markers. Suggested viewer changes always require your approval.',
  suggestedPrompts = DEFAULT_SUGGESTIONS,
  width = 440,
  disabled = false,
  cancelOnClose = true,
}: ChatDrawerProps) {
  const defaultClient = React.useMemo(
    () => new SpatialChatClient({ baseUrl: apiBaseUrl }),
    [apiBaseUrl],
  );
  const transport = client ?? defaultClient;
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [draft, setDraft] = React.useState('');
  const [running, setRunning] = React.useState(false);
  const [requestFailure, setRequestFailure] = React.useState<string>();
  const [retryText, setRetryText] = React.useState<string>();
  const [context, setContext] = React.useState<ChatContextSnapshot | null>(null);
  const [contextFailure, setContextFailure] = React.useState<string>();
  const [conversationId, setConversationIdState] = React.useState(initialConversationId);
  const conversationIdRef = React.useRef(initialConversationId);
  const activeRunRef = React.useRef<ActiveRun | undefined>(undefined);
  const deltaRef = React.useRef<{ messageId: string; text: string } | undefined>(undefined);
  const deltaTimerRef = React.useRef<number | undefined>(undefined);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const stickToBottomRef = React.useRef(true);

  const setConversationId = React.useCallback(
    (value: string | undefined) => {
      conversationIdRef.current = value;
      setConversationIdState(value);
      onConversationIdChange?.(value);
    },
    [onConversationIdChange],
  );

  React.useEffect(() => {
    if (
      initialConversationId !== undefined &&
      initialConversationId !== conversationIdRef.current
    ) {
      conversationIdRef.current = initialConversationId;
      setConversationIdState(initialConversationId);
    }
  }, [initialConversationId]);

  const readContext = React.useCallback(() => {
    try {
      const snapshot = parseChatContextSnapshot(getContextSnapshot());
      setContext(snapshot);
      setContextFailure(undefined);
      return snapshot;
    } catch (error) {
      const message = `Viewer context is unavailable. ${errorMessage(error)}`;
      setContextFailure(message);
      throw error;
    }
  }, [getContextSnapshot]);

  React.useEffect(() => {
    if (open) {
      try {
        readContext();
      } catch {
        // The inline context alert explains why sending is unavailable.
      }
    }
  }, [open, readContext]);

  const refreshContext = React.useCallback(() => {
    try {
      readContext();
    } catch {
      // `readContext` has already populated the inline context error.
    }
  }, [readContext]);

  const updateMessage = React.useCallback(
    (messageId: string, updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) =>
        current.map((message) => (message.id === messageId ? updater(message) : message)),
      );
    },
    [],
  );

  const updateAction = React.useCallback(
    (messageId: string, actionId: string, patch: Partial<MessageAction>) => {
      updateMessage(messageId, (message) => ({
        ...message,
        actions: message.actions.map((entry) =>
          entry.action.actionId === actionId ? { ...entry, ...patch } : entry,
        ),
      }));
    },
    [updateMessage],
  );

  const flushDelta = React.useCallback(() => {
    if (deltaTimerRef.current !== undefined) {
      window.clearTimeout(deltaTimerRef.current);
      deltaTimerRef.current = undefined;
    }
    const pending = deltaRef.current;
    deltaRef.current = undefined;
    if (!pending?.text) return;
    updateMessage(pending.messageId, (message) => ({
      ...message,
      content: message.content + pending.text,
      status: 'streaming',
    }));
  }, [updateMessage]);

  const enqueueDelta = React.useCallback(
    (messageId: string, delta: string) => {
      if (deltaRef.current && deltaRef.current.messageId !== messageId) flushDelta();
      const pending = deltaRef.current;
      deltaRef.current = {
        messageId,
        text: (pending?.messageId === messageId ? pending.text : '') + delta,
      };
      if (deltaTimerRef.current === undefined) {
        deltaTimerRef.current = window.setTimeout(flushDelta, DELTA_FLUSH_MS);
      }
    },
    [flushDelta],
  );

  const completeMessage = React.useCallback(
    (messageId: string, content: string, status: MessageStatus) => {
      if (deltaTimerRef.current !== undefined) {
        window.clearTimeout(deltaTimerRef.current);
        deltaTimerRef.current = undefined;
      }
      const pending = deltaRef.current?.messageId === messageId ? deltaRef.current.text : '';
      deltaRef.current = undefined;
      updateMessage(messageId, (message) => ({
        ...message,
        content: content || message.content + pending,
        status,
      }));
    },
    [updateMessage],
  );

  const cancelActiveRun = React.useCallback(() => {
    const active = activeRunRef.current;
    if (!active) return;
    activeRunRef.current = undefined;
    active.controller.abort();
    flushDelta();
    updateMessage(active.assistantMessageId, (message) => ({
      ...message,
      status: 'cancelled',
      content: message.content || 'Request cancelled.',
    }));
    setRunning(false);
    if (active.requestId) {
      void transport.cancel(active.requestId).catch(() => {
        // The local abort is authoritative for the UI; a disconnected stream also signals the server.
      });
    }
  }, [flushDelta, transport, updateMessage]);

  React.useEffect(() => {
    if (!open && cancelOnClose) void cancelActiveRun();
  }, [cancelActiveRun, cancelOnClose, open]);

  React.useEffect(
    () => () => {
      if (deltaTimerRef.current !== undefined) window.clearTimeout(deltaTimerRef.current);
      const active = activeRunRef.current;
      active?.controller.abort();
      if (active?.requestId) void transport.cancel(active.requestId).catch(() => undefined);
    },
    [transport],
  );

  React.useEffect(() => {
    if (!stickToBottomRef.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages]);

  const notifyActionResult = React.useCallback(
    async (requestId: string, result: ViewerActionResultRequest) => {
      await transport.reportActionResult(requestId, result);
    },
    [transport],
  );

  const handleApplyAction = React.useCallback(
    async (messageId: string, entry: MessageAction) => {
      let currentContext: ChatContextSnapshot;
      try {
        currentContext = readContext();
      } catch {
        const staleReason = 'The viewer context could not be verified.';
        updateAction(messageId, entry.action.actionId, { status: 'stale', staleReason });
        void notifyActionResult(entry.requestId, {
          action_id: entry.action.actionId,
          status: 'stale',
          message: staleReason,
        }).catch(() => undefined);
        return;
      }

      const previousReceipt = actionCallbackMetadata(entry.receipt);
      const retryingUnchangedFailure =
        entry.status === 'failed' &&
        previousReceipt.status === 'failed' &&
        previousReceipt.newRevision === currentContext.revision;
      // A viewer-side execution failure advances the monotonic revision even
      // when no binding commits. The controller issues a one-use retry token
      // for that exact action and revision; retain all other staleness checks.
      const actionForStaleness = retryingUnchangedFailure
        ? { ...entry.action, baseRevision: currentContext.revision }
        : entry.action;
      const staleness = getViewerActionStaleness(actionForStaleness, currentContext);
      if (staleness.stale) {
        updateAction(messageId, entry.action.actionId, {
          status: 'stale',
          staleReason: staleness.reason,
        });
        void notifyActionResult(entry.requestId, {
          action_id: entry.action.actionId,
          status: 'stale',
          message: staleness.reason,
        }).catch(() => undefined);
        return;
      }

      updateAction(messageId, entry.action.actionId, {
        status: 'applying',
        statusMessage: undefined,
      });
      try {
        const receipt = await onApplyAction(entry.action);
        const metadata = actionCallbackMetadata(receipt);
        if (metadata.status === 'stale') {
          const staleReason = callbackFailureMessage(metadata);
          updateAction(messageId, entry.action.actionId, {
            status: 'stale',
            staleReason,
            receipt,
            undoAvailable: false,
          });
          void notifyActionResult(entry.requestId, {
            action_id: entry.action.actionId,
            status: 'stale',
            message: staleReason,
          }).catch(() => undefined);
          return;
        }
        if (metadata.status === 'rejected') {
          const message = callbackFailureMessage(metadata);
          updateAction(messageId, entry.action.actionId, {
            status: 'rejected',
            statusMessage: message,
            receipt,
            undoAvailable: false,
          });
          void notifyActionResult(entry.requestId, {
            action_id: entry.action.actionId,
            status: 'rejected',
            message,
          }).catch(() => undefined);
          return;
        }
        if (
          metadata.status === 'failed' ||
          metadata.status === 'busy' ||
          metadata.status === 'confirmation_required' ||
          metadata.status === 'unavailable'
        ) {
          const message = callbackFailureMessage(metadata);
          updateAction(messageId, entry.action.actionId, {
            status: 'failed',
            statusMessage: message,
            receipt,
            undoAvailable: false,
          });
          void notifyActionResult(entry.requestId, {
            action_id: entry.action.actionId,
            status: 'failed',
            message,
          }).catch(() => undefined);
          return;
        }
        updateAction(messageId, entry.action.actionId, {
          status: 'applied',
          receipt,
          undoAvailable: metadata.status === 'noop' ? false : metadata.undoAvailable,
          statusMessage:
            metadata.message ??
            (metadata.status === 'noop'
              ? 'The viewer already matched this change.'
              : 'Applied to the viewer.'),
        });
        let newRevision = metadata.newRevision;
        try {
          const appliedContext = readContext();
          newRevision ??= appliedContext.revision;
        } catch {
          // The adapter result normally supplies the authoritative revision.
        }
        void notifyActionResult(entry.requestId, {
          action_id: entry.action.actionId,
          status: 'applied',
          new_revision: newRevision,
          message: metadata.message,
        }).catch(() =>
          updateAction(messageId, entry.action.actionId, {
            statusMessage: 'Applied, but the assistant could not be notified.',
          }),
        );
      } catch (error) {
        const message = errorMessage(error);
        updateAction(messageId, entry.action.actionId, {
          status: 'failed',
          statusMessage: message,
        });
        void notifyActionResult(entry.requestId, {
          action_id: entry.action.actionId,
          status: 'failed',
          message,
        }).catch(() => undefined);
      }
    },
    [notifyActionResult, onApplyAction, readContext, updateAction],
  );

  const handleDismissAction = React.useCallback(
    async (messageId: string, entry: MessageAction) => {
      updateAction(messageId, entry.action.actionId, { status: 'dismissing' });
      try {
        await onDismissAction?.(entry.action);
        updateAction(messageId, entry.action.actionId, {
          status: 'dismissed',
          statusMessage: 'Dismissed.',
        });
        void notifyActionResult(entry.requestId, {
          action_id: entry.action.actionId,
          status: 'rejected',
        }).catch(() => undefined);
      } catch (error) {
        const message = errorMessage(error);
        updateAction(messageId, entry.action.actionId, {
          status: 'failed',
          statusMessage: message,
        });
      }
    },
    [notifyActionResult, onDismissAction, updateAction],
  );

  const handleUndoAction = React.useCallback(
    async (messageId: string, entry: MessageAction) => {
      if (!onUndoAction) return;
      updateAction(messageId, entry.action.actionId, { status: 'undoing' });
      try {
        const result = await onUndoAction(entry.action, entry.receipt);
        const metadata = actionCallbackMetadata(result);
        if (
          metadata.status !== undefined &&
          metadata.status !== 'applied' &&
          metadata.status !== 'noop'
        ) {
          updateAction(messageId, entry.action.actionId, {
            status: 'applied',
            receipt: entry.receipt,
            undoAvailable: metadata.undoAvailable,
            statusMessage: `Undo failed: ${callbackFailureMessage(metadata)}`,
          });
          return;
        }
        updateAction(messageId, entry.action.actionId, {
          status: 'undone',
          undoAvailable: metadata.undoAvailable,
          statusMessage: metadata.message ?? 'Viewer change undone.',
        });
        try {
          readContext();
        } catch {
          // Undo succeeded; context refresh can be retried independently.
        }
      } catch (error) {
        updateAction(messageId, entry.action.actionId, {
          status: 'applied',
          statusMessage: `Undo failed: ${errorMessage(error)}`,
        });
      }
    },
    [onUndoAction, readContext, updateAction],
  );

  const runMessage = React.useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || activeRunRef.current || disabled) return;

      let requestContext: ChatContextSnapshot;
      try {
        requestContext = readContext();
      } catch {
        return;
      }

      const request = createChatRequest(trimmed, requestContext, conversationIdRef.current);
      const userMessageId = `user-${request.message_id}`;
      const assistantMessageId = `assistant-${request.message_id}`;
      setMessages((current) => [
        ...current,
        emptyMessage(userMessageId, 'user', trimmed),
        emptyMessage(assistantMessageId, 'assistant', ''),
      ]);
      setDraft('');
      setRequestFailure(undefined);
      setRetryText(undefined);
      setRunning(true);
      stickToBottomRef.current = true;

      const controller = new AbortController();
      const activeRun: ActiveRun = { controller, assistantMessageId };
      activeRunRef.current = activeRun;
      let sawTerminalEvent = false;

      try {
        for await (const event of transport.stream(request, { signal: controller.signal })) {
          if (activeRunRef.current !== activeRun) break;
          activeRun.requestId = event.request_id;
          if (!conversationIdRef.current) setConversationId(event.conversation_id);

          switch (event.type) {
            case 'run.started':
              updateMessage(assistantMessageId, (message) => ({ ...message, status: 'streaming' }));
              break;
            case 'assistant.delta':
              enqueueDelta(assistantMessageId, event.delta);
              break;
            case 'tool.started':
            case 'tool.completed':
              updateMessage(assistantMessageId, (message) => ({
                ...message,
                tools: [
                  ...message.tools.filter((tool) => tool.call_id !== event.tool.call_id),
                  event.tool,
                ],
              }));
              break;
            case 'citation':
              updateMessage(assistantMessageId, (message) => ({
                ...message,
                citations: [
                  ...message.citations.filter((item) => item.id !== event.citation.id),
                  event.citation,
                ],
              }));
              break;
            case 'artifact.ready':
              updateMessage(assistantMessageId, (message) => ({
                ...message,
                artifacts: [
                  ...message.artifacts.filter((item) => item.id !== event.artifact.id),
                  event.artifact,
                ],
              }));
              break;
            case 'viewer.action.proposed': {
              let staleReason: string | undefined;
              try {
                const latestContext = readContext();
                staleReason = getViewerActionStaleness(event.action, latestContext).reason;
              } catch {
                staleReason = 'The viewer context could not be verified.';
              }
              updateMessage(assistantMessageId, (message) => ({
                ...message,
                actions: [
                  ...message.actions.filter(
                    (entry) => entry.action.actionId !== event.action.actionId,
                  ),
                  {
                    action: event.action,
                    requestId: event.request_id,
                    status: staleReason ? 'stale' : 'pending',
                    staleReason,
                  },
                ],
              }));
              break;
            }
            case 'assistant.completed':
              sawTerminalEvent = true;
              completeMessage(
                assistantMessageId,
                event.content,
                event.finish_reason === 'error'
                  ? 'error'
                  : event.finish_reason === 'cancelled'
                    ? 'cancelled'
                    : 'complete',
              );
              break;
            case 'error':
              sawTerminalEvent = true;
              flushDelta();
              updateMessage(assistantMessageId, (message) => ({
                ...message,
                status: 'error',
                content: message.content || event.error.message,
              }));
              setRequestFailure(event.error.message);
              if (event.error.retryable) setRetryText(trimmed);
              break;
          }
          if (sawTerminalEvent) break;
        }

        if (!sawTerminalEvent && !controller.signal.aborted) {
          throw new ChatProtocolError('Chat stream ended before a terminal event');
        }
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) {
          flushDelta();
          updateMessage(assistantMessageId, (message) => ({
            ...message,
            status: 'cancelled',
            content: message.content || 'Request cancelled.',
          }));
        } else {
          const expiredConversation =
            error instanceof ChatHttpError &&
            error.status === 404 &&
            request.conversation_id !== undefined;
          if (expiredConversation) setConversationId(undefined);
          const message = expiredConversation
            ? 'This conversation expired or moved during a deployment. Retry to start a new conversation.'
            : errorMessage(error);
          flushDelta();
          updateMessage(assistantMessageId, (current) => ({
            ...current,
            status: 'error',
            content: current.content || message,
          }));
          setRequestFailure(message);
          setRetryText(trimmed);
        }
      } finally {
        if (activeRunRef.current === activeRun) {
          activeRunRef.current = undefined;
          setRunning(false);
        }
      }
    },
    [
      completeMessage,
      disabled,
      enqueueDelta,
      flushDelta,
      readContext,
      setConversationId,
      transport,
      updateMessage,
    ],
  );

  const startNewConversation = React.useCallback(async () => {
    cancelActiveRun();
    const priorConversationId = conversationIdRef.current;
    setConversationId(undefined);
    setMessages([]);
    setDraft('');
    setRequestFailure(undefined);
    setRetryText(undefined);
    if (priorConversationId) {
      try {
        await transport.deleteSession(priorConversationId);
      } catch (error) {
        setRequestFailure(
          `The local chat was cleared, but its server session could not be deleted. ${errorMessage(error)}`,
        );
      }
    }
  }, [cancelActiveRun, setConversationId, transport]);

  const handleScroll = React.useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  }, []);

  const submitDraft = React.useCallback(
    (event?: React.FormEvent) => {
      event?.preventDefault();
      void runMessage(draft);
    },
    [draft, runMessage],
  );

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            width: { xs: '100vw', sm: width },
            maxWidth: '100vw',
            display: 'flex',
            flexDirection: 'column',
          },
        },
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', px: 2, py: 1.25, minHeight: 48 }}>
        <Icon icon="material-symbols-light:chat-outline" width={24} />
        <Box sx={{ ml: 1, minWidth: 0, flex: 1 }}>
          <Typography variant="subtitle1" noWrap sx={{ fontWeight: 700 }}>
            {title}
          </Typography>
          {conversationId && (
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
              Conversation {conversationId.slice(0, 8)}
            </Typography>
          )}
        </Box>
        <Tooltip title="New conversation">
          <span>
            <IconButton
              size="small"
              onClick={() => void startNewConversation()}
              disabled={running && !activeRunRef.current}
              aria-label="New conversation"
            >
              <Icon icon="material-symbols-light:add-comment-outline" width={22} />
            </IconButton>
          </span>
        </Tooltip>
        <IconButton size="small" onClick={onClose} aria-label="Close spatial assistant">
          <Icon icon="material-symbols-light:close" width={24} />
        </IconButton>
      </Stack>
      {running && <LinearProgress aria-label="Assistant is working" />}
      <Divider />

      <Box sx={{ px: 2, py: 1.25 }}>
        <ContextChips context={context} onRefresh={refreshContext} />
        {contextFailure && (
          <Alert severity="warning" sx={{ mt: 1, py: 0 }}>
            {contextFailure}
          </Alert>
        )}
      </Box>
      <Divider />

      <Stack
        ref={scrollRef}
        onScroll={handleScroll}
        spacing={1.5}
        role="log"
        aria-live="polite"
        aria-label="Spatial assistant conversation"
        sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2, py: 1.5 }}
      >
        {messages.length === 0 && (
          <Stack spacing={1.25}>
            <Typography variant="body2" color="text.secondary">
              {welcomeMessage}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
              Try asking
            </Typography>
            {suggestedPrompts.map((suggestion) => (
              <Button
                key={suggestion}
                variant="outlined"
                size="small"
                disabled={disabled || running}
                onClick={() => void runMessage(suggestion)}
                sx={{ justifyContent: 'flex-start', textAlign: 'left' }}
              >
                {suggestion}
              </Button>
            ))}
          </Stack>
        )}
        {messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            onApplyAction={handleApplyAction}
            onDismissAction={handleDismissAction}
            onUndoAction={handleUndoAction}
            canUndo={Boolean(onUndoAction)}
          />
        ))}
      </Stack>

      {requestFailure && (
        <Alert
          severity="error"
          action={
            retryText ? (
              <Button color="inherit" size="small" onClick={() => void runMessage(retryText)}>
                Retry
              </Button>
            ) : undefined
          }
          onClose={() => setRequestFailure(undefined)}
          sx={{ mx: 2, mb: 1 }}
        >
          {requestFailure}
        </Alert>
      )}

      <Divider />
      <Box component="form" onSubmit={submitDraft} sx={{ p: 1.5 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end' }}>
          <TextField
            fullWidth
            multiline
            minRows={1}
            maxRows={5}
            size="small"
            label="Ask about this spatial dataset"
            value={draft}
            disabled={disabled}
            inputProps={{ maxLength: MAX_MESSAGE_LENGTH }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !(event.nativeEvent as KeyboardEvent).isComposing
              ) {
                event.preventDefault();
                submitDraft();
              }
            }}
            helperText={`${draft.length}/${MAX_MESSAGE_LENGTH}`}
          />
          {running ? (
            <Button
              variant="outlined"
              color="error"
              onClick={() => void cancelActiveRun()}
              startIcon={<Icon icon="material-symbols-light:stop-circle-outline" width={20} />}
              sx={{ minWidth: 88, mb: 2.75 }}
            >
              Stop
            </Button>
          ) : (
            <Button
              type="submit"
              variant="contained"
              disabled={disabled || !draft.trim() || Boolean(contextFailure)}
              endIcon={<Icon icon="material-symbols-light:send" width={19} />}
              sx={{ minWidth: 88, mb: 2.75 }}
            >
              Send
            </Button>
          )}
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Viewer changes are never applied without confirmation.
        </Typography>
      </Box>
    </Drawer>
  );
}

/**
 * Chat state is intentionally isolated from App. For best results, memoize all callbacks passed
 * here; `getContextSnapshot` should read the latest viewer state from refs when a send/apply occurs.
 */
export const ChatDrawer = React.memo(ChatDrawerComponent);

export default ChatDrawer;
