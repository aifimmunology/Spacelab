import { saveAs } from 'file-saver';

export const HEATMAP_SVG_ID = 'secondary-heatmap-svg';

const SCALE = 2;
const PAD = 12;

// Saves the on-screen heatmap (plot and legend) as a PNG. The live SVG is cloned onto a
// white background with dark ink, since the pane's own colors follow the app theme.
export async function downloadHeatmapImage(): Promise<void> {
  const svg = document.getElementById(HEATMAP_SVG_ID);
  if (!(svg instanceof SVGSVGElement)) return;

  const w = Number(svg.getAttribute('width'));
  const h = Number(svg.getAttribute('height'));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w + PAD * 2));
  clone.setAttribute('height', String(h + PAD * 2));
  clone.setAttribute('viewBox', `${-PAD} ${-PAD} ${w + PAD * 2} ${h + PAD * 2}`);
  clone.style.fontFamily = getComputedStyle(svg).fontFamily;

  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', String(-PAD));
  bg.setAttribute('y', String(-PAD));
  bg.setAttribute('width', String(w + PAD * 2));
  bg.setAttribute('height', String(h + PAD * 2));
  bg.setAttribute('fill', '#ffffff');
  clone.insertBefore(bg, clone.firstChild);
  for (const t of clone.querySelectorAll('text')) t.setAttribute('fill', '#111111');

  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }),
  );
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to render the heatmap image'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = (w + PAD * 2) * SCALE;
    canvas.height = (h + PAD * 2) * SCALE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (blob) saveAs(blob, `${svg.dataset.filename || 'annotation-heatmap'}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
