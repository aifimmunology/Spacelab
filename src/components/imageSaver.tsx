import { RefObject} from 'react';
import { saveAs } from "file-saver";
import type { Deck } from "@deck.gl/core";

import type { TranscriptsDropdownSelectionType, CellAnnotationsColorMap} from '../config/types';

export const handleImageDownload= (
  deckRef: RefObject<{ deck: Deck<null>; } | null>,
  datasetGenePanelInfo: any, 
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMap,
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][]
) => {
  //@ts-ignore
  const deck = deckRef.current;
  if (!deck) {
    console.warn('No deck instance found');
    return;
  }

  // @ts-ignore
  const canvas = deck.getCanvas() as HTMLCanvasElement;
  if (!canvas) {
    console.warn('No canvas found');
    return;
  }

  // create merged canvas with deckgl to add other elements too
  const merged = document.createElement("canvas");
  merged.width = canvas.width;
  merged.height = canvas.height;
  const ctx = merged.getContext("2d");
  if (!ctx) return;

  // need to redraw deck so it isn't transparent
  ctx.drawImage(canvas, 0, 0);

  // add size legend
  drawSizeLegend(ctx, canvas);

  // add cells and transcript legends
  drawLegendsPanel(ctx, canvas, cellAnnotationsCats, cellAnnotationsColorMap, transcriptSelection, TRANSCRIPT_COLORS);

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

  // Background
  ctx.fillStyle = "rgba(38, 38, 38, 0.9)";
  ctx.fillRect(legendX - 85, legendY - 5, legendWidth + 90, legendHeight + 14);

  // Text
  ctx.fillStyle = "white";
  ctx.font = "14px sans-serif";
  ctx.textBaseline = "top";
  ctx.fillText(legend.textContent || "", legendX - 80, legendY);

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

const drawLegendsPanel = (
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  cellAnnotationsCats: string[],
  cellAnnotationsColorMap: CellAnnotationsColorMap,
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][]
) => {
  const panelWidth = canvas.width * 0.15;
  
  // Background panel
  ctx.fillStyle = "rgba(38, 38, 38, 0.9)";
  ctx.fillRect(0, 0, panelWidth, canvas.height);

  // Cell annotations section
  drawSectionTitle(ctx, "Cell annotations", 20, 20);
  drawLegendItems(ctx, cellAnnotationsCats, cellAnnotationsColorMap, 20, 60, false);

  // Transcripts section
  const transcriptsY = canvas.height * 0.5;
  drawSectionTitle(ctx, "Transcripts", 20, transcriptsY);
  drawTranscriptItems(ctx, transcriptSelection, TRANSCRIPT_COLORS, 20, transcriptsY + 40);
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
  colorMap: CellAnnotationsColorMap,
  startX: number,
  startY: number,
  rounded: boolean = false
) => {
  const boxSize = 15;
  const itemSpacing = 25;

  items.forEach((item, idx) => {
    const color = colorMap[item] || [128, 128, 128, 200];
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
    ctx.font = "14px sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(item, startX + boxSize + 10, y + 2);
  });
};

const drawTranscriptItems = (
  ctx: CanvasRenderingContext2D,
  transcriptSelection: TranscriptsDropdownSelectionType,
  TRANSCRIPT_COLORS: number[][],
  startX: number,
  startY: number
) => {
  const boxSize = 15;
  const itemSpacing = 25;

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
    ctx.font = "14px sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(selected.label, startX + boxSize + 10, y + 2);
  });
};
