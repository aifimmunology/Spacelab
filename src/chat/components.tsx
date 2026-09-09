import * as React from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  Chip,
  Collapse,
  Divider,
  Link,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';
import type {
  ChatArtifact,
  ChatCitation,
  ChatContextSnapshot,
  JsonObject,
  JsonValue,
  ProvenanceKind,
  ViewerAction,
} from './protocol';

const MAX_PREVIEW_ITEMS = 8;
const MAX_PREVIEW_DEPTH = 2;

const provenancePresentation: Record<
  ProvenanceKind,
  { label: string; color: 'primary' | 'secondary' | 'success'; icon: string }
> = {
  current_dataset: {
    label: 'Current dataset',
    color: 'success',
    icon: 'material-symbols-light:dataset-outline',
  },
  reference_atlas: {
    label: 'Reference atlas',
    color: 'primary',
    icon: 'material-symbols-light:hub-outline',
  },
  literature: {
    label: 'Literature',
    color: 'secondary',
    icon: 'material-symbols-light:menu-book-outline',
  },
};

function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed =
      typeof window === 'undefined' ? new URL(url) : new URL(url, window.location.origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function boundedJson(value: JsonValue, depth = 0): JsonValue {
  if (depth >= MAX_PREVIEW_DEPTH && typeof value === 'object' && value !== null) return '…';
  if (Array.isArray(value)) {
    const preview = value.slice(0, MAX_PREVIEW_ITEMS).map((item) => boundedJson(item, depth + 1));
    if (value.length > MAX_PREVIEW_ITEMS)
      preview.push(`… ${value.length - MAX_PREVIEW_ITEMS} more`);
    return preview;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).slice(0, MAX_PREVIEW_ITEMS);
    const preview = Object.fromEntries(
      entries.map(([key, item]) => [key, boundedJson(item, depth + 1)]),
    );
    if (Object.keys(value).length > MAX_PREVIEW_ITEMS) preview['…'] = 'More fields omitted';
    return preview;
  }
  if (typeof value === 'string' && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}

function payloadPreview(payload: JsonObject): string {
  return JSON.stringify(boundedJson(payload), null, 2);
}

function actionLabel(type: string): string {
  const known: Record<string, string> = {
    'dataset.select': 'Select dataset',
    'gallery.set_filters': 'Filter tissues',
    'layers.set_visibility': 'Change layer visibility',
    'image.set_channels': 'Set image channels',
    'image.set_channel_visibility': 'Change channel visibility',
    'image.isolate_channel': 'Isolate image channel',
    'image.set_contrast': 'Adjust image contrast',
    'image.set_gamma': 'Adjust image gamma',
    'image.set_viewport': 'Change view',
    'cells.set_annotation': 'Color cells by annotation',
    'cells.set_category_visibility': 'Filter cell categories',
    'cells.set_style': 'Change cell style',
    'transcripts.configure': 'Configure transcripts',
    'transcripts.calculate_score': 'Calculate transcript score',
  };
  if (known[type]) return known[type];
  const words = type.replace(/[._-]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const ProvenanceBadge = React.memo(function ProvenanceBadge({
  provenance,
}: {
  provenance: ProvenanceKind;
}) {
  const presentation = provenancePresentation[provenance];
  return (
    <Chip
      size="small"
      variant="outlined"
      color={presentation.color}
      icon={<Icon icon={presentation.icon} width={15} />}
      label={presentation.label}
    />
  );
});

export const ContextChips = React.memo(function ContextChips({
  context,
  onRefresh,
}: {
  context: ChatContextSnapshot | null;
  onRefresh?: () => void;
}) {
  if (!context?.dataset) {
    return (
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
        <Chip size="small" variant="outlined" label="No dataset selected" />
        {onRefresh && (
          <Tooltip title="Refresh viewer context">
            <Button size="small" onClick={onRefresh} sx={{ minWidth: 28, px: 0.5 }}>
              <Icon icon="material-symbols-light:refresh" width={18} />
            </Button>
          </Tooltip>
        )}
      </Stack>
    );
  }

  const { dataset } = context;
  return (
    <Stack
      direction="row"
      spacing={0.75}
      useFlexGap
      sx={{ alignItems: 'center', flexWrap: 'wrap' }}
    >
      <Chip
        size="small"
        color="primary"
        variant="outlined"
        icon={<Icon icon="material-symbols-light:dataset-outline" width={15} />}
        label={dataset.label}
      />
      {dataset.species && <Chip size="small" variant="outlined" label={dataset.species} />}
      {dataset.assay && <Chip size="small" variant="outlined" label={dataset.assay} />}
      {dataset.gene_catalog?.count !== undefined && (
        <Chip size="small" variant="outlined" label={`${dataset.gene_catalog.count} genes`} />
      )}
      {dataset.category_catalog?.count !== undefined && (
        <Chip
          size="small"
          variant="outlined"
          label={`${dataset.category_catalog.count} cell categories`}
        />
      )}
      {dataset.channel_catalog?.count !== undefined && (
        <Chip size="small" variant="outlined" label={`${dataset.channel_catalog.count} channels`} />
      )}
      <Tooltip title={`Viewer context revision ${context.revision}`}>
        <Chip size="small" variant="outlined" label={`View r${context.revision}`} />
      </Tooltip>
      {onRefresh && (
        <Tooltip title="Refresh viewer context">
          <Button size="small" onClick={onRefresh} sx={{ minWidth: 28, px: 0.5 }}>
            <Icon icon="material-symbols-light:refresh" width={18} />
          </Button>
        </Tooltip>
      )}
    </Stack>
  );
});

export const CitationList = React.memo(function CitationList({
  citations,
}: {
  citations: readonly ChatCitation[];
}) {
  if (citations.length === 0) return null;
  return (
    <Stack spacing={0.75} aria-label="Sources">
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
        Sources
      </Typography>
      {citations.map((citation) => {
        const href = safeUrl(citation.url);
        return (
          <Box key={citation.id} sx={{ borderLeft: 2, borderColor: 'divider', pl: 1, minWidth: 0 }}>
            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', mb: 0.25 }}>
              <ProvenanceBadge provenance={citation.provenance} />
              {citation.locator && (
                <Typography variant="caption" color="text.secondary">
                  {citation.locator}
                </Typography>
              )}
            </Stack>
            {href ? (
              <Link
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                variant="body2"
                underline="hover"
              >
                {citation.title}
              </Link>
            ) : (
              <Typography variant="body2">{citation.title}</Typography>
            )}
            {citation.excerpt && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {citation.excerpt}
              </Typography>
            )}
          </Box>
        );
      })}
    </Stack>
  );
});

function ArtifactCard({ artifact }: { artifact: ChatArtifact }) {
  const [expanded, setExpanded] = React.useState(false);
  const href = safeUrl(artifact.url);
  const isImage = artifact.mime_type?.startsWith('image/') && href;
  return (
    <Card variant="outlined" sx={{ minWidth: 0 }}>
      <CardContent sx={{ p: 1.25, '&:last-child': { pb: 1.25 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Icon icon="material-symbols-light:attachment" width={19} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
              {artifact.title}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {artifact.kind}
            </Typography>
          </Box>
          {artifact.provenance && <ProvenanceBadge provenance={artifact.provenance} />}
        </Stack>
        {artifact.description && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {artifact.description}
          </Typography>
        )}
        {isImage && (
          <Box
            component="img"
            src={href}
            alt={artifact.title}
            loading="lazy"
            sx={{ display: 'block', maxWidth: '100%', maxHeight: 240, mt: 1, borderRadius: 1 }}
          />
        )}
        {artifact.data !== undefined && (
          <>
            <Button size="small" onClick={() => setExpanded((value) => !value)} sx={{ mt: 0.5 }}>
              {expanded ? 'Hide preview' : 'Preview'}
            </Button>
            <Collapse in={expanded}>
              <Box
                component="pre"
                sx={{
                  maxHeight: 220,
                  overflow: 'auto',
                  m: 0,
                  p: 1,
                  borderRadius: 1,
                  bgcolor: 'action.hover',
                  fontSize: '0.72rem',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                }}
              >
                {JSON.stringify(boundedJson(artifact.data), null, 2)}
              </Box>
            </Collapse>
          </>
        )}
        {href && (
          <Button
            component="a"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            size="small"
            endIcon={<Icon icon="material-symbols-light:open-in-new" width={16} />}
            sx={{ mt: 0.5 }}
          >
            Open
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export const ArtifactList = React.memo(function ArtifactList({
  artifacts,
}: {
  artifacts: readonly ChatArtifact[];
}) {
  if (artifacts.length === 0) return null;
  return (
    <Stack spacing={0.75} aria-label="Artifacts">
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
        Artifacts
      </Typography>
      {artifacts.map((artifact) => (
        <ArtifactCard key={artifact.id} artifact={artifact} />
      ))}
    </Stack>
  );
});

export type ViewerActionUiStatus =
  | 'pending'
  | 'applying'
  | 'applied'
  | 'dismissing'
  | 'dismissed'
  | 'failed'
  | 'rejected'
  | 'stale'
  | 'undoing'
  | 'undone';

export interface ViewerActionCardProps {
  action: ViewerAction;
  status: ViewerActionUiStatus;
  statusMessage?: string;
  staleReason?: string;
  onApply: () => void;
  onDismiss: () => void;
  onUndo?: () => void;
}

export const ViewerActionCard = React.memo(function ViewerActionCard({
  action,
  status,
  statusMessage,
  staleReason,
  onApply,
  onDismiss,
  onUndo,
}: ViewerActionCardProps) {
  const [showDetails, setShowDetails] = React.useState(false);
  const busy = status === 'applying' || status === 'dismissing' || status === 'undoing';
  const canApply = status === 'pending' || status === 'failed';
  const canDismiss = status === 'pending' || status === 'failed' || status === 'stale';

  return (
    <Card
      variant="outlined"
      sx={{ borderColor: status === 'failed' || status === 'rejected' ? 'error.main' : 'divider' }}
    >
      <CardContent sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Icon icon="material-symbols-light:touch-app-outline" width={22} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="subtitle2">{actionLabel(action.action.type)}</Typography>
            <Typography variant="body2" color="text.secondary">
              {action.reason}
            </Typography>
          </Box>
          {status !== 'pending' && <Chip size="small" label={status} />}
        </Stack>

        {(staleReason || status === 'stale') && (
          <Alert severity="warning" sx={{ mt: 1, py: 0 }}>
            {staleReason ?? statusMessage ?? 'This action is stale.'}
          </Alert>
        )}
        {(status === 'failed' || status === 'rejected') && statusMessage && (
          <Alert severity="error" sx={{ mt: 1, py: 0 }}>
            {statusMessage}
          </Alert>
        )}
        {(status === 'applied' || status === 'undone') && statusMessage && (
          <Alert severity="success" sx={{ mt: 1, py: 0 }}>
            {statusMessage}
          </Alert>
        )}

        <Button size="small" onClick={() => setShowDetails((value) => !value)} sx={{ mt: 0.5 }}>
          {showDetails ? 'Hide details' : 'Review details'}
        </Button>
        <Collapse in={showDetails}>
          <Box
            component="pre"
            sx={{
              maxHeight: 180,
              overflow: 'auto',
              m: 0,
              p: 1,
              borderRadius: 1,
              bgcolor: 'action.hover',
              fontSize: '0.72rem',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            {payloadPreview(action.action)}
          </Box>
        </Collapse>
      </CardContent>
      <Divider />
      <CardActions sx={{ justifyContent: 'flex-end', px: 1.25 }}>
        {canDismiss && (
          <Button size="small" disabled={busy} onClick={onDismiss}>
            Dismiss
          </Button>
        )}
        {canApply && (
          <Button
            size="small"
            variant="contained"
            disabled={busy || Boolean(staleReason)}
            onClick={onApply}
          >
            Apply
          </Button>
        )}
        {status === 'applied' && onUndo && (
          <Button
            size="small"
            variant="outlined"
            disabled={busy}
            onClick={onUndo}
            startIcon={<Icon icon="material-symbols-light:undo" width={17} />}
          >
            Undo
          </Button>
        )}
      </CardActions>
    </Card>
  );
});
