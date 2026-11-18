import * as React from 'react';
import { Box, Button, Chip, Link, TextField, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Icon as IconifyIcon } from '@iconify/react';

import { MAX_GENES_PER_GROUP, MAX_GROUP_NAME, cleanGroupName } from '../utils/geneGroups';
import { annotationFieldSx } from './dropdownStyle';
import { type GeneOption, GeneSearch } from './GeneSearch';
import { enter, popIn, riseIn } from './motion';
import { TOUCH } from './touch';

interface CustomGroupEditorProps {
  // Null when making a new group; the id of the group being edited otherwise.
  id: string | null;
  initialName: string;
  initialGenes: string[];
  // Names of the other groups, so a group isn't named like one it would be mistaken for.
  takenNames: string[];
  // The panel's genes in the order the Genes field lists them (built once by the menu).
  geneOptions: GeneOption[];
  disabled?: boolean;
  onSave: (id: string | null, name: string, genes: string[]) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}

// The form for a custom gene group: a name, and its genes added through the same
// dropdown as the main Genes field (search, or paste a list). Genes the panel lacks
// stay in the group, shown dimmed: it may be applied to a tissue that has them.
export function CustomGroupEditor({
  id,
  initialName,
  initialGenes,
  takenNames,
  geneOptions,
  disabled,
  onSave,
  onDelete,
  onClose,
}: CustomGroupEditorProps) {
  const [name, setName] = React.useState(initialName);
  const [genes, setGenes] = React.useState(initialGenes);

  // Panel genes by lowercase name: a typed or pasted name is matched ignoring case, and
  // stored as the panel spells it.
  const panelByLower = React.useMemo(
    () => new Map(geneOptions.map((g) => [g.label.toLowerCase(), g.label])),
    [geneOptions],
  );
  const options = React.useMemo(() => {
    const have = new Set(genes.map((g) => g.toLowerCase()));
    return geneOptions.filter((g) => !have.has(g.label.toLowerCase()));
  }, [geneOptions, genes]);
  const notInPanel = genes.filter((g) => !panelByLower.has(g.toLowerCase())).length;

  const addGenes = (names: string[]) =>
    setGenes((prev) => {
      const have = new Set(prev.map((g) => g.toLowerCase()));
      const next = [...prev];
      for (const n of names) {
        const gene = panelByLower.get(n.toLowerCase()) ?? n;
        if (next.length >= MAX_GENES_PER_GROUP) break;
        if (have.has(gene.toLowerCase())) continue;
        have.add(gene.toLowerCase());
        next.push(gene);
      }
      return next;
    });
  const removeGene = (gene: string) => setGenes((prev) => prev.filter((g) => g !== gene));

  const clean = cleanGroupName(name);
  const duplicate = takenNames.some((n) => n.toLowerCase() === clean.toLowerCase());
  const full = genes.length >= MAX_GENES_PER_GROUP;
  // What stands between the user and Save, said where they are looking.
  const blocker = !clean
    ? 'Name your group to save it'
    : duplicate
      ? 'Another group has this name'
      : genes.length === 0
        ? 'Add at least one gene to save'
        : null;

  const save = () => {
    if (blocker) return;
    onSave(id, clean, genes);
    onClose();
  };

  return (
    <Box
      sx={{
        mb: 1.5,
        p: 1.5,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.5,
        border: '1px solid',
        borderColor: (theme) => alpha(theme.palette.primary.main, 0.4),
        backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.04),
        borderRadius: '12px',
        ...enter(riseIn, { duration: 260 }),
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, color: 'primary.main' }}>
        <IconifyIcon
          icon={
            id === null
              ? 'material-symbols-light:add-circle-outline'
              : 'material-symbols-light:edit-outline'
          }
          width={18}
          height={18}
        />
        <Typography sx={{ fontSize: '0.8125rem', fontWeight: 600 }}>
          {id === null ? 'New gene group' : 'Edit gene group'}
        </Typography>
      </Box>

      <TextField
        autoFocus
        size="small"
        label="Group name"
        placeholder="e.g. T cell markers"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
        }}
        error={duplicate}
        helperText={duplicate ? 'Another group has this name' : undefined}
        sx={annotationFieldSx}
        slotProps={{
          inputLabel: { shrink: true },
          htmlInput: { maxLength: MAX_GROUP_NAME, style: { fontSize: '0.8125rem' } },
        }}
      />

      <Box>
        <GeneSearch
          label="Add genes to group"
          placeholder={full ? `Group is full (${MAX_GENES_PER_GROUP} genes)` : undefined}
          options={options}
          disabled={disabled || full}
          onPick={(gene) => addGenes([gene.label])}
          onPasteGenes={addGenes}
        />
        {genes.length === 0 ? (
          <Box
            sx={{
              mt: 1,
              py: 1.25,
              px: 1,
              textAlign: 'center',
              border: '1px dashed',
              borderColor: 'divider',
              borderRadius: '8px',
              color: 'text.secondary',
            }}
          >
            <Typography variant="caption">
              No genes yet. Search above, or paste a list to add many at once.
            </Typography>
          </Box>
        ) : (
          <Box
            role="group"
            aria-label="Genes in this group"
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 0.5,
              mt: 1,
              maxHeight: 132,
              overflowY: 'auto',
              scrollbarWidth: 'thin',
            }}
          >
            {genes.map((gene) => {
              const inPanel = panelByLower.has(gene.toLowerCase());
              const chip = (
                <Chip
                  key={gene}
                  size="small"
                  label={gene}
                  variant={inPanel ? 'filled' : 'outlined'}
                  onDelete={() => removeGene(gene)}
                  sx={[
                    {
                      fontSize: '0.75rem',
                      ...enter(popIn, { duration: 200 }),
                    },
                    inPanel
                      ? {
                          backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.12),
                          '&:hover': {
                            backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.2),
                          },
                        }
                      : { color: 'text.disabled', borderStyle: 'dashed' },
                  ]}
                />
              );
              return inPanel ? (
                chip
              ) : (
                <Tooltip key={gene} title="Not in this panel" arrow>
                  {chip}
                </Tooltip>
              );
            })}
          </Box>
        )}
        {genes.length > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center', mt: 0.75 }}>
            <Typography
              variant="caption"
              sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
            >
              <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                {genes.length} {genes.length === 1 ? 'gene' : 'genes'}
              </Box>
              {notInPanel > 0 && ` · ${notInPanel} not in this panel`}
            </Typography>
            <Link
              component="button"
              variant="caption"
              onClick={() => setGenes([])}
              sx={{ ml: 'auto', [TOUCH]: { py: 1 } }}
            >
              Clear genes
            </Link>
          </Box>
        )}
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {id !== null && onDelete && (
          <Button
            size="small"
            color="error"
            startIcon={<IconifyIcon icon="material-symbols-light:delete-outline" width={18} />}
            onClick={() => {
              onDelete(id);
              onClose();
            }}
            sx={{ textTransform: 'none', mr: 'auto' }}
          >
            Delete
          </Button>
        )}
        <Button size="small" onClick={onClose} sx={{ textTransform: 'none', ml: 'auto' }}>
          Cancel
        </Button>
        {/* A disabled button swallows hover, so the tooltip sits on a wrapper. */}
        <Tooltip title={blocker ?? ''} arrow>
          <span>
            <Button
              size="small"
              variant="contained"
              disabled={!!blocker}
              aria-label="Save group"
              onClick={save}
              sx={{ textTransform: 'none' }}
            >
              Save
            </Button>
          </span>
        </Tooltip>
      </Box>
    </Box>
  );
}
