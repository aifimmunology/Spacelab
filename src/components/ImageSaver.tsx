import type { RefObject } from 'react';
import { saveAs } from 'file-saver';

import type {
  TranscriptsDropdownSelectionType,
  CellAnnotationsColorMapType,
} from '../config/types';
import { VIRIDIS_STOPS, formatContinuousValue } from '../utils/functions';
import { generateBlendedHeatmapColors } from './BlendedHeatmap';

// Capture the current DeckGL view as a small JPEG data URL, for the "saved views"
// thumbnails. Reuses the same canvas extraction as handleImageDownload, but
// downscales (and uses JPEG) so a handful fit comfortably in localStorage. Returns
// null if the deck/canvas isn't available. Relies on the canvas being readable
// (DeckGL is configured with preserveDrawingBuffer).
export const captureViewThumbnail = (deckRef: RefObject<any>, maxWidth = 360): string | null => {
  const deckComponent = deckRef.current;
  if (!deckComponent) return null;

  const deckInstance = deckComponent.deck || deckComponent;
  const canvas = (
    typeof deckInstance.getCanvas === 'function' ? deckInstance.getCanvas() : deckInstance.canvas
  ) as HTMLCanvasElement | undefined;
  if (!canvas?.width || !canvas.height) return null;

  try {
    const scale = Math.min(1, maxWidth / canvas.width);
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) return null;

    // The deck canvas can be transparent — fill black first, matching the export.
    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, 0, w, h);

    return out.toDataURL('image/jpeg', 0.7);
  } catch (err) {
    console.warn('Failed to capture view thumbnail', err);
    return null;
  }
};

export const handleImageDownload = async (
  deckRef: RefObject<any>, // Simplify to any to bypass strict type checking here
  cellAnnotationsSelection: { label: string; value: string } | null,
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMapType,
  transcriptsViewType: string,
  _transcriptHeatmapCountRange: [number, number],
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptColors: Record<string, number[]>,
  layerVisibility: Record<string, boolean>,
  pairedTranscripts: string[],
  cellColorOverrides: Record<string, [number, number, number]>,
  celltypeHierarchy: any,
  tissueManifestEntry?: {
    majorLabel?: string;
    filterableMetadata?: Record<string, string | string[]>;
  } | null,
  cellsAnnotationType?: 'categorical' | 'continuous',
  cellsContinuousRange?: [number, number] | null,
  // "View as counts": the focused gene whose per-cell expression colors the
  // polygons, plus its value range — used to draw a viridis scale legend.
  expressionGene?: string | null,
  expressionRange?: [number, number] | null,
  // Tissue image markers currently displayed (visible active channels): the
  // marker name + the color it's rendered with. Empty when the layer is hidden.
  imageMarkers: { name: string; color: [number, number, number] }[] = [],
  // Whole-layer visibility (the sidebar eye toggles). When a data layer is
  // hidden it's dropped from the legend, mirroring the on-screen view.
  cellsLayerVisible: boolean = true,
  transcriptsLayerVisible: boolean = true,
  // When false, the cells/transcripts/markers legend panel is skipped entirely.
  // The Allen Institute logo, minimap (baked into the deck canvas), and scale bar
  // are still included.
  includeLegend: boolean = true,
  // Optional custom color gradient for continuous obs annotations (viridis
  // default). Applies only to the continuous annotation legend, not the
  // expression overlay.
  continuousScaleStops: [number, number, number][] = VIRIDIS_STOPS,
  // Cells per category (indexed like cellAnnotationsCats), so the legend lists
  // categories in the sidebar's order: most cells first.
  cellAnnotationsCounts: number[] = [],
) => {
  const deckComponent = deckRef.current;
  if (!deckComponent) {
    console.warn('No deck component found');
    return;
  }

  // @deck.gl/react exposes the core Deck.gl instance inside the `.deck` property
  const deckInstance = deckComponent.deck || deckComponent;

  // Safely extract the canvas
  const canvas = (
    typeof deckInstance.getCanvas === 'function' ? deckInstance.getCanvas() : deckInstance.canvas
  ) as HTMLCanvasElement;

  if (!canvas) {
    console.warn('No canvas found');
    return;
  }

  // Higher resolution scale factor
  const scale = 2; // or 3 for even higher resolution

  // create merged canvas with deckgl to add other elements too
  const merged = document.createElement('canvas');
  merged.width = canvas.width * scale;
  merged.height = canvas.height * scale;
  const ctx = merged.getContext('2d');
  if (!ctx) return;

  // Scale the context for higher resolution
  ctx.scale(scale, scale);

  // Canvas text doesn't trigger font loading the way the DOM does, so make
  // sure the weights we draw with are ready before rendering any text.
  if (document.fonts) {
    await Promise.all([
      document.fonts.load("14px 'AllenInstitutePlusText'"),
      document.fonts.load("bold 14px 'AllenInstitutePlusText'"),
    ]).catch(() => {
      /* fall back to sans-serif if loading fails */
    });
  }

  // Fill background with black
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // need to redraw deck so it isn't transparent
  ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height);

  // The deck canvas is in device pixels, but the on-screen overlays (scale bar,
  // legend sizes) are in CSS pixels. Draw every overlay in CSS-pixel space so
  // they keep their on-screen proportions — otherwise on a retina display the
  // scale bar comes out half its true length.
  const dpr = canvas.clientWidth ? canvas.width / canvas.clientWidth : 1;
  const W = canvas.width / dpr;
  const H = canvas.height / dpr;
  ctx.save();
  ctx.scale(dpr, dpr);

  drawSizeLegend(ctx, W, H);
  drawMinimapOutline(ctx, canvas);
  await drawLogo(ctx, H);

  if (includeLegend) {
    drawLegendCard(
      ctx,
      H,
      buildLegendSections(ctx, H, {
        cellAnnotationsSelection,
        cellAnnotationsCats,
        cellAnnotationsColorMap,
        transcriptsViewType,
        transcriptSelection,
        transcriptColors,
        layerVisibility,
        pairedTranscripts,
        cellColorOverrides,
        celltypeHierarchy,
        cellsAnnotationType,
        cellsContinuousRange,
        expressionGene,
        expressionRange,
        imageMarkers,
        cellsLayerVisible,
        transcriptsLayerVisible,
        continuousScaleStops,
        cellAnnotationsCounts,
      }),
    );
  }
  ctx.restore();
  // generate filename
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  const formattedDateTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  // pull majorLabel + filterable metadata from the manifest entry; a list value
  // is joined so it stays in a single filename segment
  const flat = (v: string | string[] | undefined): string =>
    Array.isArray(v) ? v.join('-') : (v ?? '');
  const meta = tissueManifestEntry?.filterableMetadata;
  const fileNameParts = [
    tissueManifestEntry?.majorLabel,
    flat(meta?.species),
    flat(meta?.platform),
    flat(meta?.tissueType),
  ].filter((part): part is string => Boolean(part && part !== 'Unknown'));

  const imageFileName: string =
    `${fileNameParts.join('-')}-spatial-viewer-image-${formattedDateTime}`.replaceAll(' ', '-');

  // export
  merged.toBlob((blob) => {
    if (blob) saveAs(blob, imageFileName);
  });
};

// Mirrors the on-screen SizeLegend: the same snapped label and the same rendered
// bar length (read straight off the DOM, in CSS px), anchored bottom-right.
const drawSizeLegend = (ctx: CanvasRenderingContext2D, W: number, H: number) => {
  const legend = document.getElementById('size-legend-text');
  const bar = document.getElementById('size-legend-bar');
  if (!legend || !bar) return;

  const label = legend.textContent || '';
  const barWidth = bar.getBoundingClientRect().width || 150;
  const barHeight = 3;
  const padX = 8;
  const padY = 6;
  const gap = 8;

  ctx.font = font(11);
  const textWidth = ctx.measureText(label).width;
  const boxWidth = textWidth + gap + barWidth + padX * 2;
  const boxHeight = 11 + padY * 2;
  const boxX = W - MARGIN - boxWidth;
  const boxY = H - MARGIN - boxHeight;
  const centerY = boxY + boxHeight / 2;

  ctx.fillStyle = CARD_BG;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 4);
  ctx.fill();

  ctx.fillStyle = TEXT;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(label, boxX + padX, centerY);

  ctx.beginPath();
  ctx.roundRect(
    boxX + padX + textWidth + gap,
    centerY - barHeight / 2,
    barWidth,
    barHeight,
    barHeight / 2,
  );
  ctx.fill();
};

// The minimap's white outline is a DOM overlay (see DeckLayers), not part of the
// deck canvas, so redraw it from its on-screen rect. Absent when the minimap is hidden.
const drawMinimapOutline = (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => {
  const outline = document.getElementById('minimap-outline');
  if (!outline) return;
  const box = outline.getBoundingClientRect();
  const origin = canvas.getBoundingClientRect();
  ctx.strokeStyle = 'white';
  ctx.lineWidth = 1;
  // Inset half a pixel to match the CSS border-box (border drawn inside the box).
  ctx.strokeRect(
    box.left - origin.left + 0.5,
    box.top - origin.top + 0.5,
    box.width - 1,
    box.height - 1,
  );
};

// --- Legend card ---------------------------------------------------------
// All sizes are CSS px. The card is sized to its content and floats top-left,
// so the tissue stays visible; sections stack vertically and spill into a new
// column only when they'd run past the bottom of the image.

const FONT_FAMILY = "'AllenInstitutePlusText', sans-serif";
const font = (px: number, weight: 'normal' | 'bold' = 'normal') =>
  `${weight} ${px}px ${FONT_FAMILY}`;
const rgb = (c: number[]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

const TEXT = 'rgba(255, 255, 255, 0.95)';
const MUTED = 'rgba(255, 255, 255, 0.6)';
const CARD_BG = 'rgba(0, 0, 0, 0.82)';
const MARGIN = 12;
const PAD = 10;
const SECTION_GAP = 12;
const TITLE_H = 17;
const SUBTITLE_H = 14;
const ROW_H = 15;
const SWATCH = 9;
const SWATCH_GAP = 6;
const COL_GAP = 14;
const MAX_LABEL_W = 150;
const BAR_W = 140;
const BAR_H = 8;
const LOGO_H = 36;
const GREY = [128, 128, 128];

type Section = { width: number; height: number; draw: (x: number, y: number) => void };
type ListRow = { kind: 'header' | 'item'; text: string; color?: number[] };

const truncate = (ctx: CanvasRenderingContext2D, text: string, maxW: number) => {
  if (ctx.measureText(text).width <= maxW) return text;
  let len = text.length - 1;
  while (len > 0 && ctx.measureText(`${text.slice(0, len)}…`).width > maxW) len--;
  return `${text.slice(0, len)}…`;
};

const drawTitle = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
) => {
  ctx.fillStyle = TEXT;
  ctx.font = font(12, 'bold');
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(truncate(ctx, text, maxW), x, y);
};

const drawSubtitle = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
) => {
  ctx.fillStyle = MUTED;
  ctx.font = font(10);
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(truncate(ctx, text, maxW), x, y);
};

const titleWidth = (ctx: CanvasRenderingContext2D, title: string, subtitle?: string) => {
  ctx.font = font(12, 'bold');
  let w = ctx.measureText(title).width;
  if (subtitle) {
    ctx.font = font(10);
    w = Math.max(w, ctx.measureText(subtitle).width);
  }
  return Math.min(w, MAX_LABEL_W + SWATCH + SWATCH_GAP);
};

// A swatch + label list that wraps into as many columns as it needs to stay
// under maxH. Group headers are never left orphaned at the bottom of a column.
const listSection = (
  ctx: CanvasRenderingContext2D,
  title: string,
  rows: ListRow[],
  round: boolean,
  maxH: number,
): Section | null => {
  if (rows.length === 0) return null;

  ctx.font = font(11);
  const labelW = Math.min(MAX_LABEL_W, Math.max(...rows.map((r) => ctx.measureText(r.text).width)));
  const colW = SWATCH + SWATCH_GAP + labelW;
  const rowsPerCol = Math.max(4, Math.floor((maxH - TITLE_H) / ROW_H));

  const columns: ListRow[][] = [[]];
  rows.forEach((row, i) => {
    let col = columns[columns.length - 1];
    const isLastSlot = col.length === rowsPerCol - 1;
    const headerWouldOrphan = row.kind === 'header' && isLastSlot && i < rows.length - 1;
    if (col.length >= rowsPerCol || (headerWouldOrphan && col.length > 0)) {
      col = [];
      columns.push(col);
    }
    col.push(row);
  });

  const width = Math.max(
    columns.length * colW + (columns.length - 1) * COL_GAP,
    titleWidth(ctx, title),
  );
  const height = TITLE_H + Math.max(...columns.map((c) => c.length)) * ROW_H;

  return {
    width,
    height,
    draw: (x, y) => {
      drawTitle(ctx, title, x, y, width);
      columns.forEach((col, ci) => {
        const cx = x + ci * (colW + COL_GAP);
        col.forEach((row, ri) => {
          const ry = y + TITLE_H + ri * ROW_H;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          const midY = ry + ROW_H / 2 - 1;
          if (row.kind === 'header') {
            ctx.fillStyle = MUTED;
            ctx.font = font(10, 'bold');
            ctx.fillText(truncate(ctx, row.text, colW), cx, midY);
            return;
          }
          ctx.fillStyle = rgb(row.color || GREY);
          ctx.beginPath();
          if (round) ctx.arc(cx + SWATCH / 2, midY, SWATCH / 2, 0, Math.PI * 2);
          else ctx.roundRect(cx, midY - SWATCH / 2, SWATCH, SWATCH, 1.5);
          ctx.fill();
          ctx.fillStyle = TEXT;
          ctx.font = font(11);
          ctx.fillText(truncate(ctx, row.text, labelW), cx + SWATCH + SWATCH_GAP, midY);
        });
      });
    },
  };
};

// Horizontal color bar, low → high left to right, with end labels.
const gradientSection = (
  ctx: CanvasRenderingContext2D,
  title: string,
  subtitle: string | undefined,
  stops: number[][],
  lowLabel: string,
  highLabel: string,
): Section => {
  const width = Math.max(BAR_W, titleWidth(ctx, title, subtitle));
  const barY = TITLE_H + (subtitle ? SUBTITLE_H : 0) + 2;
  const height = barY + BAR_H + 4 + 11;
  return {
    width,
    height,
    draw: (x, y) => {
      drawTitle(ctx, title, x, y, width);
      if (subtitle) drawSubtitle(ctx, subtitle, x, y + TITLE_H, width);
      const grad = ctx.createLinearGradient(x, 0, x + BAR_W, 0);
      stops.forEach((c, i) => {
        grad.addColorStop(i / (stops.length - 1), rgb(c));
      });
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, y + barY, BAR_W, BAR_H, 2);
      ctx.fill();
      ctx.fillStyle = MUTED;
      ctx.font = font(10);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(lowLabel, x, y + barY + BAR_H + 3);
      ctx.textAlign = 'right';
      ctx.fillText(highLabel, x + BAR_W, y + barY + BAR_H + 3);
      ctx.textAlign = 'left';
    },
  };
};

// 2D legend for the paired-transcript blend, drawn from the exact color grid the
// layer samples (x = first gene, y = second gene, both increasing away from the
// black low/low corner at bottom-left).
const pairedSection = (
  ctx: CanvasRenderingContext2D,
  pairedTranscripts: string[],
): Section | null => {
  if (pairedTranscripts.length !== 2) return null;
  const [name1, name2] = [...pairedTranscripts].sort();
  const N = 25;
  const G = 64;
  const AXIS = 14;
  const colors = generateBlendedHeatmapColors(N, N);

  const tile = document.createElement('canvas');
  tile.width = N;
  tile.height = N;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;
  const img = tctx.createImageData(N, N);
  for (let row = 0; row < N; row++) {
    for (let col = 0; col < N; col++) {
      const src = ((N - 1 - row) * N + col) * 3; // flip so gene 2 increases upward
      const dst = (row * N + col) * 4;
      img.data[dst] = colors[src];
      img.data[dst + 1] = colors[src + 1];
      img.data[dst + 2] = colors[src + 2];
      img.data[dst + 3] = 255;
    }
  }
  tctx.putImageData(img, 0, 0);

  const title = 'Paired density';
  const width = Math.max(AXIS + G, titleWidth(ctx, title));
  const height = TITLE_H + G + AXIS;
  return {
    width,
    height,
    draw: (x, y) => {
      drawTitle(ctx, title, x, y, width);
      const gx = x + AXIS;
      const gy = y + TITLE_H;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(tile, gx, gy, G, G);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(gx + 0.5, gy + 0.5, G - 1, G - 1);

      ctx.fillStyle = TEXT;
      ctx.font = font(10);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'center';
      ctx.fillText(`${truncate(ctx, name1, G - 10)} →`, gx + G / 2, gy + G + 3);
      ctx.save();
      ctx.translate(x, gy + G / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${truncate(ctx, name2, G - 10)} →`, 0, 0);
      ctx.restore();
      ctx.textAlign = 'left';
    },
  };
};

// Categorical cell-annotation rows, grouped under their top-level parent when a
// hierarchy level is plotted — the same grouping as the on-screen legend.
const buildCellRows = (
  cellAnnotationsSelection: { label: string; value: string },
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMapType,
  cellColorOverrides: Record<string, [number, number, number]>,
  layerVisibility: Record<string, boolean>,
  celltypeHierarchy: any,
  counts: number[],
): ListRow[] => {
  const hierarchyLevels: any = celltypeHierarchy?.celltype_hierarchy_levels || [];
  const hierarchyKeys = celltypeHierarchy?.keys || {};
  const l1Keys = Object.keys(hierarchyKeys);
  const colorOf = (celltype: string) =>
    cellColorOverrides[celltype] || cellAnnotationsColorMap[celltype] || GREY;

  const selectionValue = cellAnnotationsSelection.value;
  const isHierarchyLevelSelected = selectionValue
    ? hierarchyLevels.includes(selectionValue)
    : false;
  const isPlottingLevel1 = cellAnnotationsCats.every((cat: string) => l1Keys.includes(cat));
  // Same order as the sidebar legend: most cells first.
  const visibleCats = cellAnnotationsCats
    .map((celltype, idx) => ({ celltype, idx }))
    .filter(({ idx }) => layerVisibility[idx] !== false)
    .sort((a, b) => (counts[b.idx] || 0) - (counts[a.idx] || 0))
    .map(({ celltype }) => celltype);

  if (!(isHierarchyLevelSelected && !isPlottingLevel1)) {
    return visibleCats.map((c) => ({ kind: 'item', text: c, color: colorOf(c) }));
  }

  // Level names vary per dataset (e.g. label_L2/label_L3 or
  // label_coarse/label_medium/label_fine), so match catName against any
  // child-level array under each top-level parent.
  const getParentL1 = (catName: string) => {
    for (const [l1, levels] of Object.entries(
      hierarchyKeys as Record<string, Record<string, string[]>>,
    )) {
      for (const values of Object.values(levels)) {
        if (Array.isArray(values) && values.includes(catName)) return l1;
      }
    }
    return catName;
  };

  const grouped: Record<string, string[]> = {};
  visibleCats.forEach((c) => {
    const parent = getParentL1(c);
    if (!grouped[parent]) grouped[parent] = [];
    grouped[parent].push(c);
  });

  const sortedParents = Object.keys(grouped).sort((a, b) => {
    const aIdx = l1Keys.indexOf(a);
    const bIdx = l1Keys.indexOf(b);
    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
    if (aIdx !== -1) return -1;
    if (bIdx !== -1) return 1;
    return a.localeCompare(b);
  });

  return sortedParents.flatMap((parent): ListRow[] => [
    { kind: 'header', text: parent },
    ...grouped[parent].map((c): ListRow => ({ kind: 'item', text: c, color: colorOf(c) })),
  ]);
};

type LegendInputs = {
  cellAnnotationsSelection: { label: string; value: string } | null;
  cellAnnotationsCats: string[];
  cellAnnotationsColorMap: CellAnnotationsColorMapType;
  transcriptsViewType: string;
  transcriptSelection: TranscriptsDropdownSelectionType;
  transcriptColors: Record<string, number[]>;
  layerVisibility: Record<string, boolean>;
  pairedTranscripts: string[];
  cellColorOverrides: Record<string, [number, number, number]>;
  celltypeHierarchy: any;
  cellsAnnotationType?: 'categorical' | 'continuous';
  cellsContinuousRange?: [number, number] | null;
  expressionGene?: string | null;
  expressionRange?: [number, number] | null;
  imageMarkers: { name: string; color: [number, number, number] }[];
  cellsLayerVisible: boolean;
  transcriptsLayerVisible: boolean;
  continuousScaleStops: [number, number, number][];
  cellAnnotationsCounts: number[];
};

const availableHeight = (H: number) => H - 2 * MARGIN - 2 * PAD - LOGO_H - MARGIN;

const buildLegendSections = (
  ctx: CanvasRenderingContext2D,
  H: number,
  p: LegendInputs,
): Section[] => {
  // A hidden data layer (sidebar eye toggle off) is dropped from the legend,
  // mirroring the tissue markers, which arrive empty when their layer is hidden.
  const cellSel = p.cellsLayerVisible ? p.cellAnnotationsSelection : null;
  const genes = p.transcriptsLayerVisible ? p.transcriptSelection : [];
  const view = p.transcriptsViewType;

  const hasRange = (r?: [number, number] | null): r is [number, number] =>
    !!r && Number.isFinite(r[0]) && Number.isFinite(r[1]);
  // Counts, and scores once computed, color the polygons by expression, which
  // overrides the cell annotation — so only the expression scale is shown.
  const scoresActive = view === 'scores' && hasRange(p.expressionRange);
  const isExpressionOverlay = view === 'counts' || scoresActive;

  // Long categorical lists wrap into columns at ~60% of the image height, so the
  // card grows sideways a little rather than running down the whole image.
  const listMaxH = Math.max(160, availableHeight(H) * 0.6);
  const sections: (Section | null)[] = [
    listSection(
      ctx,
      'Markers',
      p.imageMarkers.map((m) => ({ kind: 'item', text: m.name, color: m.color })),
      false,
      listMaxH,
    ),
  ];

  if (cellSel && !isExpressionOverlay) {
    if (p.cellsAnnotationType === 'continuous') {
      if (p.cellsContinuousRange) {
        sections.push(
          gradientSection(
            ctx,
            cellSel.label,
            undefined,
            p.continuousScaleStops,
            formatContinuousValue(p.cellsContinuousRange[0]),
            formatContinuousValue(p.cellsContinuousRange[1]),
          ),
        );
      }
    } else {
      const rows = buildCellRows(
        cellSel,
        p.cellAnnotationsCats,
        p.cellAnnotationsColorMap,
        p.cellColorOverrides,
        p.layerVisibility,
        p.celltypeHierarchy,
        p.cellAnnotationsCounts,
      );
      sections.push(listSection(ctx, cellSel.label, rows, false, listMaxH));
    }
  }

  if (genes.length > 0) {
    const rangeLabels = (r?: [number, number] | null): [string, string] =>
      hasRange(r) ? [formatContinuousValue(r[0]), formatContinuousValue(r[1])] : ['Low', 'High'];

    if (view === 'counts') {
      sections.push(
        gradientSection(
          ctx,
          p.expressionGene || genes[0].label,
          'Normalized counts',
          VIRIDIS_STOPS,
          ...rangeLabels(p.expressionRange),
        ),
      );
    } else if (view === 'scores') {
      if (scoresActive) {
        sections.push(
          gradientSection(
            ctx,
            'Gene score',
            genes.map((g) => g.label).join(', '),
            VIRIDIS_STOPS,
            ...rangeLabels(p.expressionRange),
          ),
        );
      }
    } else if (view === 'heatmap') {
      sections.push(
        gradientSection(ctx, genes[0].label, 'Transcript density', VIRIDIS_STOPS, 'Low', 'High'),
      );
    } else if (view === 'paired') {
      sections.push(pairedSection(ctx, p.pairedTranscripts));
    } else {
      sections.push(
        listSection(
          ctx,
          'Transcripts',
          genes.map((g) => ({
            kind: 'item',
            text: g.label,
            color: p.transcriptColors[g.label] || GREY,
          })),
          true,
          listMaxH,
        ),
      );
    }
  }

  return sections.filter((s): s is Section => s !== null);
};

const drawLegendCard = (ctx: CanvasRenderingContext2D, H: number, sections: Section[]) => {
  if (sections.length === 0) return;
  const maxH = availableHeight(H);

  // Stack sections top-down; start a new column when the next one won't fit.
  const placed: { s: Section; x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let colW = 0;
  let cardW = 0;
  let cardH = 0;
  sections.forEach((s) => {
    if (y > 0 && y + s.height > maxH) {
      x += colW + SECTION_GAP * 2;
      y = 0;
      colW = 0;
    }
    placed.push({ s, x, y });
    colW = Math.max(colW, s.width);
    cardW = Math.max(cardW, x + s.width);
    cardH = Math.max(cardH, y + s.height);
    y += s.height + SECTION_GAP;
  });

  ctx.fillStyle = CARD_BG;
  ctx.beginPath();
  ctx.roundRect(MARGIN, MARGIN, cardW + PAD * 2, cardH + PAD * 2, 6);
  ctx.fill();

  for (const { s, x: sx, y: sy } of placed) s.draw(MARGIN + PAD + sx, MARGIN + PAD + sy);
};

// Allen Institute logo (same asset as the app header), small, bottom-left —
// opposite the scale bar, clear of the legend card.
const drawLogo = async (ctx: CanvasRenderingContext2D, H: number): Promise<void> => {
  try {
    const logo = await loadImage('ai-new-logo.png');
    const w = (logo.width / logo.height) * LOGO_H;
    ctx.drawImage(logo, MARGIN, H - MARGIN - LOGO_H, w, LOGO_H);
  } catch {
    /* export without the logo rather than failing */
  }
};
// Helper function to load images
const loadImage = (src: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // Important for CORS
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
};
