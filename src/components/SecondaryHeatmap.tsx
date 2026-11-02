import React from 'react';
import { Box, Checkbox, FormControlLabel, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { HEATMAP_SVG_ID } from '../utils/heatmapExport';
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
const BAR_CHART_H = 90;
const BAR_CHART_GAP = 10;
// Round axis tops so the single tick label is readable.
const AXIS_TOPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1];
const fraction = (v: number) => Number(v.toFixed(2)).toString();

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

  const model = React.useMemo(() => {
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

  const { columns, rowCats, values, max, abundance, abundanceTop } = model;
  if (columns.length === 0 || rowCats.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
        No cells carry both annotations, so there is nothing to plot.
      </Typography>
    );
  }

  const scaleMax = scaleToMax ? max : 1;
  const text = theme.palette.text.primary;
  const colLabels = columns.map((p) => truncate(primaryCats[p]));
  const angled = colLabels.some((l) => l.length > FLAT_LABEL_CHARS);
  const widest = (labels: string[]) => Math.max(...labels.map((l) => l.length)) * CHAR_PX;

  const rad = (LABEL_ANGLE * Math.PI) / 180;
  const labelsH = angled ? Math.ceil(widest(colLabels) * Math.sin(rad)) + 24 : 36;
  const topMargin = labelsH;
  const leftMargin = Math.ceil(widest(rowCats.map(truncate)) * 0.92) + 24;
  const gridW = columns.length * CELL;
  const gridH = rowCats.length * CELL;
  // An angled label runs up and to the right past its column.
  const overhang = angled ? Math.ceil(widest(colLabels) * Math.cos(rad)) - CELL : 0;
  const width = leftMargin + gridW + Math.max(overhang, LEGEND_W);
  const legendTitle = `Fraction of ${secondaryLabel} in ${primaryLabel}`;
  const legendTitleLines = wrapText(legendTitle, Math.floor(LEGEND_TITLE_W / (LEGEND_FONT * 0.55)));
  const legendTitleH = legendTitleLines.length * LEGEND_LINE_H + 4;
  const chartTop = topMargin + gridH + BAR_CHART_GAP;
  const height = Math.max(
    chartTop + BAR_CHART_H + 8,
    topMargin + LEGEND_BAR_H + 8 + legendTitleH + 8,
  );
  const abundanceTitle = 'Fraction of total';
  // Right of the grid, its bar starting level with the grid's top edge.
  const legendX = leftMargin + gridW + LEGEND_GAP;
  const legendTop = topMargin;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <FormControlLabel
        control={
          <Checkbox size="small" checked={scaleToMax} onChange={(_, v) => setScaleToMax(v)} />
        }
        label={<Typography variant="body2">Normalize columns</Typography>}
        sx={{ ml: 0 }}
      />
      <svg
        width={width}
        height={height}
        id={HEATMAP_SVG_ID}
        data-filename={`heatmap-${secondaryLabel}-in-${primaryLabel}`.replaceAll(' ', '-')}
        role="img"
        aria-label={`Heatmap of ${secondaryLabel} share within each ${primaryLabel} group`}
      >
        <defs>
          <linearGradient id="heatmap-legend" x1="0" y1="1" x2="0" y2="0">
            {VIRIDIS_STOPS.map(([r, g, b], i) => (
              <stop
                key={`${r}-${g}-${b}`}
                offset={i / (VIRIDIS_STOPS.length - 1)}
                stopColor={`rgb(${r}, ${g}, ${b})`}
              />
            ))}
          </linearGradient>
        </defs>

        <text fontSize={LEGEND_FONT} fill={text}>
          {legendTitleLines.map((line, i) => {
            const y = legendTop + LEGEND_BAR_H + 8 + LEGEND_FONT + i * LEGEND_LINE_H;
            return (
              <tspan key={y} x={legendX} y={y}>
                {line}
              </tspan>
            );
          })}
        </text>
        <rect
          x={legendX}
          y={legendTop}
          width={LEGEND_BAR_W}
          height={LEGEND_BAR_H}
          rx={2}
          fill="url(#heatmap-legend)"
        />
        <text x={legendX + LEGEND_BAR_W + 4} y={legendTop + 10} fontSize={LEGEND_FONT} fill={text}>
          {fraction(scaleMax)}
        </text>
        <text
          x={legendX + LEGEND_BAR_W + 4}
          y={legendTop + LEGEND_BAR_H}
          fontSize={LEGEND_FONT}
          fill={text}
        >
          0
        </text>

        <text
          x={leftMargin + gridW / 2}
          y={12}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill={text}
        >
          {primaryLabel}
        </text>
        <text
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill={text}
          transform={`translate(12, ${topMargin + gridH / 2}) rotate(-90)`}
        >
          {secondaryLabel}
        </text>

        {columns.map((p, c) => {
          const x = leftMargin + c * CELL + CELL / 2;
          return (
            <text
              key={`col-${p}`}
              fontSize={10}
              fill={text}
              textAnchor={angled ? undefined : 'middle'}
              transform={
                angled
                  ? `translate(${x}, ${topMargin - 6}) rotate(-${LABEL_ANGLE})`
                  : `translate(${x}, ${topMargin - 6})`
              }
            >
              <title>{primaryCats[p]}</title>
              {colLabels[c]}
            </text>
          );
        })}

        {rowCats.map((cat, r) => (
          <text
            key={`row-${cat}`}
            x={leftMargin - 6}
            y={topMargin + r * CELL + CELL / 2 + 3}
            fontSize={10}
            fill={text}
            textAnchor="end"
          >
            <title>{cat}</title>
            {truncate(cat)}
          </text>
        ))}

        {/* Abundance of each primary group, hanging down from the grid: 0 at the grid's
            bottom edge, the axis top at the chart's lower edge. */}
        <line
          x1={leftMargin}
          x2={leftMargin + gridW}
          y1={chartTop}
          y2={chartTop}
          stroke={text}
          strokeOpacity={0.35}
        />
        {columns.map((p, c) => {
          const h = (abundance[c] / abundanceTop) * BAR_CHART_H;
          const [br, bg, bb] = primaryColors[p] ?? [128, 128, 128];
          return (
            <rect
              key={`bar-${p}`}
              x={leftMargin + c * CELL}
              y={chartTop}
              width={CELL - GAP}
              height={h}
              rx={2}
              fill={`rgb(${br}, ${bg}, ${bb})`}
            >
              <title>{`${primaryCats[p]}: ${abundance[c].toFixed(3)} of all cells`}</title>
            </rect>
          );
        })}
        <text x={leftMargin - 6} y={chartTop + 3} fontSize={10} fill={text} textAnchor="end">
          0
        </text>
        <text
          x={leftMargin - 6}
          y={chartTop + BAR_CHART_H + 3}
          fontSize={10}
          fill={text}
          textAnchor="end"
        >
          {fraction(abundanceTop)}
        </text>
        <text
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill={text}
          transform={`translate(12, ${chartTop + BAR_CHART_H / 2}) rotate(-90)`}
        >
          {abundanceTitle}
        </text>

        {rowCats.map((cat, r) =>
          columns.map((p, c) => {
            const v = values[r * columns.length + c];
            const [cr, cg, cb] = viridisColor(scaleMax > 0 ? v / scaleMax : 0);
            return (
              <rect
                key={`${cat}-${p}`}
                x={leftMargin + c * CELL}
                y={topMargin + r * CELL}
                width={CELL - GAP}
                height={CELL - GAP}
                rx={2}
                fill={`rgb(${cr}, ${cg}, ${cb})`}
              >
                <title>{`${primaryCats[p]} · ${cat}: ${v.toFixed(3)} of ${primaryCats[p]}`}</title>
              </rect>
            );
          }),
        )}
      </svg>
    </Box>
  );
}

export default React.memo(SecondaryHeatmap);
