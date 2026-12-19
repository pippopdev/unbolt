import Matter from 'matter-js';
import {
  getBufferHolePos,
  getTargetBoxHolePos,
  getTargetBoxRect,
  LAYOUT,
} from './layout';
import { SoundEffects } from './sound';
import {
  ACTIVE_BOX_COUNT,
  BOX_CAPACITY,
  BUFFER_SLOT_COUNT,
  SCREW_COLORS,
  SCREW_HIT_RADIUS,
  type BufferSlotState,
  type FlyingScrew,
  type GameSnapshot,
  type GameStatus,
  type HoleAnchor,
  type LevelDefinition,
  type Particle,
  type PlankSpec,
  type PlankState,
  type ScrewColor,
  type ScrewState,
  type TargetBoxState,
} from './types';

const FIXED_PHYSICS_DT_MS = 1000 / 60;
const MAX_FRAME_DT_SEC = 0.05;
const FLY_DURATION_SEC = 0.26;
const BOX_CLEAR_DURATION_SEC = 0.26;
const BOX_ENTER_DURATION_SEC = 0.24;
const PARTICLE_POOL_SIZE = 72;
const LAYER_COUNT = 4;

export type TapResult =
  | { kind: 'miss' }
  | { kind: 'blocked'; screwId: string; blockingPlankIds: string[] }
  | { kind: 'buffer-full'; screwId: string }
  | { kind: 'unscrewed-to-box'; screwId: string; boxSlotIndex: number }
  | { kind: 'unscrewed-to-buffer'; screwId: string; bufferIndex: number };

export class UnboltGameEngine {
  public readonly matterEngine: Matter.Engine;
  public readonly sound: SoundEffects;

  public level!: LevelDefinition;
  public planks: PlankState[] = [];
  public screws: ScrewState[] = [];

  /** Pre-bucketed active lists per z-layer (0..3) for zero-allocation iteration */
  public planksByLayer: [PlankState[], PlankState[], PlankState[], PlankState[]] = [
    [],
    [],
    [],
    [],
  ];
  public screwsByLayer: [ScrewState[], ScrewState[], ScrewState[], ScrewState[]] = [
    [],
    [],
    [],
    [],
  ];

  public activeBoxes: Array<TargetBoxState | null> = [];
  public boxQueue: ScrewColor[] = [];
  public bufferSlots: BufferSlotState[] = [];
  public flyingScrews: FlyingScrew[] = [];

  /** Pre-allocated particle pool; active entries occupy indices [0, activeParticleCount) */
  public readonly particles: Particle[];
  public activeParticleCount = 0;

  public status: GameStatus = 'playing';
  public moves = 0;
  public boxesCompleted = 0;
  public totalBoxes = 0;
  public totalScrews = 0;
  public totalPlanks = 0;
  public activeScrewCount = 0;
  public activePlankCount = 0;
  public occludedScrewCount = 0;
  public bufferFullWarning = false;
  public bufferTrayShakeTimer = 0;
  public lastEventMessage: string | null = null;
  public timeSec = 0;

  /** Incremented on every loadLevel so renderer can invalidate plank sprite caches */
  public levelGeneration = 0;

  private physicsAccumulatorMs = 0;
  private nextBoxUid = 1;
  private nextFlyUid = 1;
  private winDelayTimer = 0;
  private loseSettleTimer = 0;
  private dirtyRender = true;
  private onSnapshotChange?: (snapshot: GameSnapshot) => void;

  /** Fast O(1) lookups avoiding .find() in hot paths */
  private plankById = new Map<string, PlankState>();
  private plankByBodyId = new Map<number, PlankState>();
  private screwById = new Map<string, ScrewState>();

  /** Reusable scratch buffers to keep occlusion queries allocation-free */
  private readonly scratchHigherBodies: Matter.Body[] = [];
  private readonly scratchPoint = { x: 0, y: 0 };

  /** Per-plank pose snapshots to detect movement for dirty-flag occlusion updates */
  private lastPlankPose = new Map<number, { x: number; y: number; angle: number }>();

  constructor(
    level: LevelDefinition,
    options?: {
      onSnapshotChange?: (snapshot: GameSnapshot) => void;
      sound?: SoundEffects;
    }
  ) {
    this.matterEngine = Matter.Engine.create({
      enableSleeping: true,
      gravity: { x: 0, y: 1.45, scale: 0.001 },
      positionIterations: 8,
      velocityIterations: 6,
      constraintIterations: 4,
    });
    this.sound = options?.sound ?? new SoundEffects();
    this.onSnapshotChange = options?.onSnapshotChange;

    // Pre-allocate reusable particle pool
    this.particles = Array.from({ length: PARTICLE_POOL_SIZE }, () => ({
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      size: 2,
      color: '#ffffff',
      life: 0,
      maxLife: 1,
    }));

    this.loadLevel(level);
  }

  public loadLevel(level: LevelDefinition): void {
    this.level = level;
    this.levelGeneration += 1;
    Matter.World.clear(this.matterEngine.world, false);
    Matter.Engine.clear(this.matterEngine);

    this.planks = [];
    this.screws = [];
    this.planksByLayer = [[], [], [], []];
    this.screwsByLayer = [[], [], [], []];
    this.plankById.clear();
    this.plankByBodyId.clear();
    this.screwById.clear();
    this.lastPlankPose.clear();

    this.flyingScrews = [];
    this.activeParticleCount = 0;
    this.status = 'playing';
    this.moves = 0;
    this.boxesCompleted = 0;
    this.totalBoxes = level.boxQueue.length;
    this.bufferFullWarning = false;
    this.bufferTrayShakeTimer = 0;
    this.lastEventMessage = null;
    this.physicsAccumulatorMs = 0;
    this.winDelayTimer = 0;
    this.loseSettleTimer = 0;
    this.dirtyRender = true;

    // Initialize 4 active target boxes + remaining queue
    this.boxQueue = [...level.boxQueue];
    this.activeBoxes = [];
    for (let i = 0; i < ACTIVE_BOX_COUNT; i++) {
      const nextColor = this.boxQueue.shift();
      if (nextColor) {
        this.activeBoxes.push(this.createTargetBox(i, nextColor, 'active'));
      } else {
        this.activeBoxes.push(null);
      }
    }

    // Initialize 5 neutral buffer holes
    this.bufferSlots = Array.from({ length: BUFFER_SLOT_COUNT }, (_, index) => ({
      index,
      color: null,
      reserved: false,
    }));

    // Build layered planks and pin constraints
    for (const plankSpec of level.planks) {
      this.spawnPlankWithScrews(plankSpec);
    }

    this.totalPlanks = this.planks.length;
    this.totalScrews = this.screws.length;
    this.activePlankCount = this.planks.length;
    this.activeScrewCount = this.screws.length;

    // Initial occlusion pass across all layers
    this.recomputeOcclusionsBelowLayer(LAYER_COUNT);
    this.emitSnapshot();
  }

  public markDirty(): void {
    this.dirtyRender = true;
  }

  /**
   * Returns true when the entire scene is visually and physically stationary,
   * allowing the RAF loop to skip both physics steps and canvas repaints.
   */
  public isIdle(): boolean {
    if (this.dirtyRender) return false;
    if (this.flyingScrews.length > 0 || this.activeParticleCount > 0) return false;
    if (this.bufferFullWarning || this.bufferTrayShakeTimer > 0) return false;
    if (this.winDelayTimer > 0 || this.loseSettleTimer > 0) return false;

    for (let i = 0; i < this.activeBoxes.length; i++) {
      const box = this.activeBoxes[i];
      if (box && box.state !== 'active') return false;
    }

    for (let layer = 0; layer < LAYER_COUNT; layer++) {
      const layerScrews = this.screwsByLayer[layer];
      for (let i = 0; i < layerScrews.length; i++) {
        const s = layerScrews[i];
        if (s.shakeTimer > 0 || s.blockedPulseTimer > 0) return false;
      }

      const layerPlanks = this.planksByLayer[layer];
      for (let i = 0; i < layerPlanks.length; i++) {
        const p = layerPlanks[i];
        if (p.highlightTimer > 0) return false;
        if (!p.body.isSleeping) return false;
      }
    }

    return true;
  }

  public consumeDirtyRender(): boolean {
    const wasDirty = this.dirtyRender;
    this.dirtyRender = false;
    return wasDirty;
  }

  private createTargetBox(
    slotIndex: number,
    color: ScrewColor,
    state: 'active' | 'entering'
  ): TargetBoxState {
    return {
      id: `box-${this.nextBoxUid++}`,
      slotIndex,
      color,
      slots: [null, null, null],
      reservedCount: 0,
      state,
      animProgress: state === 'entering' ? 0 : 1,
    };
  }

  private createPlankBody(spec: PlankSpec): Matter.Body {
    const angleRad = (spec.angleDeg * Math.PI) / 180;
    const layerBit = 1 << spec.layer;
    const commonOptions: Matter.IBodyDefinition = {
      angle: angleRad,
      density: 0.0024,
      friction: 0.06,
      frictionStatic: 0.08,
      frictionAir: 0.01,
      restitution: 0.18,
      sleepThreshold: 45,
      // Explicit layer bitmask: planks ONLY collide with planks on the exact same z-layer
      collisionFilter: {
        category: layerBit,
        mask: layerBit,
        group: 0,
      },
      label: spec.id,
    };

    if (spec.shape.kind === 'rect') {
      return Matter.Bodies.rectangle(
        spec.x,
        spec.y,
        spec.shape.width,
        spec.shape.height,
        {
          ...commonOptions,
          chamfer: spec.shape.chamfer ? { radius: spec.shape.chamfer } : undefined,
        }
      );
    }

    if (spec.shape.kind === 'circle') {
      return Matter.Bodies.circle(spec.x, spec.y, spec.shape.radius, commonOptions);
    }

    // Convex polygon centered around (spec.x, spec.y)
    const body = Matter.Bodies.fromVertices(
      spec.x,
      spec.y,
      [spec.shape.vertices.map((v) => ({ x: v.x, y: v.y }))],
      commonOptions,
      false
    );
    Matter.Body.setPosition(body, { x: spec.x, y: spec.y });
    Matter.Body.setAngle(body, angleRad);
    return body;
  }

  private spawnPlankWithScrews(spec: PlankSpec): void {
    const body = this.createPlankBody(spec);
    Matter.Composite.add(this.matterEngine.world, body);

    const angleRad = body.angle;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);

    const holes: HoleAnchor[] = [];
    const activeScrewIds: string[] = [];

    for (const screwSpec of spec.screws) {
      const worldX = spec.x + screwSpec.localX * cos - screwSpec.localY * sin;
      const worldY = spec.y + screwSpec.localX * sin + screwSpec.localY * cos;

      const offsetX = worldX - body.position.x;
      const offsetY = worldY - body.position.y;

      const constraint = Matter.Constraint.create({
        pointA: { x: worldX, y: worldY },
        bodyB: body,
        pointB: { x: offsetX, y: offsetY },
        stiffness: 1,
        length: 0,
      });

      Matter.Composite.add(this.matterEngine.world, constraint);

      holes.push({
        screwId: screwSpec.id,
        initialOffsetX: offsetX,
        initialOffsetY: offsetY,
        initialAngle: angleRad,
      });
      activeScrewIds.push(screwSpec.id);

      const screwState: ScrewState = {
        id: screwSpec.id,
        color: screwSpec.color,
        plankId: spec.id,
        layer: spec.layer,
        x: worldX,
        y: worldY,
        constraint,
        removed: false,
        occluded: false,
        shakeTimer: 0,
        blockedPulseTimer: 0,
      };
      this.screws.push(screwState);
      this.screwsByLayer[spec.layer].push(screwState);
      this.screwById.set(screwState.id, screwState);
    }

    let localVertices: Array<{ x: number; y: number }> | undefined;
    if (spec.shape.kind === 'polygon') {
      const invCos = Math.cos(-angleRad);
      const invSin = Math.sin(-angleRad);
      localVertices = body.vertices.map((v) => {
        const rx = v.x - body.position.x;
        const ry = v.y - body.position.y;
        return {
          x: rx * invCos - ry * invSin,
          y: rx * invSin + ry * invCos,
        };
      });
    }

    const plankState: PlankState = {
      id: spec.id,
      layer: spec.layer,
      shape: spec.shape,
      body,
      initialAngle: angleRad,
      initialPosX: body.position.x,
      initialPosY: body.position.y,
      localVertices,
      holes,
      activeScrewIds,
      detached: activeScrewIds.length === 0,
      removed: false,
      highlightTimer: 0,
    };

    // Locked planks (2+ screws) start asleep to save physics CPU immediately
    if (activeScrewIds.length >= 2) {
      Matter.Sleeping.set(body, true);
    }

    this.planks.push(plankState);
    this.planksByLayer[spec.layer].push(plankState);
    this.plankById.set(plankState.id, plankState);
    this.plankByBodyId.set(body.id, plankState);
    this.lastPlankPose.set(body.id, {
      x: body.position.x,
      y: body.position.y,
      angle: body.angle,
    });
  }

  /**
   * Populates reusable scratchHigherBodies with all active planks on layers > screwLayer.
   */
  private collectHigherLayerBodies(screwLayer: number): number {
    const out = this.scratchHigherBodies;
    out.length = 0;
    for (let layer = screwLayer + 1; layer < LAYER_COUNT; layer++) {
      const bucket = this.planksByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        out.push(bucket[i].body);
      }
    }
    return out.length;
  }

  /**
   * Returns all planks on higher z-layers covering this screw's center point
   * using Matter.Query.point (zero intermediate filter/map/Set allocations).
   */
  public getBlockingPlanks(screw: ScrewState): PlankState[] {
    if (screw.removed) return [];
    if (this.collectHigherLayerBodies(screw.layer) === 0) return [];

    this.scratchPoint.x = screw.x;
    this.scratchPoint.y = screw.y;
    const hitBodies = Matter.Query.point(this.scratchHigherBodies, this.scratchPoint);
    if (hitBodies.length === 0) return [];

    const blockers: PlankState[] = [];
    for (let i = 0; i < hitBodies.length; i++) {
      const plank = this.plankByBodyId.get(hitBodies[i].id);
      if (plank && !plank.removed) {
        blockers.push(plank);
      }
    }
    return blockers;
  }

  /**
   * Recomputes cached `screw.occluded` flags only for screws on layers strictly below
   * `maxMovedLayer`, using pre-bucketed higher-layer body arrays.
   */
  private recomputeOcclusionsBelowLayer(maxMovedLayer: number): void {
    const upperBound = Math.min(maxMovedLayer, LAYER_COUNT - 1);
    for (let layer = 0; layer < upperBound; layer++) {
      const layerScrews = this.screwsByLayer[layer];
      if (layerScrews.length === 0) continue;

      const hasHigher = this.collectHigherLayerBodies(layer) > 0;
      for (let i = 0; i < layerScrews.length; i++) {
        const screw = layerScrews[i];
        if (!hasHigher) {
          screw.occluded = false;
          continue;
        }
        this.scratchPoint.x = screw.x;
        this.scratchPoint.y = screw.y;
        screw.occluded =
          Matter.Query.point(this.scratchHigherBodies, this.scratchPoint).length > 0;
      }
    }

    // Top layer screws can never be occluded by a higher layer
    const topScrews = this.screwsByLayer[LAYER_COUNT - 1];
    for (let i = 0; i < topScrews.length; i++) {
      topScrews[i].occluded = false;
    }

    let count = 0;
    for (let layer = 0; layer < LAYER_COUNT - 1; layer++) {
      const bucket = this.screwsByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        if (bucket[i].occluded) count++;
      }
    }
    this.occludedScrewCount = count;
  }

  public isScrewOccluded(screw: ScrewState): boolean {
    if (screw.removed) return false;
    return screw.occluded;
  }

  /**
   * Handles a pointer tap in logical 400x800 coordinates.
   */
  public handleTap(logicalX: number, logicalY: number): TapResult {
    if (this.status !== 'playing') {
      return { kind: 'miss' };
    }

    this.dirtyRender = true;

    // Generous touch hitbox selection: find closest screw within SCREW_HIT_RADIUS
    let bestScrew: ScrewState | null = null;
    let bestDist = Infinity;

    for (let layer = 0; layer < LAYER_COUNT; layer++) {
      const bucket = this.screwsByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        const screw = bucket[i];
        const dx = logicalX - screw.x;
        const dy = logicalY - screw.y;
        const dist = Math.hypot(dx, dy);
        if (dist <= SCREW_HIT_RADIUS) {
          // Prefer closest tap; if nearly tied (within 4px), prefer higher z-layer
          if (
            !bestScrew ||
            dist < bestDist - 4 ||
            (Math.abs(dist - bestDist) <= 4 && screw.layer > bestScrew.layer)
          ) {
            bestScrew = screw;
            bestDist = dist;
          }
        }
      }
    }

    if (!bestScrew) {
      return { kind: 'miss' };
    }

    // Step 1: Exact occlusion check against all planks on higher layers
    const blockers = this.getBlockingPlanks(bestScrew);
    bestScrew.occluded = blockers.length > 0;
    if (blockers.length > 0) {
      bestScrew.shakeTimer = 0.34;
      bestScrew.blockedPulseTimer = 0.45;
      for (let i = 0; i < blockers.length; i++) {
        blockers[i].highlightTimer = 0.28;
      }
      this.lastEventMessage = 'Blocked by upper plank';
      this.sound.playBlocked();
      this.emitSnapshot();
      return {
        kind: 'blocked',
        screwId: bestScrew.id,
        blockingPlankIds: blockers.map((b) => b.id),
      };
    }

    // Step 2: Check for a matching active target box with an open slot
    const matchingBox = this.findMatchingOpenBox(bestScrew.color);
    if (matchingBox) {
      const holeIndex = matchingBox.reservedCount;
      matchingBox.reservedCount += 1;
      this.detachScrewFromBoard(bestScrew);

      const dest = getTargetBoxHolePos(matchingBox.slotIndex, holeIndex);
      this.spawnFlyingScrew(bestScrew.color, bestScrew.x, bestScrew.y, dest.x, dest.y, 0, {
        kind: 'box',
        boxSlotIndex: matchingBox.slotIndex,
        holeIndex,
        boxId: matchingBox.id,
      });

      this.moves += 1;
      this.lastEventMessage = null;
      this.sound.playUnscrew();
      this.emitSnapshot();
      return {
        kind: 'unscrewed-to-box',
        screwId: bestScrew.id,
        boxSlotIndex: matchingBox.slotIndex,
      };
    }

    // Step 3: Otherwise route to an empty neutral buffer hole
    const emptyBuffer = this.bufferSlots.find((s) => s.color === null && !s.reserved);
    if (emptyBuffer) {
      emptyBuffer.reserved = true;
      this.detachScrewFromBoard(bestScrew);

      const dest = getBufferHolePos(emptyBuffer.index);
      this.spawnFlyingScrew(bestScrew.color, bestScrew.x, bestScrew.y, dest.x, dest.y, 0, {
        kind: 'buffer',
        bufferIndex: emptyBuffer.index,
      });

      this.moves += 1;
      this.lastEventMessage = null;
      this.sound.playUnscrew();
      this.emitSnapshot();
      return {
        kind: 'unscrewed-to-buffer',
        screwId: bestScrew.id,
        bufferIndex: emptyBuffer.index,
      };
    }

    // All 5 buffer holes are full and tapped screw does not match an active box
    bestScrew.shakeTimer = 0.34;
    this.bufferTrayShakeTimer = 0.36;
    this.lastEventMessage = 'Buffer full — match an active box!';
    this.sound.playBlocked();
    this.emitSnapshot();
    return { kind: 'buffer-full', screwId: bestScrew.id };
  }

  private findMatchingOpenBox(color: ScrewColor): TargetBoxState | null {
    for (let i = 0; i < this.activeBoxes.length; i++) {
      const box = this.activeBoxes[i];
      if (
        box &&
        box.state === 'active' &&
        box.color === color &&
        box.reservedCount < BOX_CAPACITY
      ) {
        return box;
      }
    }
    return null;
  }

  private detachScrewFromBoard(screw: ScrewState): void {
    screw.removed = true;
    this.activeScrewCount -= 1;
    if (screw.occluded) {
      screw.occluded = false;
      this.occludedScrewCount = Math.max(0, this.occludedScrewCount - 1);
    }

    // Remove from pre-bucketed layer list in O(1) swap-pop
    const bucket = this.screwsByLayer[screw.layer];
    const idx = bucket.indexOf(screw);
    if (idx !== -1) {
      const last = bucket.length - 1;
      if (idx !== last) bucket[idx] = bucket[last];
      bucket.pop();
    }

    Matter.Composite.remove(this.matterEngine.world, screw.constraint);

    const plank = this.plankById.get(screw.plankId);
    if (!plank) return;

    plank.activeScrewIds = plank.activeScrewIds.filter((id) => id !== screw.id);

    // Spawn small metallic release sparks from the pre-allocated pool
    const palette = SCREW_COLORS[screw.color];
    this.spawnBurst(screw.x, screw.y, palette.light, 6);

    if (plank.activeScrewIds.length >= 2) {
      // Still locked by 2+ screws; keep asleep for zero solver overhead
      return;
    }

    // Wake this plank and same-layer neighbors so swinging/falling interactions are exact
    this.wakeLayer(plank.layer);

    if (plank.activeScrewIds.length === 1) {
      const remainingScrew = this.screwById.get(plank.activeScrewIds[0]);
      if (remainingScrew) {
        const dx = plank.body.position.x - remainingScrew.x;
        if (Math.abs(dx) < 5 && Math.abs(plank.body.angularVelocity) < 0.01) {
          const nudgeDir = screw.x >= remainingScrew.x ? 1 : -1;
          Matter.Body.setAngularVelocity(plank.body, nudgeDir * 0.025);
        }
      }
    } else if (plank.activeScrewIds.length === 0) {
      plank.detached = true;
      if (Math.abs(plank.body.angularVelocity) < 0.008) {
        const spin = plank.body.position.x - 200 >= 0 ? 0.02 : -0.02;
        Matter.Body.setAngularVelocity(plank.body, spin);
      }
    }
  }

  private wakeLayer(layer: number): void {
    const bucket = this.planksByLayer[layer];
    for (let i = 0; i < bucket.length; i++) {
      const p = bucket[i];
      // Only wake planks that can move (<= 1 screw), keeping 2+ screw planks asleep
      if (p.activeScrewIds.length <= 1) {
        Matter.Sleeping.set(p.body, false);
      }
    }
  }

  private spawnFlyingScrew(
    color: ScrewColor,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    delay: number,
    destination: FlyingScrew['destination']
  ): void {
    const midX = (fromX + toX) * 0.5;
    const arcLift = Math.min(85, Math.hypot(toX - fromX, toY - fromY) * 0.25 + 24);
    const controlY = Math.min(fromY, toY) - arcLift;

    this.flyingScrews.push({
      id: `fly-${this.nextFlyUid++}`,
      color,
      fromX,
      fromY,
      toX,
      toY,
      controlX: midX,
      controlY,
      elapsed: 0,
      duration: FLY_DURATION_SEC,
      delay,
      destination,
    });
  }

  private spawnBurst(x: number, y: number, color: string, count: number): void {
    for (let i = 0; i < count; i++) {
      if (this.activeParticleCount >= PARTICLE_POOL_SIZE) break;
      const p = this.particles[this.activeParticleCount++];
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = 45 + Math.random() * 95;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed - 20;
      p.size = 2.2 + Math.random() * 2.5;
      p.color = color;
      p.life = 0;
      p.maxLife = 0.34 + Math.random() * 0.22;
    }
  }

  private drainBufferIntoActiveBoxes(): boolean {
    let transferredAny = false;
    let stagger = 0;

    for (let i = 0; i < this.bufferSlots.length; i++) {
      const slot = this.bufferSlots[i];
      if (!slot.color) continue;
      const matchingBox = this.findMatchingOpenBox(slot.color);
      if (!matchingBox) continue;

      const color = slot.color;
      slot.color = null;
      slot.reserved = false;

      const holeIndex = matchingBox.reservedCount;
      matchingBox.reservedCount += 1;

      const from = getBufferHolePos(slot.index);
      const to = getTargetBoxHolePos(matchingBox.slotIndex, holeIndex);

      this.spawnFlyingScrew(color, from.x, from.y, to.x, to.y, stagger, {
        kind: 'box',
        boxSlotIndex: matchingBox.slotIndex,
        holeIndex,
        boxId: matchingBox.id,
      });

      stagger += 0.055;
      transferredAny = true;
    }

    if (transferredAny) {
      this.loseSettleTimer = 0;
      this.bufferFullWarning = false;
      this.dirtyRender = true;
    }

    return transferredAny;
  }

  /**
   * Advances physics, dirty-flag occlusions, animations, particles, and win/lose checks.
   */
  public step(rawDtSec: number): void {
    const dt = Math.min(Math.max(rawDtSec, 0), MAX_FRAME_DT_SEC);
    this.timeSec += dt;

    // 1. Fixed-timestep Matter.js physics update (only when at least one plank is awake)
    let anyAwake = false;
    for (let layer = 0; layer < LAYER_COUNT; layer++) {
      const bucket = this.planksByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        if (!bucket[i].body.isSleeping) {
          anyAwake = true;
          break;
        }
      }
      if (anyAwake) break;
    }

    if (anyAwake) {
      this.physicsAccumulatorMs += dt * 1000;
      let substeps = 0;
      while (this.physicsAccumulatorMs >= FIXED_PHYSICS_DT_MS && substeps < 4) {
        Matter.Engine.update(this.matterEngine, FIXED_PHYSICS_DT_MS);
        this.physicsAccumulatorMs -= FIXED_PHYSICS_DT_MS;
        substeps++;
      }
    } else {
      this.physicsAccumulatorMs = 0;
    }

    // 2. Track plank movement for dirty-flag occlusion + cull off-screen detached planks
    let stateChanged = false;
    let maxMovedLayer = -1;

    for (let layer = 0; layer < LAYER_COUNT; layer++) {
      const bucket = this.planksByLayer[layer];
      for (let i = bucket.length - 1; i >= 0; i--) {
        const plank = bucket[i];
        if (plank.highlightTimer > 0) {
          plank.highlightTimer = Math.max(0, plank.highlightTimer - dt);
        }

        const { x, y } = plank.body.position;
        const angle = plank.body.angle;

        if (plank.detached) {
          if (
            y > LAYOUT.cullY ||
            x < -LAYOUT.cullMarginX ||
            x > 400 + LAYOUT.cullMarginX
          ) {
            Matter.Composite.remove(this.matterEngine.world, plank.body);
            plank.removed = true;
            this.activePlankCount -= 1;
            this.lastPlankPose.delete(plank.body.id);

            const last = bucket.length - 1;
            if (i !== last) bucket[i] = bucket[last];
            bucket.pop();

            if (layer > maxMovedLayer) maxMovedLayer = layer;
            stateChanged = true;
            continue;
          }
        }

        const prev = this.lastPlankPose.get(plank.body.id);
        if (
          !prev ||
          Math.abs(x - prev.x) > 0.05 ||
          Math.abs(y - prev.y) > 0.05 ||
          Math.abs(angle - prev.angle) > 0.001
        ) {
          if (prev) {
            prev.x = x;
            prev.y = y;
            prev.angle = angle;
          }
          if (layer > maxMovedLayer) maxMovedLayer = layer;
        }
      }
    }

    // Only recompute occlusions on layers strictly below a plank that actually moved/culled!
    if (maxMovedLayer > 0) {
      this.recomputeOcclusionsBelowLayer(maxMovedLayer);
    }

    // 3. Decay screw shake / feedback timers
    for (let layer = 0; layer < LAYER_COUNT; layer++) {
      const bucket = this.screwsByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        const screw = bucket[i];
        if (screw.shakeTimer > 0) {
          screw.shakeTimer = Math.max(0, screw.shakeTimer - dt);
        }
        if (screw.blockedPulseTimer > 0) {
          screw.blockedPulseTimer = Math.max(0, screw.blockedPulseTimer - dt);
        }
      }
    }
    if (this.bufferTrayShakeTimer > 0) {
      this.bufferTrayShakeTimer = Math.max(0, this.bufferTrayShakeTimer - dt);
    }

    // 4. Advance flying screws
    for (let i = this.flyingScrews.length - 1; i >= 0; i--) {
      const fly = this.flyingScrews[i];
      if (fly.delay > 0) {
        fly.delay = Math.max(0, fly.delay - dt);
        continue;
      }
      fly.elapsed += dt;
      if (fly.elapsed >= fly.duration) {
        this.flyingScrews.splice(i, 1);
        this.onFlyingScrewArrived(fly);
        stateChanged = true;
      }
    }

    // 5. Advance target box clear & slide-in animations
    for (let i = 0; i < this.activeBoxes.length; i++) {
      const box = this.activeBoxes[i];
      if (!box) continue;

      if (box.state === 'clearing') {
        box.animProgress += dt / BOX_CLEAR_DURATION_SEC;
        if (box.animProgress >= 1) {
          this.boxesCompleted += 1;
          const nextColor = this.boxQueue.shift();
          if (nextColor) {
            this.activeBoxes[i] = this.createTargetBox(i, nextColor, 'entering');
          } else {
            this.activeBoxes[i] = null;
          }
          stateChanged = true;
        }
      } else if (box.state === 'entering') {
        box.animProgress += dt / BOX_ENTER_DURATION_SEC;
        if (box.animProgress >= 1) {
          box.animProgress = 1;
          box.state = 'active';
          this.drainBufferIntoActiveBoxes();
          stateChanged = true;
        }
      }
    }

    // 6. Update pooled particles with O(1) swap-remove
    for (let i = this.activeParticleCount - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        const lastIdx = --this.activeParticleCount;
        if (i !== lastIdx) {
          const swap = this.particles[lastIdx];
          this.particles[lastIdx] = p;
          this.particles[i] = swap;
        }
        continue;
      }
      p.vy += 260 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    // 7. Evaluate Win / Lose states
    if (this.status === 'playing') {
      const outcomeChanged = this.evaluateWinLose(dt);
      if (outcomeChanged) {
        stateChanged = true;
      }
    }

    if (stateChanged) {
      this.dirtyRender = true;
      this.emitSnapshot();
    }
  }

  private onFlyingScrewArrived(fly: FlyingScrew): void {
    const palette = SCREW_COLORS[fly.color];

    if (fly.destination.kind === 'box') {
      const { boxSlotIndex, holeIndex, boxId } = fly.destination;
      const box = this.activeBoxes[boxSlotIndex];
      if (box && box.id === boxId) {
        box.slots[holeIndex] = fly.color;
        let filledCount = 0;
        for (let k = 0; k < BOX_CAPACITY; k++) {
          if (box.slots[k] !== null) filledCount++;
        }
        this.spawnBurst(fly.toX, fly.toY, palette.light, 7);
        this.sound.playSlotIn(filledCount - 1);

        if (filledCount === BOX_CAPACITY) {
          box.state = 'clearing';
          box.animProgress = 0;
          const rect = getTargetBoxRect(boxSlotIndex);
          this.spawnBurst(
            rect.x + rect.width * 0.5,
            rect.y + rect.height * 0.5,
            palette.light,
            16
          );
          this.sound.playBoxComplete();
        }
      }
      return;
    }

    const slot = this.bufferSlots[fly.destination.bufferIndex];
    if (slot) {
      slot.color = fly.color;
      slot.reserved = false;
      this.sound.playBufferDrop();
      this.drainBufferIntoActiveBoxes();
    }
  }

  private evaluateWinLose(dt: number): boolean {
    let bufferOccupied = 0;
    let bufferReserved = 0;
    for (let i = 0; i < this.bufferSlots.length; i++) {
      if (this.bufferSlots[i].color !== null) bufferOccupied++;
      if (this.bufferSlots[i].reserved) bufferReserved++;
    }

    let anyBoxTransitioning = false;
    let anyActiveBox = false;
    for (let i = 0; i < this.activeBoxes.length; i++) {
      const b = this.activeBoxes[i];
      if (b !== null) {
        anyActiveBox = true;
        if (b.state !== 'active') anyBoxTransitioning = true;
      }
    }
    const anyBoxLeft = this.boxQueue.length > 0 || anyActiveBox;

    // WIN CONDITION
    if (
      this.activeScrewCount === 0 &&
      bufferOccupied === 0 &&
      bufferReserved === 0 &&
      this.flyingScrews.length === 0 &&
      !anyBoxLeft
    ) {
      if (this.activePlankCount === 0) {
        this.status = 'won';
        this.bufferFullWarning = false;
        this.sound.playWin();
        return true;
      }
      this.winDelayTimer += dt;
      if (this.winDelayTimer >= 0.9) {
        this.status = 'won';
        this.bufferFullWarning = false;
        this.sound.playWin();
        return true;
      }
      return false;
    }

    // LOSE CONDITION
    if (this.flyingScrews.length > 0 || anyBoxTransitioning) {
      this.loseSettleTimer = 0;
      return false;
    }

    if (bufferOccupied < BUFFER_SLOT_COUNT) {
      const hadWarning = this.bufferFullWarning;
      this.bufferFullWarning = false;
      this.loseSettleTimer = 0;
      return hadWarning;
    }

    if (this.drainBufferIntoActiveBoxes()) {
      return true;
    }

    // Check if any currently unblocked screw on the board can match an active box
    let hasValidBoxMatch = false;
    for (let layer = 0; layer < LAYER_COUNT && !hasValidBoxMatch; layer++) {
      const bucket = this.screwsByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        const screw = bucket[i];
        if (!screw.occluded && this.findMatchingOpenBox(screw.color) !== null) {
          hasValidBoxMatch = true;
          break;
        }
      }
    }

    if (hasValidBoxMatch) {
      const changed = !this.bufferFullWarning;
      this.bufferFullWarning = true;
      this.loseSettleTimer = 0;
      return changed;
    }

    let anyPlankSwinging = false;
    for (let layer = 0; layer < LAYER_COUNT && !anyPlankSwinging; layer++) {
      const bucket = this.planksByLayer[layer];
      for (let i = 0; i < bucket.length; i++) {
        const body = bucket[i].body;
        if (body.isSleeping) continue;
        const speed = Math.hypot(body.velocity.x, body.velocity.y);
        if (speed > 0.4 || Math.abs(body.angularVelocity) > 0.018) {
          anyPlankSwinging = true;
          break;
        }
      }
    }

    this.loseSettleTimer += dt;
    const settleThreshold = anyPlankSwinging ? 1.15 : 0.32;
    if (this.loseSettleTimer >= settleThreshold) {
      this.status = 'lost';
      this.bufferFullWarning = false;
      this.sound.playLose();
      return true;
    }

    return false;
  }

  public getSnapshot(): GameSnapshot {
    let bufferUsed = 0;
    for (let i = 0; i < this.bufferSlots.length; i++) {
      if (this.bufferSlots[i].color !== null || this.bufferSlots[i].reserved) {
        bufferUsed++;
      }
    }

    return {
      levelName: this.level.name,
      status: this.status,
      screwsRemaining: this.activeScrewCount,
      totalScrews: this.totalScrews,
      planksRemaining: this.activePlankCount,
      totalPlanks: this.totalPlanks,
      boxesCompleted: this.boxesCompleted,
      totalBoxes: this.totalBoxes,
      bufferUsed,
      bufferFullWarning: this.bufferFullWarning,
      moves: this.moves,
      lastEventMessage: this.lastEventMessage,
    };
  }

  private emitSnapshot(): void {
    this.onSnapshotChange?.(this.getSnapshot());
  }

  /**
   * Computes current world coordinates of a bolt hole on its plank body
   * (rotates cleanly with the plank as it swings).
   */
  public getHoleWorldPosition(
    plank: PlankState,
    hole: HoleAnchor
  ): { x: number; y: number } {
    const deltaAngle = plank.body.angle - hole.initialAngle;
    const cos = Math.cos(deltaAngle);
    const sin = Math.sin(deltaAngle);
    return {
      x: plank.body.position.x + hole.initialOffsetX * cos - hole.initialOffsetY * sin,
      y: plank.body.position.y + hole.initialOffsetX * sin + hole.initialOffsetY * cos,
    };
  }
}
