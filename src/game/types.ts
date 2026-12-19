import type Matter from 'matter-js';

export const LOGICAL_WIDTH = 400;
export const LOGICAL_HEIGHT = 800;

export const SCREW_RADIUS = 13.5;
export const SCREW_HIT_RADIUS = 28;
export const ACTIVE_BOX_COUNT = 4;
export const BOX_CAPACITY = 3;
export const BUFFER_SLOT_COUNT = 5;

export type ScrewColor = 'red' | 'blue' | 'green' | 'yellow' | 'orange' | 'purple';

export type DriveStyle = 'phillips' | 'slot' | 'hex' | 'tri' | 'square' | 'star';

export interface ColorPalette {
  id: ScrewColor;
  name: string;
  main: string;
  light: string;
  dark: string;
  boxBg: string;
  boxBorder: string;
  drive: DriveStyle;
}

export const SCREW_COLORS: Record<ScrewColor, ColorPalette> = {
  red: {
    id: 'red',
    name: 'Crimson',
    main: '#e84855',
    light: '#ff7d87',
    dark: '#a5222d',
    boxBg: '#462127',
    boxBorder: '#e84855',
    drive: 'phillips',
  },
  blue: {
    id: 'blue',
    name: 'Cobalt',
    main: '#2e86de',
    light: '#6cb2f7',
    dark: '#195492',
    boxBg: '#1c3048',
    boxBorder: '#2e86de',
    drive: 'slot',
  },
  green: {
    id: 'green',
    name: 'Emerald',
    main: '#26b872',
    light: '#64df9f',
    dark: '#167546',
    boxBg: '#1a3a2d',
    boxBorder: '#26b872',
    drive: 'hex',
  },
  yellow: {
    id: 'yellow',
    name: 'Amber',
    main: '#f2c138',
    light: '#ffe07d',
    dark: '#a87d10',
    boxBg: '#43381b',
    boxBorder: '#f2c138',
    drive: 'tri',
  },
  orange: {
    id: 'orange',
    name: 'Tangerine',
    main: '#f07834',
    light: '#ffa66e',
    dark: '#a84712',
    boxBg: '#442b1c',
    boxBorder: '#f07834',
    drive: 'square',
  },
  purple: {
    id: 'purple',
    name: 'Orchid',
    main: '#a364e8',
    light: '#c99cff',
    dark: '#6731a6',
    boxBg: '#322245',
    boxBorder: '#a364e8',
    drive: 'star',
  },
};

export interface LayerVisualStyle {
  fill: string;
  stroke: string;
  highlight: string;
  shadowBlur: number;
  shadowOffsetY: number;
  alpha: number;
  badgeColor: string;
}

/**
 * Distinct, clean geometric material finishes per z-layer (0 = bottom, 3 = top).
 * Slightly translucent so overlapping layers and occluded screws read intuitively.
 */
export const LAYER_STYLES: Record<number, LayerVisualStyle> = {
  0: {
    fill: '#607388',
    stroke: '#3c4b5c',
    highlight: 'rgba(220, 235, 250, 0.24)',
    shadowBlur: 5,
    shadowOffsetY: 3,
    alpha: 0.94,
    badgeColor: '#9fb4cb',
  },
  1: {
    fill: '#c48d56',
    stroke: '#7e542b',
    highlight: 'rgba(255, 234, 204, 0.30)',
    shadowBlur: 9,
    shadowOffsetY: 5,
    alpha: 0.9,
    badgeColor: '#f3c796',
  },
  2: {
    fill: '#4da39c',
    stroke: '#296560',
    highlight: 'rgba(209, 252, 248, 0.30)',
    shadowBlur: 13,
    shadowOffsetY: 7,
    alpha: 0.87,
    badgeColor: '#98e6df',
  },
  3: {
    fill: '#d66863',
    stroke: '#8a3531',
    highlight: 'rgba(255, 219, 217, 0.34)',
    shadowBlur: 17,
    shadowOffsetY: 9,
    alpha: 0.85,
    badgeColor: '#ffb5b1',
  },
};

export type PlankShapeSpec =
  | {
      kind: 'rect';
      width: number;
      height: number;
      chamfer?: number;
    }
  | {
      kind: 'polygon';
      /** Vertices in local unrotated coordinates centered around (0, 0) */
      vertices: Array<{ x: number; y: number }>;
    }
  | {
      kind: 'circle';
      radius: number;
    };

export interface ScrewLocalSpec {
  id: string;
  color: ScrewColor;
  /** Offset in plank's local unrotated space from (plank.x, plank.y) */
  localX: number;
  localY: number;
}

export interface PlankSpec {
  id: string;
  layer: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  /** Initial angle in degrees */
  angleDeg: number;
  shape: PlankShapeSpec;
  screws: ScrewLocalSpec[];
}

export interface LevelDefinition {
  id: string;
  name: string;
  subtitle: string;
  /** Ordered list of target box colors. First 4 are active; remaining sit in queue. */
  boxQueue: ScrewColor[];
  planks: PlankSpec[];
}

export interface HoleAnchor {
  screwId: string;
  /** Offset from body.position at creation time (world-aligned at initialAngle) */
  initialOffsetX: number;
  initialOffsetY: number;
  initialAngle: number;
}

export interface PlankState {
  id: string;
  layer: 0 | 1 | 2 | 3;
  shape: PlankShapeSpec;
  body: Matter.Body;
  /** Initial pose at spawn (for exact sprite alignment and delta-angle rotation) */
  initialAngle: number;
  initialPosX: number;
  initialPosY: number;
  /** Exact unrotated vertices relative to body centroid for polygon sprite baking */
  localVertices?: Array<{ x: number; y: number }>;
  /** Local unrotated dimensions or polygon points for crisp rendering */
  holes: HoleAnchor[];
  activeScrewIds: string[];
  detached: boolean;
  removed: boolean;
  highlightTimer: number;
}

export interface ScrewState {
  id: string;
  color: ScrewColor;
  plankId: string;
  layer: 0 | 1 | 2 | 3;
  /** World anchor on background pegboard */
  x: number;
  y: number;
  constraint: Matter.Constraint;
  removed: boolean;
  /** Cached occlusion result updated only when higher-layer planks move or detach */
  occluded: boolean;
  shakeTimer: number;
  blockedPulseTimer: number;
}

export interface TargetBoxState {
  id: string;
  slotIndex: number;
  color: ScrewColor;
  /** Filled slots (visible screws landed inside the box) */
  slots: [ScrewColor | null, ScrewColor | null, ScrewColor | null];
  /** Count of slots either filled or reserved by an in-flight screw */
  reservedCount: number;
  state: 'active' | 'entering' | 'clearing';
  animProgress: number;
}

export interface BufferSlotState {
  index: number;
  color: ScrewColor | null;
  reserved: boolean;
}

export interface FlyingScrew {
  id: string;
  color: ScrewColor;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  controlX: number;
  controlY: number;
  elapsed: number;
  duration: number;
  delay: number;
  destination:
    | { kind: 'box'; boxSlotIndex: number; holeIndex: number; boxId: string }
    | { kind: 'buffer'; bufferIndex: number };
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

export type GameStatus = 'playing' | 'won' | 'lost';

export interface GameSnapshot {
  levelName: string;
  status: GameStatus;
  screwsRemaining: number;
  totalScrews: number;
  planksRemaining: number;
  totalPlanks: number;
  boxesCompleted: number;
  totalBoxes: number;
  bufferUsed: number;
  bufferFullWarning: boolean;
  moves: number;
  lastEventMessage: string | null;
}
