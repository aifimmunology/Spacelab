import { useRef, useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Typography,
  InputAdornment,
  IconButton,
  Tooltip,
} from '@mui/material';
import { Icon } from '@iconify/react';

interface ShareLinkDialogProps {
  open: boolean;
  url: string;
  onClose: () => void;
}

// Fallback dialog shown when navigator.clipboard is unavailable (e.g. cross-origin
// iframe without clipboard-write permission). Renders the share URL in a selectable
// text field with a one-click copy button and a plain-text fallback instruction.
export default function ShareLinkDialog({ open, url, onClose }: ShareLinkDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [justCopied, setJustCopied] = useState(false);

  const tryCopy = () => {
    // execCommand is deprecated but works in contexts where the Clipboard API
    // doesn't (non-secure iframes). Select the field first so it acts as the
    // copy source.
    inputRef.current?.select();
    try {
      document.execCommand('copy');
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 2000);
    } catch {
      // execCommand also unavailable — user must copy manually; field is selected.
    }
  };

  const handleOpen = () => {
    // Auto-select the URL when the dialog opens so the user can copy immediately.
    setTimeout(() => inputRef.current?.select(), 50);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ transition: { onEntered: handleOpen } }}
    >
      <DialogTitle sx={{ pb: 1 }}>Share this view</DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          Copy the link below to share the current view.
        </Typography>
        <TextField
          inputRef={inputRef}
          value={url}
          fullWidth
          size="small"
          slotProps={{
            input: {
              readOnly: true,
              sx: { fontFamily: 'monospace', fontSize: '0.8rem' },
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={justCopied ? 'Copied!' : 'Copy link'}>
                    <IconButton onClick={tryCopy} edge="end" size="small" aria-label="Copy link">
                      <Icon
                        icon={
                          justCopied
                            ? 'material-symbols-light:check'
                            : 'material-symbols-light:content-copy-outline'
                        }
                      />
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ),
            },
          }}
          onClick={() => inputRef.current?.select()}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} size="small">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
