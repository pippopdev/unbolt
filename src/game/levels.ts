import type { LevelDefinition } from './types';

/**
 * Multi-layer Sandbox Level ("Layered Vault")
 * - 4 z-layers (Layer 0 bottom -> Layer 3 top)
 * - 11 geometric planks (rectangles, chamfered beams, pentagonal shield)
 * - 24 screws across 6 colors (multiples of 3):
 *     red: 6, blue: 6, green: 3, yellow: 3, orange: 3, purple: 3
 * - 8 target boxes total (4 active + 4 in queue)
 * - Explicitly exercises:
 *     * 3-screw -> 2-screw (fixed) -> 1-screw (pivots) -> 0-screw (detaches & falls)
 *     * Cross-layer non-collision vs same-layer collision
 *     * Dynamic occlusion (uncovering lower screws by swinging or removing upper planks)
 *     * Generous screw spacing (>= 36px across all layers) for effortless mobile taps
 *     * Buffer auto-transfer on new box arrival + Win/Lose states
 */
export const SANDBOX_LEVEL: LevelDefinition = {
  id: 'sandbox-layered-vault',
  name: 'Layered Vault',
  subtitle: '4-Layer Physics Sandbox',
  boxQueue: [
    // Initial 4 active boxes
    'red',
    'blue',
    'green',
    'yellow',
    // Queued 4 boxes that slide in as boxes complete
    'orange',
    'purple',
    'red',
    'blue',
  ],
  planks: [
    // =========================================================================
    // LAYER 0 (Bottom, collision mask 1 << 0 = 1) — 3 planks, 7 screws
    // =========================================================================
    {
      id: 'L0-core-plate',
      layer: 0,
      x: 200,
      y: 505,
      angleDeg: 0,
      shape: {
        kind: 'rect',
        width: 244,
        height: 112,
        chamfer: 16,
      },
      screws: [
        // Occluded initially by L2-left-pillar
        { id: 's01', color: 'red', localX: -84, localY: 16 },
        // Occluded initially by L2-right-pillar
        { id: 's02', color: 'blue', localX: 84, localY: 16 },
        // Occluded initially by L3-hero-shield
        { id: 's03', color: 'purple', localX: 0, localY: -36 },
      ],
    },
    {
      id: 'L0-top-beam',
      layer: 0,
      x: 200,
      y: 348,
      angleDeg: 0,
      shape: {
        kind: 'rect',
        width: 256,
        height: 58,
        chamfer: 14,
      },
      screws: [
        // Occluded initially by L1-upper-left
        { id: 's04', color: 'green', localX: -82, localY: 4 },
        // Occluded initially by L1-upper-right
        { id: 's05', color: 'yellow', localX: 82, localY: 4 },
      ],
    },
    {
      id: 'L0-bottom-beam',
      layer: 0,
      x: 200,
      y: 676,
      angleDeg: 3,
      shape: {
        kind: 'rect',
        width: 252,
        height: 56,
        chamfer: 14,
      },
      screws: [
        // Occluded initially by L1-lower-bridge
        { id: 's06', color: 'orange', localX: -98, localY: 0 },
        // Occluded initially by L1-lower-bridge
        { id: 's07', color: 'blue', localX: 98, localY: 0 },
      ],
    },

    // =========================================================================
    // LAYER 1 (collision mask 1 << 1 = 2) — 3 planks, 6 screws
    // Non-overlapping at spawn; upper beams interact naturally with lower bridge!
    // =========================================================================
    {
      id: 'L1-upper-left',
      layer: 1,
      x: 110,
      y: 364,
      angleDeg: 24,
      shape: {
        kind: 'rect',
        width: 144,
        height: 46,
        chamfer: 12,
      },
      screws: [
        // Exposed on far upper-left
        { id: 's08', color: 'red', localX: -52, localY: 0 },
        // Occluded initially by L2-top-bar
        { id: 's09', color: 'orange', localX: 48, localY: 0 },
      ],
    },
    {
      id: 'L1-upper-right',
      layer: 1,
      x: 290,
      y: 364,
      angleDeg: -24,
      shape: {
        kind: 'rect',
        width: 144,
        height: 46,
        chamfer: 12,
      },
      screws: [
        // Exposed on far upper-right
        { id: 's10', color: 'blue', localX: 52, localY: 0 },
        // Occluded initially by L2-top-bar
        { id: 's11', color: 'purple', localX: -48, localY: 0 },
      ],
    },
    {
      id: 'L1-lower-bridge',
      layer: 1,
      x: 200,
      y: 662,
      angleDeg: 0,
      shape: {
        kind: 'rect',
        width: 248,
        height: 48,
        chamfer: 12,
      },
      screws: [
        // Occluded initially by L2-left-pillar
        { id: 's12', color: 'yellow', localX: -66, localY: 0 },
        // Occluded initially by L2-right-pillar
        { id: 's13', color: 'green', localX: 66, localY: 0 },
      ],
    },

    // =========================================================================
    // LAYER 2 (collision mask 1 << 2 = 4) — 3 planks, 6 screws
    // =========================================================================
    {
      id: 'L2-left-pillar',
      layer: 2,
      x: 118,
      y: 558,
      angleDeg: -6,
      shape: {
        kind: 'rect',
        width: 52,
        height: 232,
        chamfer: 12,
      },
      screws: [
        // Exposed near upper-left of pillar
        { id: 's14', color: 'blue', localX: 0, localY: -94 },
        // Occluded initially by L3-lower-bar
        { id: 's15', color: 'red', localX: 0, localY: 42 },
      ],
    },
    {
      id: 'L2-right-pillar',
      layer: 2,
      x: 282,
      y: 558,
      angleDeg: 6,
      shape: {
        kind: 'rect',
        width: 52,
        height: 232,
        chamfer: 12,
      },
      screws: [
        // Exposed near upper-right of pillar
        { id: 's16', color: 'red', localX: 0, localY: -94 },
        // Occluded initially by L3-lower-bar
        { id: 's17', color: 'orange', localX: 0, localY: 42 },
      ],
    },
    {
      id: 'L2-top-bar',
      layer: 2,
      x: 200,
      y: 390,
      angleDeg: 0,
      shape: {
        kind: 'rect',
        width: 204,
        height: 46,
        chamfer: 12,
      },
      screws: [
        // Exposed on L2; covers L1 s09 & s11 underneath
        { id: 's18', color: 'green', localX: -82, localY: 0 },
        { id: 's19', color: 'blue', localX: 82, localY: 0 },
      ],
    },

    // =========================================================================
    // LAYER 3 (Top, collision mask 1 << 3 = 8) — 2 planks, 5 screws
    // Completely unblocked at start for instant tactile play!
    // =========================================================================
    {
      id: 'L3-hero-shield',
      layer: 3,
      x: 200,
      y: 472,
      angleDeg: 0,
      shape: {
        // Crisp geometric downward-pointing shield/pentagon (centroid near 0,0)
        kind: 'polygon',
        vertices: [
          { x: -66, y: -42 },
          { x: 66, y: -42 },
          { x: 74, y: 12 },
          { x: 0, y: 54 },
          { x: -74, y: 12 },
        ],
      },
      screws: [
        // 3 screws on top hero plate -> tests 3 -> 2 (fixed) -> 1 (pivots!) -> 0 (falls!)
        { id: 's20', color: 'red', localX: -44, localY: -18 },
        { id: 's21', color: 'blue', localX: 44, localY: -18 },
        { id: 's22', color: 'yellow', localX: 0, localY: 28 },
      ],
    },
    {
      id: 'L3-lower-bar',
      layer: 3,
      x: 200,
      y: 598,
      angleDeg: -11,
      shape: {
        kind: 'rect',
        width: 248,
        height: 46,
        chamfer: 12,
      },
      screws: [
        // Angled bar so detached L3-hero-shield deflects & tumbles cleanly off-screen!
        { id: 's23', color: 'purple', localX: -48, localY: 0 },
        { id: 's24', color: 'red', localX: 48, localY: 0 },
      ],
    },
  ],
};
