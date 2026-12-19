import {
  ACTIVE_BOX_COUNT,
  BUFFER_SLOT_COUNT,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
} from './types';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export const LAYOUT = {
  header: {
    x: 0,
    y: 0,
    width: LOGICAL_WIDTH,
    height: 52,
  } satisfies Rect,

  /** 4 side-by-side color-coded target boxes */
  boxesArea: {
    y: 62,
    boxWidth: 84,
    boxHeight: 84,
    gap: 10,
    startX: 17, // 4 * 84 + 3 * 10 = 366 -> (400 - 366) / 2 = 17
  },

  /** Slim upcoming queue preview indicator right under the 4 boxes */
  queueStrip: {
    y: 152,
    height: 18,
  },

  /** 5 neutral buffer holes below the target boxes */
  bufferTray: {
    x: 24,
    y: 176,
    width: 352,
    height: 54,
    holeRadius: 15.5,
    spacing: 64,
    firstHoleX: 72, // 72, 136, 200, 264, 328
    holeY: 203,
  },

  /** Recessed pegboard playfield holding the layered planks */
  board: {
    x: 12,
    y: 244,
    width: 376,
    height: 538,
    cornerRadius: 18,
  },

  /** Threshold below which detached planks are removed from the physics world */
  cullY: LOGICAL_HEIGHT + 140,
  cullMarginX: 220,
} as const;

export function getTargetBoxRect(slotIndex: number): Rect {
  const { startX, y, boxWidth, boxHeight, gap } = LAYOUT.boxesArea;
  return {
    x: startX + slotIndex * (boxWidth + gap),
    y,
    width: boxWidth,
    height: boxHeight,
  };
}

/**
 * 3 spacious screw sockets arranged inside each 84x84 target box:
 * 2 sockets across top, 1 centered below (or clean triangle layout)
 * so every screw renders cleanly at near full size.
 */
export function getTargetBoxHolePos(slotIndex: number, holeIndex: number): Point {
  const rect = getTargetBoxRect(slotIndex);
  if (holeIndex === 0) {
    return { x: rect.x + 25, y: rect.y + 34 };
  }
  if (holeIndex === 1) {
    return { x: rect.x + 59, y: rect.y + 34 };
  }
  return { x: rect.x + 42, y: rect.y + 62 };
}

export function getBufferHolePos(bufferIndex: number): Point {
  const clamped = Math.max(0, Math.min(BUFFER_SLOT_COUNT - 1, bufferIndex));
  return {
    x: LAYOUT.bufferTray.firstHoleX + clamped * LAYOUT.bufferTray.spacing,
    y: LAYOUT.bufferTray.holeY,
  };
}

export function isValidBoxSlot(slotIndex: number): boolean {
  return slotIndex >= 0 && slotIndex < ACTIVE_BOX_COUNT;
}
