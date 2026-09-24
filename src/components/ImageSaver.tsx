import type { RefObject } from 'react';
import { saveAs } from 'file-saver';

import type {
  TranscriptsDropdownSelectionType,
  CellAnnotationsColorMapType,
} from '../config/types';
import { VIRIDIS_STOPS, formatContinuousValue } from '../utils/functions';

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
  transcriptHeatmapCountRange: [number, number],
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

  // add size legend
  drawSizeLegend(ctx, canvas);

  if (includeLegend) {
    // add cells and transcript legends (also draws the logo)
    await drawLegendsPanel(
      ctx,
      canvas,
      cellAnnotationsSelection,
      cellAnnotationsCats,
      cellAnnotationsColorMap,
      transcriptsViewType,
      transcriptHeatmapCountRange,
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
    );
  } else {
    // Legend omitted: still include the logo (minimap + scale bar are already drawn).
    await drawLogos(ctx, canvas);
  }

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

// Mirrors the on-screen SizeLegend exactly: the same snapped label and the same
// rendered bar length (read straight off the DOM so the exported bar matches
// whatever is currently displayed), drawn as a rounded pill with the text beside
// a thick rounded white line. Layout constants match SizeLegend's inline styles.
const drawSizeLegend = (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => {
  const legend = document.getElementById('size-legend-text');
  const bar = document.getElementById('size-legend-bar');
  if (!legend || !bar) return;

  const label = legend.textContent || '';
  const barWidth = bar.getBoundingClientRect().width || 150;
  const barHeight = 4; // matches SizeLegend's bar height
  const fontSize = 14; // matches SizeLegend's fontSize
  const padX = 10; // matches SizeLegend padding "5px 10px" (horizontal)
  const padY = 8;
  const gap = 10; // matches SizeLegend's flex gap

  ctx.font = `${fontSize}px 'AllenInstitutePlusText', sans-serif`;
  const textWidth = ctx.measureText(label).width;

  const contentWidth = textWidth + gap + barWidth;
  const boxWidth = contentWidth + padX * 2;
  const boxHeight = Math.max(fontSize, barHeight) + padY * 2;

  // Anchored bottom-right, 10px from each edge (matching SizeLegend's position).
  const boxX = canvas.width - 10 - boxWidth;
  const boxY = canvas.height - 10 - boxHeight;
  const centerY = boxY + boxHeight / 2;

  // Background pill
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 5);
  ctx.fill();

  // Label text (vertically centered)
  const textX = boxX + padX;
  ctx.fillStyle = 'white';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(label, textX, centerY);

  // Thick rounded white line
  const barX = textX + textWidth + gap;
  ctx.fillStyle = 'white';
  ctx.beginPath();
  ctx.roundRect(barX, centerY - barHeight / 2, barWidth, barHeight, barHeight / 2);
  ctx.fill();
};

const drawLegendsPanel = async (
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  cellAnnotationsSelectionArg: { label: string; value: string } | null,
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMapType,
  transcriptsViewType: string,
  transcriptHeatmapCountRange: [number, number],
  transcriptSelectionArg: TranscriptsDropdownSelectionType,
  transcriptColors: Record<string, number[]>,
  layerVisibility: Record<string, boolean>,
  pairedTranscripts: string[],
  cellColorOverrides: Record<string, [number, number, number]>,
  celltypeHierarchy: any,
  cellsAnnotationType?: 'categorical' | 'continuous',
  cellsContinuousRange?: [number, number] | null,
  expressionGene?: string | null,
  expressionRange?: [number, number] | null,
  imageMarkers: { name: string; color: [number, number, number] }[] = [],
  cellsLayerVisible: boolean = true,
  transcriptsLayerVisible: boolean = true,
  // Optional custom color gradient for continuous obs annotations (viridis default).
  continuousScaleStops: [number, number, number][] = VIRIDIS_STOPS,
) => {
  // A hidden data layer (sidebar eye toggle off) is dropped from the legend, so
  // treat its selection as empty — mirroring the tissue markers, which arrive
  // empty when their layer is hidden.
  const cellAnnotationsSelection = cellsLayerVisible ? cellAnnotationsSelectionArg : null;
  const transcriptSelection = transcriptsLayerVisible
    ? transcriptSelectionArg
    : ([] as typeof transcriptSelectionArg);

  // In "counts" mode the polygons are colored by the focused gene's expression,
  // which OVERRIDES the cell annotation — so only the expression scale legend is
  // shown (no cell-annotation legend), similar to the heatmap.
  const isCounts = transcriptsViewType === 'counts';
  // Scores mode colors polygons only once a score has been computed (a finite
  // range is present). Like counts, it overrides the cell-annotation legend.
  const scoresActive =
    transcriptsViewType === 'scores' &&
    !!expressionRange &&
    Number.isFinite(expressionRange[0]) &&
    Number.isFinite(expressionRange[1]);
  const isExpressionOverlay = isCounts || scoresActive;

  // only draw panel if there are legends to show
  if (!cellAnnotationsSelection && transcriptSelection.length === 0 && imageMarkers.length === 0) {
    // Still draw logo even if no legends
    await drawLogos(ctx, canvas);
    return;
  }

  // Calculate space needed for transcripts section at the bottom
  let transcriptsNeededHeight = 0;
  if (transcriptSelection.length > 0) {
    if (transcriptsViewType === 'paired') {
      transcriptsNeededHeight = 200;
    } else if (transcriptsViewType === 'scores') {
      // gene-name list + viridis bar + labels (only once a score is computed)
      transcriptsNeededHeight = scoresActive ? transcriptSelection.length * 15 + 240 : 0;
    } else if (transcriptsViewType === 'heatmap' || isCounts) {
      transcriptsNeededHeight = 250;
    } else {
      transcriptsNeededHeight = transcriptSelection.length * 17 + 45;
    }
  }

  // Set up elements and hierarchy grouping exactly like the UI legend
  type LegendElement =
    | { type: 'header'; text: string }
    | { type: 'item'; text: string; color: [number, number, number]; idx: number };

  const elements: LegendElement[] = [];

  // Continuous cell annotations are drawn as a viridis gradient bar (below),
  // not as per-category rows, so skip building categorical legend elements.
  // In counts/scores mode the annotation is overridden by expression — skip it entirely.
  if (!isExpressionOverlay && cellAnnotationsSelection && cellsAnnotationType !== 'continuous') {
    const hierarchyLevels: any = celltypeHierarchy?.celltype_hierarchy_levels || [];
    const hierarchyKeys = celltypeHierarchy?.keys || {};
    const l1Keys = Object.keys(hierarchyKeys);

    const selectionValue = cellAnnotationsSelection.value;
    const isHierarchyLevelSelected = selectionValue
      ? hierarchyLevels.includes(selectionValue)
      : false;
    const isPlottingLevel1 = cellAnnotationsCats.every((cat: string) => l1Keys.includes(cat));
    const shouldGroup = isHierarchyLevelSelected && !isPlottingLevel1;

    // Level names vary per dataset (e.g. label_L2/label_L3 or
    // label_coarse/label_medium/label_fine), so match catName against any
    // child-level array under each top-level parent.
    const getParentL1 = (catName: string) => {
      for (const [l1, levels] of Object.entries(
        hierarchyKeys as Record<string, Record<string, string[]>>,
      )) {
        for (const values of Object.values(levels)) {
          if (Array.isArray(values) && values.includes(catName)) {
            return l1;
          }
        }
      }
      return catName; // Fallback if not found in hierarchy
    };

    if (!shouldGroup) {
      cellAnnotationsCats.forEach((celltype: string, idx: number) => {
        if (layerVisibility[idx] !== false) {
          const color = cellColorOverrides[celltype] ||
            cellAnnotationsColorMap[celltype] || [128, 128, 128];
          elements.push({ type: 'item', text: celltype, color, idx });
        }
      });
    } else {
      const groupedItems: Record<string, { celltype: string; idx: number }[]> = {};

      cellAnnotationsCats.forEach((celltype: string, idx: number) => {
        if (layerVisibility[idx] !== false) {
          const parent = getParentL1(celltype);
          if (!groupedItems[parent]) {
            groupedItems[parent] = [];
          }
          groupedItems[parent].push({ celltype, idx });
        }
      });

      const sortedParents = Object.keys(groupedItems).sort((a, b) => {
        const aIdx = l1Keys.indexOf(a);
        const bIdx = l1Keys.indexOf(b);
        if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
        if (aIdx !== -1) return -1;
        if (bIdx !== -1) return 1;
        return a.localeCompare(b);
      });

      sortedParents.forEach((parentKey) => {
        elements.push({ type: 'header', text: parentKey });
        groupedItems[parentKey].forEach(({ celltype, idx }) => {
          const color = cellColorOverrides[celltype] ||
            cellAnnotationsColorMap[celltype] || [128, 128, 128];
          elements.push({ type: 'item', text: celltype, color, idx });
        });
      });
    }
  }

  // Calculate layout coordinates for dynamic multi-column layout
  const columnWidth = 210;
  const startX = 20;
  const logoHeight = 40;
  const logoBottomMargin = 18;
  const currentY = logoHeight + logoBottomMargin + 10;

  let cellAnnotationsTitleHeight = 0;
  if (cellAnnotationsSelection && elements.length > 0) {
    cellAnnotationsTitleHeight = 26;
  }

  const cellLegendStartY = currentY + cellAnnotationsTitleHeight;
  let colY = cellLegendStartY;
  let columnIndex = 0;
  const maxY = canvas.height - transcriptsNeededHeight - 45;

  const laidOutElements = elements.map((element) => {
    const elementHeight = element.type === 'header' ? 22 : 17;
    if (colY > cellLegendStartY && colY + elementHeight > maxY) {
      columnIndex += 1;
      colY = cellLegendStartY;
    }
    const itemX = startX + columnIndex * columnWidth;
    const itemY = colY;
    colY += elementHeight;
    return { element, x: itemX, y: itemY };
  });

  const totalColumns = elements.length > 0 ? columnIndex + 1 : 0;

  // Bottom of the cell-annotation content in the LEFT column, so the transcripts
  // section can flow directly beneath it instead of being pinned to the canvas
  // bottom (which left a large gap once categories were unchecked). Covers the
  // categorical rows (left column only), the continuous viridis bar, and the
  // no-cells case.
  let cellSectionBottomLeft = currentY;
  const leftColumnItems = laidOutElements.filter(({ x }) => x === startX);
  if (leftColumnItems.length > 0) {
    cellSectionBottomLeft = Math.max(
      ...leftColumnItems.map(({ element, y }) => y + (element.type === 'header' ? 22 : 17)),
    );
  } else if (
    !isExpressionOverlay &&
    cellAnnotationsSelection &&
    cellsAnnotationType === 'continuous' &&
    cellsContinuousRange
  ) {
    cellSectionBottomLeft = currentY + 40 + 18 + 20; // bar top offset + bar height + labels
  }

  // Tissue markers get their own column to the right of the cell columns (or the
  // first column when there are no cell annotations).
  const markersColumnIndex = totalColumns;
  const columnsWithMarkers = totalColumns + (imageMarkers.length > 0 ? 1 : 0);
  const panelWidth = Math.max(280, startX + columnsWithMarkers * columnWidth + 10);

  // Background panel
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.fillRect(0, 0, panelWidth, canvas.height);

  // Draw logo at the top
  await drawLogos(ctx, canvas);

  // Cell annotations section
  if (cellAnnotationsSelection && elements.length > 0) {
    drawSectionTitle(ctx, cellAnnotationsSelection.label, 15, currentY);

    laidOutElements.forEach(({ element, x, y }) => {
      if (element.type === 'header') {
        ctx.fillStyle = 'white';
        ctx.font = "bold 12px 'AllenInstitutePlusText', sans-serif";
        ctx.textBaseline = 'top';
        ctx.fillText(element.text, x, y + 4);

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + 18);
        ctx.lineTo(x + columnWidth - 20, y + 18);
        ctx.stroke();
      } else {
        const boxSize = 11;
        const color = element.color;

        ctx.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
        ctx.fillRect(x, y + 2, boxSize, boxSize);

        ctx.fillStyle = 'white';
        ctx.font = "11px 'AllenInstitutePlusText', sans-serif";
        ctx.textBaseline = 'top';

        const labelX = x + boxSize + 8;
        const maxTextWidth = columnWidth - boxSize - 26;

        let text = element.text;
        const metrics = ctx.measureText(text);
        if (metrics.width > maxTextWidth) {
          for (let len = text.length - 1; len > 0; len--) {
            const truncated = `${text.substring(0, len)}...`;
            if (ctx.measureText(truncated).width <= maxTextWidth) {
              text = truncated;
              break;
            }
          }
        }

        ctx.fillText(text, labelX, y + 2);
      }
    });
  }

  // Continuous cell annotation legend (custom/viridis gradient + numeric range)
  if (
    !isExpressionOverlay &&
    cellAnnotationsSelection &&
    cellsAnnotationType === 'continuous' &&
    cellsContinuousRange
  ) {
    drawSectionTitle(ctx, cellAnnotationsSelection.label, 15, currentY);

    const barX = 20;
    const barY = currentY + 40;
    const barWidth = 180;
    const barHeight = 18;

    const grad = ctx.createLinearGradient(barX, barY, barX + barWidth, barY);
    continuousScaleStops.forEach((c, i) => {
      grad.addColorStop(i / (continuousScaleStops.length - 1), `rgb(${c[0]}, ${c[1]}, ${c[2]})`);
    });
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barWidth, barHeight, 4);
    ctx.fill();

    const [min, max] = cellsContinuousRange;

    ctx.fillStyle = 'white';
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(formatContinuousValue(min), barX, barY + barHeight + 4);
    ctx.textAlign = 'right';
    ctx.fillText(formatContinuousValue(max), barX + barWidth, barY + barHeight + 4);
    ctx.textAlign = 'left'; // reset for subsequent drawing
  }

  // Tissue markers section — a color swatch + marker name per displayed channel,
  // in its own column (top-aligned with the cell annotations title). Mirrors the
  // on-screen tissue-image legend; only the currently visible active markers are
  // passed in (see useImageLayer's imageLegend).
  if (imageMarkers.length > 0) {
    const markersX = startX + markersColumnIndex * columnWidth;
    drawSectionTitle(ctx, 'Markers', markersX - 5, currentY);
    drawLegendItems(
      ctx,
      imageMarkers.map((m) => m.name),
      imageMarkers.map((m) => m.color),
      markersX,
      currentY + 26,
      true,
    );
  }

  // Transcripts section (only if there are transcripts, drawn at the bottom left).
  // In scores mode, only draw it once a score has been computed (otherwise the
  // polygons show the cell annotation, whose legend is drawn above instead).
  if (transcriptSelection.length > 0 && !(transcriptsViewType === 'scores' && !scoresActive)) {
    // Flow the transcripts right below the cell legend, but never past the point
    // where the section would overflow the bottom of the canvas.
    const bottomAnchoredY = canvas.height - transcriptsNeededHeight - 20;
    const flowedY = cellSectionBottomLeft + 25;
    const transcriptsStartY = Math.min(flowedY, bottomAnchoredY);
    drawSectionTitle(
      ctx,
      isCounts ? 'Expression' : transcriptsViewType === 'scores' ? 'Gene scores' : 'Transcripts',
      15,
      transcriptsStartY,
    );
    drawTranscriptItems(
      ctx,
      transcriptsViewType,
      transcriptHeatmapCountRange,
      transcriptSelection,
      transcriptColors,
      20,
      transcriptsStartY + 26,
      pairedTranscripts,
      expressionGene,
      expressionRange,
    );
  }
};

const drawSectionTitle = (ctx: CanvasRenderingContext2D, title: string, x: number, y: number) => {
  ctx.fillStyle = 'white';
  ctx.font = "16px 'AllenInstitutePlusText', sans-serif";
  ctx.textBaseline = 'top';
  ctx.fillText(title, x, y);
};

const drawLegendItems = (
  ctx: CanvasRenderingContext2D,
  items: string[],
  colors: number[][],
  startX: number,
  startY: number,
  rounded: boolean = false,
) => {
  const boxSize = 11;
  const itemSpacing = 17;

  items.forEach((item, idx) => {
    const color = colors[idx] || [128, 128, 128];
    const y = startY + idx * itemSpacing;

    // Color box
    ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]})`;
    if (rounded) {
      ctx.beginPath();
      ctx.roundRect(startX, y, boxSize, boxSize, 50);
      ctx.fill();
    } else {
      ctx.fillRect(startX, y, boxSize, boxSize);
    }

    // Label text
    ctx.fillStyle = 'white';
    ctx.font = "11px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'top';
    ctx.fillText(item, startX + boxSize + 8, y);
  });
};

const drawTranscriptItems = (
  ctx: CanvasRenderingContext2D,
  transcriptsViewType: string,
  _transcriptHeatmapCountRange: [number, number],
  transcriptSelection: TranscriptsDropdownSelectionType,
  transcriptColors: Record<string, number[]>,
  startX: number,
  startY: number,
  pairedTranscripts: string[], // <-- ADDED THIS
  expressionGene?: string | null,
  expressionRange?: [number, number] | null,
) => {
  if (transcriptsViewType === 'counts') {
    // --- EXPRESSION (counts) LEGEND ---
    // Vertical viridis bar for the focused gene, matching the on-screen cell
    // expression coloring. Top = high, bottom = low; labels show the value range.
    const colorRange = [...VIRIDIS_STOPS].reverse();

    const barWidth = 30;
    const barHeight = 175;

    const geneName =
      expressionGene || (transcriptSelection.length > 0 ? transcriptSelection[0].label : '');

    ctx.fillStyle = 'white';
    ctx.font = "14px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(geneName, startX, startY);

    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.fillText('Normalized counts', startX, startY + 25);

    const gradient = ctx.createLinearGradient(startX, startY + 45, startX, startY + 45 + barHeight);
    colorRange.forEach((color, idx) => {
      const position = idx / (colorRange.length - 1);
      gradient.addColorStop(position, `rgba(${color[0]}, ${color[1]}, ${color[2]}, 1)`);
    });
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.roundRect(startX, startY + 45, barWidth, barHeight, 4);
    ctx.fill();

    // Range labels (max on top, min on bottom; fall back to High/Low).
    ctx.fillStyle = 'white';
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'middle';
    const hasRange =
      !!expressionRange &&
      Number.isFinite(expressionRange[0]) &&
      Number.isFinite(expressionRange[1]);
    const topLabel = hasRange ? formatContinuousValue(expressionRange![1]) : 'High';
    const bottomLabel = hasRange ? formatContinuousValue(expressionRange![0]) : 'Low';
    ctx.fillText(topLabel, startX + barWidth + 8, startY + 45);
    ctx.fillText(bottomLabel, startX + barWidth + 8, startY + 45 + barHeight);
  } else if (transcriptsViewType === 'scores') {
    // --- GENE SCORE LEGEND ---
    // Lists the genes contributing to the per-cell weighted-average score, then a
    // vertical viridis bar (top = high, bottom = low) labeled with the score range.
    // The "Gene scores" section title is drawn by the caller.
    const colorRange = [...VIRIDIS_STOPS].reverse();
    const barWidth = 30;
    const barHeight = 175;

    ctx.fillStyle = 'white';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    // Contributing gene names
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    let lineY = startY;
    transcriptSelection.forEach((sel) => {
      ctx.fillText(sel.label, startX, lineY);
      lineY += 15;
    });

    // Vertical viridis bar below the gene list
    const barTop = lineY + 10;
    const gradient = ctx.createLinearGradient(startX, barTop, startX, barTop + barHeight);
    colorRange.forEach((color, idx) => {
      const position = idx / (colorRange.length - 1);
      gradient.addColorStop(position, `rgba(${color[0]}, ${color[1]}, ${color[2]}, 1)`);
    });
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.roundRect(startX, barTop, barWidth, barHeight, 4);
    ctx.fill();

    // Range labels (max on top, min on bottom; fall back to High/Low).
    ctx.fillStyle = 'white';
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'middle';
    const hasRange =
      !!expressionRange &&
      Number.isFinite(expressionRange[0]) &&
      Number.isFinite(expressionRange[1]);
    const topLabel = hasRange ? formatContinuousValue(expressionRange![1]) : 'High';
    const bottomLabel = hasRange ? formatContinuousValue(expressionRange![0]) : 'Low';
    ctx.fillText(topLabel, startX + barWidth + 8, barTop);
    ctx.fillText(bottomLabel, startX + barWidth + 8, barTop + barHeight);
  } else if (transcriptsViewType === 'paired') {
    // --- 2D PAIRED HEATMAP LEGEND ---
    const sortedNames = [...pairedTranscripts].sort();
    const name1 = sortedNames[0] || 'Transcript 1';
    const name2 = sortedNames[1] || 'Transcript 2';

    const boxSize = 120;
    const gridX = startX + 25; // Leave room for Y-axis text
    const gridY = startY + 45; // Leave room for title & X-axis text

    // Title
    ctx.fillStyle = 'white';
    ctx.font = "14px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText('Paired Transcript Density', startX, startY);

    // --- HORIZONTAL TEXT (X-AXIS) ---
    ctx.font = "10px 'AllenInstitutePlusText', sans-serif";
    ctx.fillText('Low', gridX, gridY - 15);
    ctx.textAlign = 'center';
    ctx.fillText(name1, gridX + boxSize / 2, gridY - 15);
    ctx.textAlign = 'right';
    ctx.fillText('High', gridX + boxSize, gridY - 15);

    // --- VERTICAL TEXT (Y-AXIS) ---
    ctx.save();
    ctx.translate(startX + 10, gridY + boxSize);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'left';
    ctx.fillText('Low', 0, 0);
    ctx.textAlign = 'center';
    ctx.fillText(name2, boxSize / 2, 0);
    ctx.textAlign = 'right';
    ctx.fillText('High', boxSize, 0);
    ctx.restore();

    // Reset text alignment for future draws
    ctx.textAlign = 'left';

    // --- DRAW THE GRID BACKGROUND ---
    ctx.fillStyle = 'black';
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // --- DRAW THE BLENDED RADIAL GRADIENTS ---
    // Change blend mode to 'screen' to combine colors geometrically
    ctx.globalCompositeOperation = 'screen';
    const diag = Math.sqrt(boxSize * boxSize + boxSize * boxSize);
    const radius = diag * 0.7; // Farthest corner * 70%

    // 1. Yellow (Bottom Right - 100% 100%)
    const gradYellow = ctx.createRadialGradient(
      gridX + boxSize,
      gridY + boxSize,
      0,
      gridX + boxSize,
      gridY + boxSize,
      radius,
    );
    gradYellow.addColorStop(0, 'rgba(255, 255, 0, 1)');
    gradYellow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradYellow;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // 2. Green (Bottom Left - 0% 100%)
    const gradGreen = ctx.createRadialGradient(
      gridX,
      gridY + boxSize,
      0,
      gridX,
      gridY + boxSize,
      radius,
    );
    gradGreen.addColorStop(0, 'rgba(0, 255, 0, 1)');
    gradGreen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradGreen;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // 3. Purple (Top Right - 100% 0%)
    const gradPurple = ctx.createRadialGradient(
      gridX + boxSize,
      gridY,
      0,
      gridX + boxSize,
      gridY,
      radius,
    );
    gradPurple.addColorStop(0, 'rgba(106, 0, 255, 1)');
    gradPurple.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradPurple;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // Restore standard draw mode!
    ctx.globalCompositeOperation = 'source-over';
  } else if (transcriptsViewType === 'heatmap') {
    // --- 1D HEATMAP LEGEND ---
    // Reversed viridis (top = high values) for the vertical bar.
    const colorRange = [...VIRIDIS_STOPS].reverse();

    const barWidth = 30;
    const barHeight = 175;

    // Draw transcript name
    ctx.fillStyle = 'white';
    ctx.font = "14px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'top';
    const transcriptName = transcriptSelection.length > 0 ? transcriptSelection[0].label : '';
    ctx.fillText(transcriptName, startX, startY);

    // Draw "Counts per tile" label
    ctx.fillStyle = 'white';
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.fillText('Transcript density', startX, startY + 25);

    // Draw vertical gradient bar
    const gradient = ctx.createLinearGradient(startX, startY + 45, startX, startY + 45 + barHeight);
    colorRange.forEach((color, idx) => {
      const position = idx / (colorRange.length - 1);
      gradient.addColorStop(position, `rgba(${color[0]}, ${color[1]}, ${color[2]}, 1)`);
    });

    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.roundRect(startX, startY + 45, barWidth, barHeight, 4);
    ctx.fill();

    // Draw range labels (max on top, min on bottom)
    ctx.fillStyle = 'white';
    ctx.font = "12px 'AllenInstitutePlusText', sans-serif";
    ctx.textBaseline = 'middle';
    ctx.fillText('High', startX + barWidth + 8, startY + 45);
    ctx.fillText('Low', startX + barWidth + 8, startY + 45 + barHeight);
  } else {
    // --- POINTS LEGEND ---
    const boxSize = 11;
    const itemSpacing = 17;

    transcriptSelection.forEach((selected, idx) => {
      const color = transcriptColors[selected.label] || [128, 128, 128];
      const y = startY + idx * itemSpacing;

      // Rounded color box
      ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]})`;
      ctx.beginPath();
      ctx.roundRect(startX, y, boxSize, boxSize, 50);
      ctx.fill();

      // Label text
      ctx.fillStyle = 'white';
      ctx.font = "11px 'AllenInstitutePlusText', sans-serif";
      ctx.textBaseline = 'top';
      ctx.fillText(selected.label, startX + boxSize + 8, y);
    });
  }
};

// draw the Allen Institute logo (same asset as the app header) at the top
const drawLogos = async (
  ctx: CanvasRenderingContext2D,
  _canvas: HTMLCanvasElement,
): Promise<void> => {
  const logo = await loadImage('ai-new-logo.png');

  const logoHeight = 40;
  const padding = 20;

  // Calculate positions (top-left corner)
  const x = padding;
  const y = padding;

  // Draw logo, preserving aspect ratio
  const logoWidth = (logo.width / logo.height) * logoHeight;
  ctx.drawImage(logo, x, y, logoWidth, logoHeight);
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
