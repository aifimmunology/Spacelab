import React from 'react';
import { Box, Checkbox, FormControlLabel, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { registerHeatmapExporter } from '../utils/heatmapExport';
import { VIRIDIS_STOPS, viridisColor } from '../utils/functions';

export interface HeatmapBreakdown {
  rows: { cat: string; count: number }[][];
  totals: number[];
}

interface SecondaryHeatmapProps {
  primaryLabel: string;
  secondaryLabel: string;
  // Primary category names, by code (the index into breakdown.rows).
  primaryCats: string[];
  breakdown: HeatmapBreakdown;
  // Primary codes in the order the sidebar legend lists them.
  primaryOrder: number[];
  // Cells per primary code (all of them, not just those with a secondary label) and each
  // group's legend color, for the abundance bars.
  primaryCounts: number[];
  primaryColors: [number, number, number][];
}

const CELL = 22;
const GAP = 1;
const LABEL_ANGLE = 45;
const CHAR_PX = 6.2;
const LABEL_MAX_CHARS = 28;
// Longest top label that still fits flat over one column.
const FLAT_LABEL_CHARS = 3;
const LEGEND_BAR_W = 16;
const LEGEND_BAR_H = 110;
const LEGEND_TITLE_W = 130;
const LEGEND_FONT = 11;
const LEGEND_LINE_H = 14;
const LEGEND_GAP = 12;
// Bar, its tick labels and the margin to the pane edge.
const LEGEND_W = LEGEND_GAP + LEGEND_TITLE_W + 8;
const BAR_CHART_H = 90;
const BAR_CHART_GAP = 10;
const EXPORT_PAD = 12;
// Browsers cap a canvas side near 16k px; a wide heatmap is drawn at a lower pixel ratio.
const MAX_CANVAS_SIDE = 16000;
// Round axis tops so the single tick label is readable.
const AXIS_TOPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1];

const truncate = (s: string) =>
  s.length > LABEL_MAX_CHARS ? `${s.slice(0, LABEL_MAX_CHARS - 1)}…` : s;

// Word-wraps to `max` characters a line; a single longer word (cell_type_L3) is cut.
const wrapText = (text: string, max: number): string[] => {
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(' ')) {
    while (word.length > max) {
      if (line) lines.push(line);
      lines.push(word.slice(0, max));
      line = '';
      word = word.slice(max);
    }
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
};
const fraction = (v: number) => Number(v.toFixed(2)).toString();
const widest = (labels: string[]) => Math.max(...labels.map((l) => l.length)) * CHAR_PX;

interface Model {
  columns: number[];
  rowCats: string[];
  values: Float32Array;
  max: number;
  abundance: number[];
  abundanceTop: number;
}

interface Layout {
  width: number;
  height: number;
  topMargin: number;
  leftMargin: number;
  gridW: number;
  gridH: number;
  angled: boolean;
  colLabels: string[];
  legendX: number;
  legendTop: number;
  legendTitleLines: string[];
  chartTop: number;
}

function computeLayout(
  model: Model,
  primaryCats: string[],
  primaryLabel: string,
  secondaryLabel: string,
): Layout {
  const { columns, rowCats } = model;
  const colLabels = columns.map((p) => truncate(primaryCats[p]));
  const angled = colLabels.some((l) => l.length > FLAT_LABEL_CHARS);
  const rad = (LABEL_ANGLE * Math.PI) / 180;
  const topMargin = angled ? Math.ceil(widest(colLabels) * Math.sin(rad)) + 24 : 36;
  const leftMargin = Math.ceil(widest(rowCats.map(truncate)) * 0.92) + 24;
  const gridW = columns.length * CELL;
  const gridH = rowCats.length * CELL;
  // An angled label runs up and to the right past its column.
  const overhang = angled ? Math.ceil(widest(colLabels) * Math.cos(rad)) - CELL : 0;
  const width = leftMargin + gridW + Math.max(overhang, LEGEND_W);
  const legendTitleLines = wrapText(
    `Fraction of ${secondaryLabel} in ${primaryLabel}`,
    Math.floor(LEGEND_TITLE_W / (LEGEND_FONT * 0.55)),
  );
  const legendTitleH = legendTitleLines.length * LEGEND_LINE_H + 4;
  const chartTop = topMargin + gridH + BAR_CHART_GAP;
  const height = Math.max(
    chartTop + BAR_CHART_H + 26,
    topMargin + LEGEND_BAR_H + 8 + legendTitleH + 8,
  );
  return {
    width,
    height,
    topMargin,
    leftMargin,
    gridW,
    gridH,
    angled,
    colLabels,
    // Right of the grid, its bar starting level with the grid's top edge.
    legendX: leftMargin + gridW + LEGEND_GAP,
    legendTop: topMargin,
    legendTitleLines,
    chartTop,
  };
}

interface DrawStyle {
  ink: string;
  background: string | null;
  fontFamily: string;
  scaleMax: number;
}

interface DrawInputs {
  model: Model;
  layout: Layout;
  primaryCats: string[];
  primaryColors: [number, number, number][];
  primaryLabel: string;
  secondaryLabel: string;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, 2);
  else ctx.rect(x, y, w, h);
  ctx.fill();
}

// The whole plot in CSS-pixel coordinates. The same routine paints the pane and the
// exported PNG, so the two can't drift apart.
function drawHeatmap(
  ctx: CanvasRenderingContext2D,
  inputs: DrawInputs,
  { ink, background, fontFamily, scaleMax }: DrawStyle,
) {
  const { model, layout, primaryColors, primaryLabel, secondaryLabel } = inputs;
  const { columns, rowCats, values, abundance, abundanceTop } = model;
  const { leftMargin, topMargin, gridW, gridH, chartTop, legendX, legendTop } = layout;

  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, layout.width, layout.height);
  }
  ctx.fillStyle = ink;
  ctx.textBaseline = 'alphabetic';

  // Axis titles, centered on the grid.
  ctx.font = `600 11px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.fillText(primaryLabel, leftMargin + gridW / 2, 12);
  ctx.save();
  ctx.translate(12, topMargin + gridH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(secondaryLabel, 0, 0);
  ctx.restore();

  ctx.font = `10px ${fontFamily}`;
  columns.forEach((_, c) => {
    const x = leftMargin + c * CELL + CELL / 2;
    ctx.save();
    ctx.translate(x, topMargin - 6);
    if (layout.angled) {
      ctx.rotate((-LABEL_ANGLE * Math.PI) / 180);
      ctx.textAlign = 'left';
    } else {
      ctx.textAlign = 'center';
    }
    ctx.fillText(layout.colLabels[c], 0, 0);
    ctx.restore();
  });

  ctx.textAlign = 'right';
  rowCats.forEach((cat, r) => {
    ctx.fillText(truncate(cat), leftMargin - 6, topMargin + r * CELL + CELL / 2 + 3);
  });

  for (let r = 0; r < rowCats.length; r++) {
    for (let c = 0; c < columns.length; c++) {
      const v = values[r * columns.length + c];
      const [cr, cg, cb] = viridisColor(scaleMax > 0 ? v / scaleMax : 0);
      ctx.fillStyle = `rgb(${cr}, ${cg}, ${cb})`;
      roundedRect(ctx, leftMargin + c * CELL, topMargin + r * CELL, CELL - GAP, CELL - GAP);
    }
  }

  // Abundance bars hang down from the grid: 0 at its bottom edge, the axis top at the
  // chart's lower edge.
  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.moveTo(leftMargin, chartTop);
  ctx.lineTo(leftMargin + gridW, chartTop);
  ctx.stroke();
  ctx.globalAlpha = 1;
  columns.forEach((p, c) => {
    const [br, bg, bb] = primaryColors[p] ?? [128, 128, 128];
    ctx.fillStyle = `rgb(${br}, ${bg}, ${bb})`;
    roundedRect(
      ctx,
      leftMargin + c * CELL,
      chartTop,
      CELL - GAP,
      (abundance[c] / abundanceTop) * BAR_CHART_H,
    );
  });
  ctx.fillStyle = ink;
  ctx.textAlign = 'right';
  ctx.fillText('0', leftMargin - 6, chartTop + 3);
  ctx.fillText(fraction(abundanceTop), leftMargin - 6, chartTop + BAR_CHART_H + 3);
  ctx.font = `600 11px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.fillText('Fraction of total', leftMargin + gridW / 2, chartTop + BAR_CHART_H + 18);

  // Legend: a vertical viridis bar, brightest at the top.
  const gradient = ctx.createLinearGradient(0, legendTop + LEGEND_BAR_H, 0, legendTop);
  VIRIDIS_STOPS.forEach(([r, g, b], i) => {
    gradient.addColorStop(i / (VIRIDIS_STOPS.length - 1), `rgb(${r}, ${g}, ${b})`);
  });
  ctx.fillStyle = gradient;
  roundedRect(ctx, legendX, legendTop, LEGEND_BAR_W, LEGEND_BAR_H);
  ctx.fillStyle = ink;
  ctx.font = `${LEGEND_FONT}px ${fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillText(fraction(scaleMax), legendX + LEGEND_BAR_W + 4, legendTop + 10);
  ctx.fillText('0', legendX + LEGEND_BAR_W + 4, legendTop + LEGEND_BAR_H);
  layout.legendTitleLines.forEach((line, i) => {
    ctx.fillText(line, legendX, legendTop + LEGEND_BAR_H + 8 + LEGEND_FONT + i * LEGEND_LINE_H);
  });
}

// Primary groups across, secondary categories down; each box is the share of the primary
// group's secondary-labelled cells that carry that secondary label.
function SecondaryHeatmap({
  primaryLabel,
  secondaryLabel,
  primaryCats,
  breakdown,
  primaryOrder,
  primaryCounts,
  primaryColors,
}: SecondaryHeatmapProps) {
  const theme = useTheme();
  const [scaleToMax, setScaleToMax] = React.useState(true);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  const model = React.useMemo<Model>(() => {
    const columns: number[] = [];
    const secondaryUsed = new Set<string>();
    // Rows follow the legend too: each group's secondary categories are already largest
    // first, so a category's place is where it first shows up walking the legend.
    for (const p of primaryOrder) {
      if (breakdown.totals[p] > 0) {
        columns.push(p);
        for (const r of breakdown.rows[p]) secondaryUsed.add(r.cat);
      }
    }
    const rowCats = [...secondaryUsed];
    const rowIndex = new Map(rowCats.map((c, i) => [c, i]));
    const values = new Float32Array(columns.length * rowCats.length);
    let max = 0;
    columns.forEach((p, c) => {
      const total = breakdown.totals[p];
      for (const { cat, count } of breakdown.rows[p]) {
        const v = count / total;
        values[(rowIndex.get(cat) as number) * columns.length + c] = v;
        if (v > max) max = v;
      }
    });
    // Same denominator as the cells legend's proportion bars: every cell in the tissue.
    const totalCells = primaryCounts.reduce((sum, n) => sum + n, 0);
    const abundance = columns.map((p) => (totalCells > 0 ? primaryCounts[p] / totalCells : 0));
    const abundanceMax = Math.max(...abundance, 0);
    const abundanceTop = AXIS_TOPS.find((t) => t >= abundanceMax) ?? 1;
    return { columns, rowCats, values, max, abundance, abundanceTop };
  }, [breakdown, primaryOrder, primaryCounts]);

  const empty = model.columns.length === 0 || model.rowCats.length === 0;
  const layout = React.useMemo(
    () => (empty ? null : computeLayout(model, primaryCats, primaryLabel, secondaryLabel)),
    [empty, model, primaryCats, primaryLabel, secondaryLabel],
  );
  const inputs = React.useMemo<DrawInputs | null>(
    () =>
      layout && {
        model,
        layout,
        primaryCats,
        primaryColors,
        primaryLabel,
        secondaryLabel,
      },
    [layout, model, primaryCats, primaryColors, primaryLabel, secondaryLabel],
  );

  const scaleMax = scaleToMax ? model.max : 1;
  const ink = theme.palette.text.primary;
  const fontFamily = theme.typography.fontFamily ?? 'sans-serif';

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !inputs) return;
    const { width, height } = inputs.layout;
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      MAX_CANVAS_SIDE / width,
      MAX_CANVAS_SIDE / height,
    );
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawHeatmap(ctx, inputs, { ink, background: null, fontFamily, scaleMax });
  }, [inputs, ink, fontFamily, scaleMax]);

  // The header's download button asks for a white-background copy at 2x.
  React.useEffect(() => {
    if (!inputs) return;
    return registerHeatmapExporter(() => {
      const { width, height } = inputs.layout;
      const scale = Math.min(
        2,
        MAX_CANVAS_SIDE / (width + EXPORT_PAD * 2),
        MAX_CANVAS_SIDE / (height + EXPORT_PAD * 2),
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil((width + EXPORT_PAD * 2) * scale);
      canvas.height = Math.ceil((height + EXPORT_PAD * 2) * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.scale(scale, scale);
      ctx.translate(EXPORT_PAD, EXPORT_PAD);
      // Background first, covering the pad around the plot.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-EXPORT_PAD, -EXPORT_PAD, width + EXPORT_PAD * 2, height + EXPORT_PAD * 2);
      drawHeatmap(ctx, inputs, {
        ink: '#111111',
        background: null,
        fontFamily,
        scaleMax,
      });
      return {
        canvas,
        filename: `heatmap-${secondaryLabel}-in-${primaryLabel}`.replaceAll(' ', '-'),
      };
    });
  }, [inputs, fontFamily, scaleMax, primaryLabel, secondaryLabel]);

  if (!inputs || !layout) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
        No cells carry both annotations, so there is nothing to plot.
      </Typography>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <FormControlLabel
        control={
          <Checkbox size="small" checked={scaleToMax} onChange={(_, v) => setScaleToMax(v)} />
        }
        label={<Typography variant="body2">Scale color to max value</Typography>}
        sx={{ ml: 0 }}
      />
      <Box sx={{ position: 'relative', width: layout.width, height: layout.height }}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Heatmap of ${secondaryLabel} share within each ${primaryLabel} group`}
          style={{ width: layout.width, height: layout.height, display: 'block' }}
        />
      </Box>
    </Box>
  );
}

export default React.memo(SecondaryHeatmap);
