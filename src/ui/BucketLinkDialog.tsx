import { useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Typography,
} from '@mui/material';

interface BucketLinkDialogProps {
  open: boolean;
  // True while a submitted URL's manifest fetch is in flight — disables the
  // field/button so a second submit can't race the first.
  loading?: boolean;
  // Set when the user's own submitted URL failed (bad format, unreachable, no
  // manifest there, CORS). Shown next to the field; null/undefined shows nothing.
  error?: string | null;
  onSubmit: (url: string) => void;
}

// Shown in place of the tissue-set manifest when the app is launched with no data
// (tissue-set-manifest.json missing or unreachable). Not dismissable — without a
// manifest there's nothing else the landing page can show. Kept mounted (see the
// Dialog's keepMounted below) so the typed URL survives a retry that closes and
// reopens this dialog.
export default function BucketLinkDialog({
  open,
  loading,
  error,
  onSubmit,
}: BucketLinkDialogProps) {
  const [url, setUrl] = useState('');

  const handleSubmit = () => {
    const trimmed = url.trim();
    if (trimmed && !loading) onSubmit(trimmed);
  };

  return (
    <Dialog open={open} maxWidth="sm" fullWidth disableEscapeKeyDown keepMounted>
      <DialogTitle sx={{ pb: 1 }}>Connect a data source</DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          No tissue data was found. Paste a link to a cloud bucket to load a tissue set.
        </Typography>
        <TextField
          autoFocus
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSubmit();
          }}
          placeholder="gs://my-bucket/spatial-data"
          fullWidth
          size="small"
          disabled={loading}
          error={!!error}
          slotProps={{ input: { sx: { fontFamily: 'monospace', fontSize: '0.8rem' } } }}
        />
        {error && (
          <Typography variant="caption" color="error" sx={{ display: 'block', mt: 1 }}>
            {error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button
          onClick={handleSubmit}
          disabled={!url.trim() || loading}
          variant="contained"
          size="small"
        >
          {loading ? 'Loading…' : 'Load'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
