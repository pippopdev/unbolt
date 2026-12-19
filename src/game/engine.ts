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
  public activeBoxes: Array<TargetBoxState | null> = [];
  public boxQueue: ScrewColor[] = [];
  public bufferSlots: BufferSlotState[] = [];
  public flyingScrews: FlyingScrew[] = [];
  public particles: Particle[] = [];

  public status: GameStatus = 'playing';
  public moves = 0;
  public boxesCompleted = 0;
  public totalBoxes = 0;
  public totalScrews = 0;
  public totalPlanks = 0;
  public bufferFullWarning = false;
  public bufferTrayShakeTimer = 0;
  public lastEventMessage: string | null = null;
  public timeSec = 0;

  private physicsAccumulatorMs = 0;
  private nextBoxUid = 1;
  private nextFlyUid = 1;
  private winDelayTimer = 0;
  private loseSettleTimer = 0;
  private onSnapshotChange?: (snapshot: GameSnapshot) => void;

  constructor(
    level: LevelDefinition,
    options?: {
      onSnapshotChange?: (snapshot: GameSnapshot) => void;
      sound?: SoundEffects;
    }
  ) {
    this.matterEngine = Matter.Engine.create({
      gravity: { x: 0, y: 1.45, scale: 0.001 },
      positionIterations: 10,
      velocityIterations: 8,
      constraintIterations: 6,
    });
    this.sound = options?.sound ?? new SoundEffects();
    this.onSnapshotChange = options?.onSnapshotChange;
    this.loadLevel(level);
  }

  public loadLevel(level: LevelDefinition): void {
    this.level = level;
    Matter.World.clear(this.matterEngine.world, false);
    Matter.Engine.clear(this.matterEngine);

    this.planks = [];
    this.screws = [];
    this.flyingScrews = [];
    this.particles = [];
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
    this.emitSnapshot();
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
    // Ensure body sits at exact spec.x, spec.y and initial angle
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
      // Transform local screw position into world space at plank's initial pose
      const worldX = spec.x + screwSpec.localX * cos - screwSpec.localY * sin;
      const worldY = spec.y + screwSpec.localX * sin + screwSpec.localY * cos;

      const offsetX = worldX - body.position.x;
      const offsetY = worldY - body.position.y;

      // Rigid pin constraint anchoring plank hole to background board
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

      this.screws.push({
        id: screwSpec.id,
        color: screwSpec.color,
        plankId: spec.id,
        layer: spec.layer,
        x: worldX,
        y: worldY,
        constraint,
        removed: false,
        shakeTimer: 0,
        blockedPulseTimer: 0,
      });
    }

    this.planks.push({
      id: spec.id,
      layer: spec.layer,
      shape: spec.shape,
      body,
      holes,
      activeScrewIds,
      detached: activeScrewIds.length === 0,
      removed: false,
      highlightTimer: 0,
    });
  }

  /**
   * Returns all planks on higher z-layers covering this screw's center point
   * using Matter.Query.point.
   */
  public getBlockingPlanks(screw: ScrewState): PlankState[] {
    if (screw.removed) return [];
    const higherPlanks = this.planks.filter(
      (p) => !p.removed && p.layer > screw.layer
    );
    if (higherPlanks.length === 0) return [];

    const hitBodies = Matter.Query.point(
      higherPlanks.map((p) => p.body),
      { x: screw.x, y: screw.y }
    );
    if (hitBodies.length === 0) return [];

    const hitIds = new Set(hitBodies.map((b) => b.id));
    return higherPlanks.filter((p) => hitIds.has(p.body.id));
  }

  public isScrewOccluded(screw: ScrewState): boolean {
    return this.getBlockingPlanks(screw).length > 0;
  }

  /**
   * Handles a pointer tap in logical 400x800 coordinates.
   */
  public handleTap(logicalX: number, logicalY: number): TapResult {
    if (this.status !== 'playing') {
      return { kind: 'miss' };
    }

    // Generous touch hitbox selection: find closest screw within SCREW_HIT_RADIUS
    let bestScrew: ScrewState | null = null;
    let bestDist = Infinity;

    for (const screw of this.screws) {
      if (screw.removed) continue;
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

    if (!bestScrew) {
      return { kind: 'miss' };
    }

    // Step 1: Occlusion check against all planks on higher layers
    const blockers = this.getBlockingPlanks(bestScrew);
    if (blockers.length > 0) {
      bestScrew.shakeTimer = 0.34;
      bestScrew.blockedPulseTimer = 0.45;
      for (const plank of blockers) {
        plank.highlightTimer = 0.28;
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
    for (const box of this.activeBoxes) {
      if (box && box.state === 'active' && box.color === color && box.reservedCount < BOX_CAPACITY) {
        return box;
      }
    }
    return null;
  }

  private detachScrewFromBoard(screw: ScrewState): void {
    screw.removed = true;
    Matter.Composite.remove(this.matterEngine.world, screw.constraint);

    const plank = this.planks.find((p) => p.id === screw.plankId);
    if (!plank) return;

    plank.activeScrewIds = plank.activeScrewIds.filter((id) => id !== screw.id);
    Matter.Sleeping.set(plank.body, false);

    // Spawn small metallic release sparks
    const palette = SCREW_COLORS[screw.color];
    this.spawnBurst(screw.x, screw.y, palette.light, 6);

    if (plank.activeScrewIds.length === 1) {
      // 1 screw remaining: let plank swing/pivot naturally under gravity.
      // Break exact unstable equilibrium if COM sits vertically aligned with the pivot.
      const remainingScrew = this.screws.find(
        (s) => s.id === plank.activeScrewIds[0]
      );
      if (remainingScrew) {
        const dx = plank.body.position.x - remainingScrew.x;
        if (Math.abs(dx) < 5 && Math.abs(plank.body.angularVelocity) < 0.01) {
          const nudgeDir = screw.x >= remainingScrew.x ? 1 : -1;
          Matter.Body.setAngularVelocity(plank.body, nudgeDir * 0.025);
        }
      }
    } else if (plank.activeScrewIds.length === 0) {
      // 0 screws remaining: plank detaches completely and falls off-screen
      plank.detached = true;
      if (Math.abs(plank.body.angularVelocity) < 0.008) {
        const spin = (plank.body.position.x - 200) >= 0 ? 0.02 : -0.02;
        Matter.Body.setAngularVelocity(plank.body, spin);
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
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = 45 + Math.random() * 95;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 20,
        size: 2.2 + Math.random() * 2.5,
        color,
        life: 0,
        maxLife: 0.34 + Math.random() * 0.22,
      });
    }
  }

  /**
   * Whenever a target box becomes active (or a screw lands in buffer),
   * automatically transfer any matching buffer screws into matching open boxes.
   */
  private drainBufferIntoActiveBoxes(): boolean {
    let transferredAny = false;
    let stagger = 0;

    for (const slot of this.bufferSlots) {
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
    }

    return transferredAny;
  }

  /**
   * Advances physics, flight animations, box transitions, particles, and win/lose checks.
   */
  public step(rawDtSec: number): void {
    const dt = Math.min(Math.max(rawDtSec, 0), MAX_FRAME_DT_SEC);
    this.timeSec += dt;

    // 1. Fixed-timestep Matter.js physics update
    this.physicsAccumulatorMs += dt * 1000;
    let substeps = 0;
    while (this.physicsAccumulatorMs >= FIXED_PHYSICS_DT_MS && substeps < 4) {
      Matter.Engine.update(this.matterEngine, FIXED_PHYSICS_DT_MS);
      this.physicsAccumulatorMs -= FIXED_PHYSICS_DT_MS;
      substeps++;
    }

    // 2. Cull detached planks that fell off-screen
    let stateChanged = false;
    for (const plank of this.planks) {
      if (plank.removed) continue;
      if (plank.highlightTimer > 0) {
        plank.highlightTimer = Math.max(0, plank.highlightTimer - dt);
      }
      if (plank.detached) {
        const { x, y } = plank.body.position;
        if (
          y > LAYOUT.cullY ||
          x < -LAYOUT.cullMarginX ||
          x > 400 + LAYOUT.cullMarginX
        ) {
          Matter.Composite.remove(this.matterEngine.world, plank.body);
          plank.removed = true;
          stateChanged = true;
        }
      }
    }

    // 3. Decay screw shake / feedback timers
    for (const screw of this.screws) {
      if (screw.shakeTimer > 0) {
        screw.shakeTimer = Math.max(0, screw.shakeTimer - dt);
      }
      if (screw.blockedPulseTimer > 0) {
        screw.blockedPulseTimer = Math.max(0, screw.blockedPulseTimer - dt);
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
          // Auto-transfer matching screws waiting in the buffer!
          this.drainBufferIntoActiveBoxes();
          stateChanged = true;
        }
      }
    }

    // 6. Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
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
        const filledCount = box.slots.filter((c) => c !== null).length;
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

    // Landed in a neutral buffer hole
    const slot = this.bufferSlots[fly.destination.bufferIndex];
    if (slot) {
      slot.color = fly.color;
      slot.reserved = false;
      this.sound.playBufferDrop();
      // In case a matching box became active while this bolt was mid-flight
      this.drainBufferIntoActiveBoxes();
    }
  }

  private evaluateWinLose(dt: number): boolean {
    const screwsRemaining = this.screws.filter((s) => !s.removed).length;
    const planksRemaining = this.planks.filter((p) => !p.removed).length;
    const bufferOccupied = this.bufferSlots.filter((s) => s.color !== null).length;
    const bufferReserved = this.bufferSlots.filter((s) => s.reserved).length;
    const anyBoxTransitioning = this.activeBoxes.some(
      (b) => b !== null && b.state !== 'active'
    );
    const anyBoxLeft =
      this.boxQueue.length > 0 || this.activeBoxes.some((b) => b !== null);

    // WIN CONDITION: all screws collected, all boxes cleared, and all planks cleared
    if (
      screwsRemaining === 0 &&
      bufferOccupied === 0 &&
      bufferReserved === 0 &&
      this.flyingScrews.length === 0 &&
      !anyBoxLeft
    ) {
      if (planksRemaining === 0) {
        this.status = 'won';
        this.bufferFullWarning = false;
        this.sound.playWin();
        return true;
      }
      this.winDelayTimer += dt;
      if (this.winDelayTimer >= 0.9) {
        // Ensure final falling planks finish clearing gracefully
        this.status = 'won';
        this.bufferFullWarning = false;
        this.sound.playWin();
        return true;
      }
      return false;
    }

    // LOSE CONDITION: all 5 buffer holes full and no valid box match remains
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

    // Safety check: if a buffer screw matches an active box, drain immediately
    if (this.drainBufferIntoActiveBoxes()) {
      return true;
    }

    // Check if any currently unblocked screw on the board can match an active box
    const hasValidBoxMatch = this.screws.some((screw) => {
      if (screw.removed) return false;
      if (!this.findMatchingOpenBox(screw.color)) return false;
      return !this.isScrewOccluded(screw);
    });

    if (hasValidBoxMatch) {
      const changed = !this.bufferFullWarning;
      this.bufferFullWarning = true;
      this.loseSettleTimer = 0;
      return changed;
    }

    // No valid unblocked match right now; allow swinging planks a brief moment to settle
    const anyPlankSwinging = this.planks.some((p) => {
      if (p.removed) return false;
      const speed = Math.hypot(p.body.velocity.x, p.body.velocity.y);
      return speed > 0.4 || Math.abs(p.body.angularVelocity) > 0.018;
    });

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
    const screwsRemaining = this.screws.filter((s) => !s.removed).length;
    const planksRemaining = this.planks.filter((p) => !p.removed).length;
    const bufferUsed = this.bufferSlots.filter(
      (s) => s.color !== null || s.reserved
    ).length;

    return {
      levelName: this.level.name,
      status: this.status,
      screwsRemaining,
      totalScrews: this.totalScrews,
      planksRemaining,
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
  public getHoleWorldPosition(plank: PlankState, hole: HoleAnchor): { x: number; y: number } {
    const deltaAngle = plank.body.angle - hole.initialAngle;
    const cos = Math.cos(deltaAngle);
    const sin = Math.sin(deltaAngle);
    return {
      x: plank.body.position.x + hole.initialOffsetX * cos - hole.initialOffsetY * sin,
      y: plank.body.position.y + hole.initialOffsetX * sin + hole.initialOffsetY * cos,
    };
  }
}
