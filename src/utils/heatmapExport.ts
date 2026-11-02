import { saveAs } from 'file-saver';

interface HeatmapImage {
  canvas: HTMLCanvasElement;
  filename: string;
}

// The open heatmap registers how to render itself for export; the pane's download
// button lives elsewhere and only needs to call this.
let exporter: (() => HeatmapImage | null) | null = null;

export function registerHeatmapExporter(fn: () => HeatmapImage | null): () => void {
  exporter = fn;
  return () => {
    if (exporter === fn) exporter = null;
  };
}

// Saves the heatmap (plot and legend) as a PNG on a white background with dark ink,
// since the pane's own colors follow the app theme.
export async function downloadHeatmapImage(): Promise<void> {
  const image = exporter?.();
  if (!image) return;
  const blob = await new Promise<Blob | null>((resolve) => image.canvas.toBlob(resolve));
  if (blob) saveAs(blob, `${image.filename}.png`);
}
