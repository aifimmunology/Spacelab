import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import { Icon } from '@iconify/react';
import { saveAs } from 'file-saver';

import { ColorSwatchPicker } from '../components/ColorSwatchPicker';
import { ICON_HEIGHT, ICON_WIDTH } from '../config/constants';

interface LassoMenuProps {
  drawing: boolean;
  cellsReady: boolean;
  onToggleDrawing: () => void;
  color: [number, number, number];
  onColorChange: (color: [number, number, number]) => void;
  computing: boolean;
  error: string | null;
  // null until a lasso has been drawn and resolved.
  selectedCount: number | null;
  totalCells: number;
  getBarcodes: () => Promise<string[]>;
  onClear: () => void;
  fileStem: string;
}

type Feedback = { severity: 'success' | 'error'; text: string } | null;

const safeFileName = (stem: string) => stem.replace(/[^\w.-]+/g, '_');

// Sidebar panel for the lasso tool: arm the lasso, see how many cells it caught,
// copy or download their barcodes.
const LassoMenu = ({
  drawing,
  cellsReady,
  onToggleDrawing,
  color,
  onColorChange,
  computing,
  error,
  selectedCount,
  totalCells,
  getBarcodes,
  onClear,
  fileStem,
}: LassoMenuProps) => {
  const [busy, setBusy] = React.useState<'copy' | 'download' | null>(null);
  const [feedback, setFeedback] = React.useState<Feedback>(null);

  // Feedback describes the previous selection; drop it when the selection changes.
  React.useEffect(() => {
    setFeedback(null);
  }, [selectedCount, computing]);

  const run = async (kind: 'copy' | 'download') => {
    if (busy) return;
    setBusy(kind);
    setFeedback(null);
    try {
      const barcodes = await getBarcodes();
      const n = barcodes.length.toLocaleString();
      if (kind === 'copy') {
        await navigator.clipboard.writeText(barcodes.join('\n'));
        setFeedback({ severity: 'success', text: `Copied ${n} barcodes to the clipboard.` });
      } else {
        // One barcode per row under a header, so pandas / R read it as a column.
        const blob = new Blob([`cell_id\n${barcodes.join('\n')}\n`], {
          type: 'text/csv;charset=utf-8',
        });
        saveAs(blob, `${safeFileName(fileStem)}_${barcodes.length}_cells.csv`);
        setFeedback({ severity: 'success', text: `Downloaded ${n} barcodes.` });
      }
    } catch (err) {
      setFeedback({
        severity: 'error',
        text: err instanceof Error ? err.message : 'Could not get the barcodes.',
      });
    } finally {
      setBusy(null);
    }
  };

  const hasSelection = selectedCount !== null && selectedCount > 0;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, px: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Click, hold, and drag on the tissue to draw a region.
      </Typography>

      {!cellsReady && (
        <Alert severity="info" icon={<CircularProgress size={16} />}>
          Cell outlines are still loading.
        </Alert>
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <ColorSwatchPicker color={color} onColorChange={onColorChange} label="Change lasso color" />
        <Button
          variant={drawing ? 'contained' : 'outlined'}
          disabled={!cellsReady}
          onClick={onToggleDrawing}
          sx={{ flex: 1, minWidth: 0 }}
          startIcon={
            <Icon
              icon="material-symbols-light:lasso-select-rounded"
              width={ICON_WIDTH}
              height={ICON_HEIGHT}
            />
          }
        >
          {drawing ? 'Drawing… (click here to cancel)' : 'Draw lasso'}
        </Button>
      </Box>

      {computing && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CircularProgress size={16} />
          <Typography variant="body2">Finding cells…</Typography>
        </Box>
      )}

      {error && <Alert severity="error">{error}</Alert>}

      {(selectedCount !== null || error) && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {selectedCount !== null && (
            <Box>
              <Typography variant="h5" component="p" sx={{ fontWeight: 600 }}>
                {selectedCount.toLocaleString()}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {selectedCount === 1 ? 'cell' : 'cells'} selected
                {totalCells > 0 && ` of ${totalCells.toLocaleString()}`}
              </Typography>
            </Box>
          )}

          <Box sx={{ display: 'flex', gap: 0.5, ml: 'auto' }}>
            {hasSelection && (
              <>
                <Tooltip title="Copy cell barcodes to the clipboard">
                  <IconButton
                    size="small"
                    color="primary"
                    aria-label="Copy cell barcodes"
                    onClick={() => run('copy')}
                  >
                    {busy === 'copy' ? (
                      <CircularProgress size={ICON_WIDTH} color="inherit" />
                    ) : (
                      <Icon
                        icon="material-symbols-light:content-copy-outline"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    )}
                  </IconButton>
                </Tooltip>
                <Tooltip title="Download cell barcodes as a .csv">
                  <IconButton
                    size="small"
                    color="primary"
                    aria-label="Download cell barcodes"
                    onClick={() => run('download')}
                  >
                    {busy === 'download' ? (
                      <CircularProgress size={ICON_WIDTH} color="inherit" />
                    ) : (
                      <Icon
                        icon="material-symbols-light:download"
                        width={ICON_WIDTH}
                        height={ICON_HEIGHT}
                      />
                    )}
                  </IconButton>
                </Tooltip>
              </>
            )}
            <Tooltip title="Clear the selection">
              <IconButton size="small" aria-label="Clear selection" onClick={onClear}>
                <Icon
                  icon="material-symbols-light:delete-outline"
                  width={ICON_WIDTH}
                  height={ICON_HEIGHT}
                />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>
      )}

      {selectedCount === 0 && (
        <Typography variant="body2" color="text.secondary">
          No cells inside that region. Draw again around some cells.
        </Typography>
      )}

      {feedback && <Alert severity={feedback.severity}>{feedback.text}</Alert>}
    </Box>
  );
};

export default React.memo(LassoMenu);
