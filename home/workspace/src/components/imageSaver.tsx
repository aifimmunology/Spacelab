import { RefObject } from 'react';
import { saveAs } from "file-saver";
import type { Deck } from "@deck.gl/core";

import type { TranscriptsDropdownSelectionType, CellAnnotationsColorMapType } from '../config/types';

export const handleImageDownload = async (
  deckRef: RefObject<any>, // Simplify to any to bypass strict type checking here
  datasetGenePanelInfo: Record<string, string | number>,
  cellAnnotationsSelection: string | null,
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMapType,
  transcriptsViewType: string,
  transcriptHeatmapCountRange: [number, number],
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][],
  layerVisibility: Record<string, boolean>,
  pairedTranscripts: string[] // <-- ADDED THIS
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
    typeof deckInstance.getCanvas === 'function'
      ? deckInstance.getCanvas()
      : deckInstance.canvas
  ) as HTMLCanvasElement;

  if (!canvas) {
    console.warn('No canvas found');
    return;
  }

  // Higher resolution scale factor
  const scale = 2; // or 3 for even higher resolution

  // create merged canvas with deckgl to add other elements too
  const merged = document.createElement("canvas");
  merged.width = canvas.width * scale;
  merged.height = canvas.height * scale;
  const ctx = merged.getContext("2d");
  if (!ctx) return;

  // Scale the context for higher resolution
  ctx.scale(scale, scale);

  // Fill background with black
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // need to redraw deck so it isn't transparent
  ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height);

  // add size legend
  drawSizeLegend(ctx, canvas);

  // add cells and transcript legends
  await drawLegendsPanel(ctx, canvas,
    cellAnnotationsSelection, cellAnnotationsCats, cellAnnotationsColorMap,
    transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS,
    layerVisibility, pairedTranscripts); // <-- PASSED IT HERE

  // generate filename
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  const formattedDateTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const imageFileName: string = `${datasetGenePanelInfo.Species}-${datasetGenePanelInfo.Tissue}-spatial-viewer-image-${formattedDateTime}`.replaceAll(' ', '-')

  // export
  merged.toBlob((blob) => {
    if (blob) saveAs(blob, imageFileName);
  });
};


const drawSizeLegend = (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => {
  const legend = document.getElementById("size-legend-text");
  if (!legend) return;

  const legendX = canvas.width - 320;
  const legendY = canvas.height - 50;
  const legendWidth = 300;
  const legendHeight = 10;

  // background for the entire legend
  ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
  ctx.beginPath();
  ctx.roundRect(legendX - 90, legendY - 10, legendWidth + 100, legendHeight + 20, 5);
  ctx.fill();

  // Text
  ctx.fillStyle = "white";
  ctx.font = "14px sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(legend.textContent || "", legendX - 80, legendY - 1);

  // Bar lines
  ctx.strokeStyle = "white";
  ctx.lineWidth = 1;

  // Left, right, and bottom lines
  ctx.beginPath();
  ctx.moveTo(legendX, legendY);
  ctx.lineTo(legendX, legendY + legendHeight);
  ctx.lineTo(legendX + legendWidth, legendY + legendHeight);
  ctx.lineTo(legendX + legendWidth, legendY);
  ctx.stroke();
};

const drawLegendsPanel = async (
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  cellAnnotationsSelection: string | null,
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMapType,
  transcriptsViewType: string,
  transcriptHeatmapCountRange: [number, number],
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][],
  layerVisibility: Record<string, boolean>,
  pairedTranscripts: string[] // <-- ADDED THIS
) => {
  // only draw panel if there are legends to show
  if (cellAnnotationsCats.length === 0 && transcriptSelection.length === 0) {
    // Still draw logo even if no legends
    await drawLogos(ctx, canvas);
    return;
  }

  const panelWidth = 280;

  // Background panel
  ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
  ctx.fillRect(0, 0, panelWidth, canvas.height);

  // Draw logo at the top
  await drawLogos(ctx, canvas);

  const logoHeight = 40; // Bigger logo height
  const logoBottomMargin = 30;
  let currentY = logoHeight + logoBottomMargin + 10;

  // Cell annotations section (only if there are cell annotations)
  if (cellAnnotationsSelection) {
    // filter items by layer visibility (treat undefined as visible)
    const visibleIndices = cellAnnotationsCats
      .map((_, idx) => idx)
      .filter((idx) => layerVisibility[idx] !== false);

    if (visibleIndices.length > 0) {
      drawSectionTitle(ctx, cellAnnotationsSelection, 15, currentY);
      currentY += 30; // Space below title

      const visibleItems = visibleIndices.map(i => cellAnnotationsCats[i]);
      const visibleColors = visibleIndices.map(i => cellAnnotationsColorMap[i] || [128, 128, 128]);

      drawLegendItems(ctx, visibleItems, visibleColors, 20, currentY, false);
      currentY += visibleItems.length * 30 + 40; // Space for items + gap to next section
    }
  }

  // Transcripts section (only if there are transcripts)
  if (transcriptSelection.length > 0) {
    drawSectionTitle(ctx, "Transcripts", 15, currentY);
    currentY += 30; // Space below title
    drawTranscriptItems(ctx, transcriptsViewType, transcriptHeatmapCountRange, transcriptSelection, TRANSCRIPT_COLORS, 20, currentY, pairedTranscripts);
  }
};

const drawSectionTitle = (ctx: CanvasRenderingContext2D, title: string, x: number, y: number) => {
  ctx.fillStyle = "white";
  ctx.font = "20px sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(title, x, y);
};

const drawLegendItems = (
  ctx: CanvasRenderingContext2D,
  items: string[],
  colors: number[][],
  startX: number,
  startY: number,
  rounded: boolean = false
) => {
  const boxSize = 15;
  const itemSpacing = 30; // Increased from 25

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
    ctx.fillStyle = "white";
    ctx.font = "12px sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(item, startX + boxSize + 10, y + 2);
  });
};


const drawTranscriptItems = (
  ctx: CanvasRenderingContext2D,
  transcriptsViewType: string,
  transcriptHeatmapCountRange: [number, number],
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][],
  startX: number,
  startY: number,
  pairedTranscripts: string[] // <-- ADDED THIS
) => {
  if (transcriptsViewType === 'paired') {
    // --- 2D PAIRED HEATMAP LEGEND ---
    const sortedNames = [...pairedTranscripts].sort();
    const name1 = sortedNames[0] || 'Transcript 1';
    const name2 = sortedNames[1] || 'Transcript 2';

    const boxSize = 120;
    const gridX = startX + 25; // Leave room for Y-axis text
    const gridY = startY + 45; // Leave room for title & X-axis text

    // Title
    ctx.fillStyle = "white";
    ctx.font = "14px sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillText("Paired Transcript Density", startX, startY);

    // --- HORIZONTAL TEXT (X-AXIS) ---
    ctx.font = "10px sans-serif";
    ctx.fillText("Low", gridX, gridY - 15);
    ctx.textAlign = "center";
    ctx.fillText(name1, gridX + boxSize / 2, gridY - 15);
    ctx.textAlign = "right";
    ctx.fillText("High", gridX + boxSize, gridY - 15);

    // --- VERTICAL TEXT (Y-AXIS) ---
    ctx.save();
    ctx.translate(startX + 10, gridY + boxSize);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "left";
    ctx.fillText("Low", 0, 0);
    ctx.textAlign = "center";
    ctx.fillText(name2, boxSize / 2, 0);
    ctx.textAlign = "right";
    ctx.fillText("High", boxSize, 0);
    ctx.restore();

    // Reset text alignment for future draws
    ctx.textAlign = "left";

    // --- DRAW THE GRID BACKGROUND ---
    ctx.fillStyle = "black";
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // --- DRAW THE BLENDED RADIAL GRADIENTS ---
    // Change blend mode to 'screen' to combine colors geometrically
    ctx.globalCompositeOperation = "screen";
    const diag = Math.sqrt(boxSize * boxSize + boxSize * boxSize);
    const radius = diag * 0.7; // Farthest corner * 70%

    // 1. Yellow (Bottom Right - 100% 100%)
    const gradYellow = ctx.createRadialGradient(gridX + boxSize, gridY + boxSize, 0, gridX + boxSize, gridY + boxSize, radius);
    gradYellow.addColorStop(0, "rgba(255, 255, 0, 1)");
    gradYellow.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gradYellow;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // 2. Green (Bottom Left - 0% 100%)
    const gradGreen = ctx.createRadialGradient(gridX, gridY + boxSize, 0, gridX, gridY + boxSize, radius);
    gradGreen.addColorStop(0, "rgba(0, 255, 0, 1)");
    gradGreen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gradGreen;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // 3. Purple (Top Right - 100% 0%)
    const gradPurple = ctx.createRadialGradient(gridX + boxSize, gridY, 0, gridX + boxSize, gridY, radius);
    gradPurple.addColorStop(0, "rgba(106, 0, 255, 1)");
    gradPurple.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gradPurple;
    ctx.beginPath();
    ctx.roundRect(gridX, gridY, boxSize, boxSize, 4);
    ctx.fill();

    // Restore standard draw mode!
    ctx.globalCompositeOperation = "source-over";

  } else if (transcriptsViewType === 'heatmap') {
    // --- 1D HEATMAP LEGEND ---
    const colorRange = [
      [224, 227, 30],   // Top (high values)
      [39, 176, 105],
      [38, 130, 142],
      [62, 74, 137],
      [68, 1, 84]       // Bottom (low values)
    ];

    const barWidth = 30;
    const barHeight = 175;

    // Draw transcript name
    ctx.fillStyle = "white";
    ctx.font = "14px sans-serif";
    ctx.textBaseline = "top";
    const transcriptName = transcriptSelection.length > 0 ? transcriptSelection[0].label : "";
    ctx.fillText(transcriptName, startX, startY);

    // Draw "Counts per tile" label
    ctx.fillStyle = "white";
    ctx.font = "12px sans-serif";
    ctx.fillText("Transcript density", startX, startY + 25);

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
    ctx.fillStyle = "white";
    ctx.font = "12px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText("High", startX + barWidth + 8, startY + 45);
    ctx.fillText("Low", startX + barWidth + 8, startY + 45 + barHeight);

  } else {
    // --- POINTS LEGEND ---
    const boxSize = 15;
    const itemSpacing = 30;

    transcriptSelection.forEach((selected, idx) => {
      const color = TRANSCRIPT_COLORS[idx % TRANSCRIPT_COLORS.length];
      const y = startY + idx * itemSpacing;

      // Rounded color box
      ctx.fillStyle = `rgba(${color[0]}, ${color[1]}, ${color[2]})`;
      ctx.beginPath();
      ctx.roundRect(startX, y, boxSize, boxSize, 50);
      ctx.fill();

      // Label text
      ctx.fillStyle = "white";
      ctx.font = "12px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(selected.label, startX + boxSize + 10, y + 2);
    });
  }
};


// add aifi logo - bigger and at the top
const drawLogos = async (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement): Promise<void> => {
  const logoGraphic = await loadImage('https://storage.googleapis.com/aifi-static-assets/logo_imm_graphic_desktop.png');
  const logoType = await loadImage('https://storage.googleapis.com/aifi-static-assets/logo_imm_type_desktop_trimmed.png');

  const logoHeight = 40;
  const padding = 20;
  const spacing = 10;

  // Calculate positions (top-left corner)
  const x = padding;
  const y = padding;

  // Draw graphic logo
  const graphicWidth = (logoGraphic.width / logoGraphic.height) * logoHeight;
  ctx.drawImage(logoGraphic, x, y, graphicWidth, logoHeight);

  // Draw type logo
  const typeWidth = (logoType.width / logoType.height) * logoHeight;
  ctx.drawImage(logoType, x + graphicWidth + spacing, y, typeWidth, logoHeight);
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