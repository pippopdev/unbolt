import type { UnboltGameEngine } from './engine';
import {
  getBufferHolePos,
  getTargetBoxHolePos,
  getTargetBoxRect,
  LAYOUT,
} from './layout';
import {
  ACTIVE_BOX_COUNT,
  BOX_CAPACITY,
  BUFFER_SLOT_COUNT,
  LAYER_STYLES,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  SCREW_COLORS,
  SCREW_HIT_RADIUS,
  SCREW_RADIUS,
  type DriveStyle,
  type PlankState,
  type ScrewColor,
  type ScrewState,
  type TargetBoxState,
} from './types';

export interface PerfStats {
  fps: number;
  stepMs: number;
  renderMs: number;
  idle: boolean;
}

export interface RenderOptions {
  debugOverlay: boolean;
  dpr: number;
  perfStats?: PerfStats;
}

interface ScrewSpritePair {
  normal: HTMLCanvasElement;
  dimmed: HTMLCanvasElement;
  logicalSize: number;
}

interface BoxFrameSprite {
  canvas: HTMLCanvasElement;
  padX: number;
  padY: number;
  logicalWidth: number;
  logicalHeight: number;
}

interface PlankSpritePair {
  bodyCanvas: HTMLCanvasElement;
  shadowCanvas: HTMLCanvasElement;
  halfW: number;
  halfH: number;
  shadowHalfW: number;
  shadowHalfH: number;
}

const ALL_SCREW_COLORS: ScrewColor[] = [
  'red',
  'blue',
  'green',
  'yellow',
  'orange',
  'purple',
];

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeOutBack(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function createOffscreenCanvas(
  logicalW: number,
  logicalH: number,
  dpr: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(logicalW * dpr));
  canvas.height = Math.max(1, Math.ceil(logicalH * dpr));
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx };
}

/**
 * High-performance Canvas 2D renderer with DPR-aware offscreen sprite caches:
 * - Static backdrop cache (background gradient, recessed bays, pegboard + ~247 dots)
 * - Pre-baked target box frame sprites (eliminates per-frame shadowBlur & clip)
 * - Pre-baked buffer rail sprite (eliminates per-frame gradient & hole paths)
 * - Pre-baked screw sprite atlas (eliminates per-frame radial gradients & drive paths)
 * - Pre-baked rigid plank body + shadow sprites (eliminates per-frame shadowBlur, clip & hole loops)
 */
export class GameRenderer {
  private cachedDpr = 0;
  private cachedLevelGen = -1;

  private backdropCanvas: HTMLCanvasElement | null = null;
  private bufferTrayCanvas: HTMLCanvasElement | null = null;
  private screwSprites = new Map<ScrewColor, ScrewSpritePair>();
  private boxSprites = new Map<ScrewColor, BoxFrameSprite>();
  private plankSprites = new Map<string, PlankSpritePair>();

  private ensureCaches(engine: UnboltGameEngine, dpr: number): void {
    const safeDpr = Math.max(1, Math.min(2, dpr));
    if (safeDpr !== this.cachedDpr) {
      this.cachedDpr = safeDpr;
      this.buildStaticBackdrop(safeDpr);
      this.buildBufferTraySprite(safeDpr);
      this.buildScrewAtlas(safeDpr);
      this.buildBoxSprites(safeDpr);
      this.cachedLevelGen = -1; // force plank sprite rebuild at new DPR
    }

    if (engine.levelGeneration !== this.cachedLevelGen) {
      this.cachedLevelGen = engine.levelGeneration;
      this.buildPlankSprites(engine, this.cachedDpr);
    }
  }

  private buildStaticBackdrop(dpr: number): void {
    const { canvas, ctx } = createOffscreenCanvas(LOGICAL_WIDTH, LOGICAL_HEIGHT, dpr);

    // 1. Workshop vertical background gradient
    const bgGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
    bgGrad.addColorStop(0, '#232b34');
    bgGrad.addColorStop(0.32, '#1d242c');
    bgGrad.addColorStop(1, '#181e25');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // 2. 4 recessed empty bays behind target boxes
    for (let i = 0; i < ACTIVE_BOX_COUNT; i++) {
      const rect = getTargetBoxRect(i);
      drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 14);
      ctx.fillStyle = 'rgba(11, 15, 20, 0.55)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 3. Recessed warm matte pegboard surface + ~247 perforation dots (baked ONCE!)
    const b = LAYOUT.board;
    drawRoundedRectPath(ctx, b.x, b.y, b.width, b.height, b.cornerRadius);
    const boardGrad = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.height);
    boardGrad.addColorStop(0, '#2c3540');
    boardGrad.addColorStop(1, '#232b34');
    ctx.fillStyle = boardGrad;
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.save();
    drawRoundedRectPath(
      ctx,
      b.x + 2,
      b.y + 2,
      b.width - 4,
      b.height - 4,
      b.cornerRadius - 2
    );
    ctx.clip();
    ctx.fillStyle = 'rgba(13, 17, 23, 0.36)';
    const step = 28;
    ctx.beginPath();
    for (let x = b.x + 22; x < b.x + b.width - 14; x += step) {
      for (let y = b.y + 22; y < b.y + b.height - 14; y += step) {
        ctx.moveTo(x + 1.8, y);
        ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      }
    }
    ctx.fill();
    ctx.restore();

    this.backdropCanvas = canvas;
  }

  private buildBufferTraySprite(dpr: number): void {
    const tray = LAYOUT.bufferTray;
    const { canvas, ctx } = createOffscreenCanvas(tray.width + 4, tray.height + 4, dpr);
    ctx.translate(2, 2);

    drawRoundedRectPath(ctx, 0, 0, tray.width, tray.height, 16);
    const railGrad = ctx.createLinearGradient(0, 0, 0, tray.height);
    railGrad.addColorStop(0, '#2a333e');
    railGrad.addColorStop(1, '#1e252d');
    ctx.fillStyle = railGrad;
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    for (let i = 0; i < BUFFER_SLOT_COUNT; i++) {
      const pos = getBufferHolePos(i);
      const lx = pos.x - tray.x;
      const ly = pos.y - tray.y;

      ctx.beginPath();
      ctx.arc(lx, ly, tray.holeRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#12171d';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(lx, ly, tray.holeRadius - 1, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    this.bufferTrayCanvas = canvas;
  }

  private buildScrewAtlas(dpr: number): void {
    this.screwSprites.clear();
    const logicalSize = 36;
    const center = logicalSize / 2;

    for (const color of ALL_SCREW_COLORS) {
      const normal = createOffscreenCanvas(logicalSize, logicalSize, dpr);
      bakeScrewGlyph(normal.ctx, center, center, SCREW_RADIUS, color, false);

      const dimmed = createOffscreenCanvas(logicalSize, logicalSize, dpr);
      bakeScrewGlyph(dimmed.ctx, center, center, SCREW_RADIUS, color, true);

      this.screwSprites.set(color, {
        normal: normal.canvas,
        dimmed: dimmed.canvas,
        logicalSize,
      });
    }
  }

  private buildBoxSprites(dpr: number): void {
    this.boxSprites.clear();
    const { boxWidth, boxHeight } = LAYOUT.boxesArea;
    const padX = 14;
    const padY = 16;
    const logicalW = boxWidth + padX * 2;
    const logicalH = boxHeight + padY * 2;

    for (const color of ALL_SCREW_COLORS) {
      const palette = SCREW_COLORS[color];
      const { canvas, ctx } = createOffscreenCanvas(logicalW, logicalH, dpr);

      // Soft elevation shadow baked once!
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;
      drawRoundedRectPath(ctx, padX, padY, boxWidth, boxHeight, 14);
      ctx.fillStyle = palette.boxBg;
      ctx.fill();
      ctx.restore();

      // Colored top header lip + specular strip
      ctx.save();
      drawRoundedRectPath(ctx, padX, padY, boxWidth, boxHeight, 14);
      ctx.clip();
      ctx.fillStyle = palette.main;
      ctx.fillRect(padX, padY, boxWidth, 13);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(padX, padY, boxWidth, 4);
      ctx.restore();

      // Box border
      drawRoundedRectPath(ctx, padX, padY, boxWidth, boxHeight, 14);
      ctx.strokeStyle = palette.boxBorder;
      ctx.lineWidth = 2;
      ctx.stroke();

      // 3 circular sockets baked into the box frame
      const refRect = getTargetBoxRect(0);
      for (let h = 0; h < BOX_CAPACITY; h++) {
        const hole = getTargetBoxHolePos(0, h);
        const hx = padX + (hole.x - refRect.x);
        const hy = padY + (hole.y - refRect.y);
        ctx.beginPath();
        ctx.arc(hx, hy, 12.2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(10, 14, 18, 0.72)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      this.boxSprites.set(color, {
        canvas,
        padX,
        padY,
        logicalWidth: logicalW,
        logicalHeight: logicalH,
      });
    }
  }

  private buildPlankSprites(engine: UnboltGameEngine, dpr: number): void {
    this.plankSprites.clear();

    for (let i = 0; i < engine.planks.length; i++) {
      const plank = engine.planks[i];
      const style = LAYER_STYLES[plank.layer] ?? LAYER_STYLES[0];
      const bounds = getLocalPlankHalfExtents(plank);
      const bodyPad = 6;
      const halfW = Math.ceil(bounds.halfW + bodyPad);
      const halfH = Math.ceil(bounds.halfH + bodyPad);

      // 1. Body sprite (translucent fill + bevel highlight + border + punched bolt holes)
      const bodyOff = createOffscreenCanvas(halfW * 2, halfH * 2, dpr);
      const bctx = bodyOff.ctx;
      bctx.translate(halfW, halfH);

      bctx.save();
      bctx.globalAlpha = style.alpha;
      traceLocalPlankShape(bctx, plank);
      bctx.fillStyle = style.fill;
      bctx.fill();
      bctx.restore();

      // Clipped inner top-bevel highlight (baked ONCE, never per-frame!)
      bctx.save();
      traceLocalPlankShape(bctx, plank);
      bctx.clip();
      bctx.strokeStyle = style.highlight;
      bctx.lineWidth = 3;
      traceLocalPlankShape(bctx, plank);
      bctx.stroke();
      bctx.restore();

      // Outer crisp border
      traceLocalPlankShape(bctx, plank);
      bctx.strokeStyle = style.stroke;
      bctx.lineWidth = 2;
      bctx.stroke();

      // Punched bolt holes baked in unrotated local coordinates
      const invCos = Math.cos(-plank.initialAngle);
      const invSin = Math.sin(-plank.initialAngle);
      for (let h = 0; h < plank.holes.length; h++) {
        const hole = plank.holes[h];
        const lx = hole.initialOffsetX * invCos - hole.initialOffsetY * invSin;
        const ly = hole.initialOffsetX * invSin + hole.initialOffsetY * invCos;
        bctx.beginPath();
        bctx.arc(lx, ly, 8.2, 0, Math.PI * 2);
        bctx.fillStyle = 'rgba(15, 20, 26, 0.72)';
        bctx.fill();
        bctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        bctx.lineWidth = 1.4;
        bctx.stroke();
      }

      // 2. Soft blurred shadow silhouette sprite (drawn offset by +shadowOffsetY in world space!)
      const shadowPad = Math.ceil(style.shadowBlur * 1.5 + 8);
      const shadowHalfW = Math.ceil(bounds.halfW + shadowPad);
      const shadowHalfH = Math.ceil(bounds.halfH + shadowPad);
      const shadowOff = createOffscreenCanvas(shadowHalfW * 2, shadowHalfH * 2, dpr);
      const sctx = shadowOff.ctx;
      sctx.translate(shadowHalfW, shadowHalfH);
      sctx.shadowColor = 'rgba(8, 12, 18, 0.44)';
      sctx.shadowBlur = style.shadowBlur;
      sctx.shadowOffsetX = 0;
      sctx.shadowOffsetY = 0;
      traceLocalPlankShape(sctx, plank);
      sctx.fillStyle = 'rgba(8, 12, 18, 0.24)';
      sctx.fill();

      this.plankSprites.set(plank.id, {
        bodyCanvas: bodyOff.canvas,
        shadowCanvas: shadowOff.canvas,
        halfW,
        halfH,
        shadowHalfW,
        shadowHalfH,
      });
    }
  }

  public render(
    ctx: CanvasRenderingContext2D,
    engine: UnboltGameEngine,
    options: RenderOptions
  ): void {
    this.ensureCaches(engine, options.dpr);

    // 1. Blit pre-rendered static backdrop (background + box bays + pegboard + 247 dots)
    if (this.backdropCanvas) {
      ctx.drawImage(this.backdropCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    }

    // 2. Top header info
    this.drawHeaderText(ctx, engine);

    // 3. Target Boxes + queue strip
    this.drawTargetBoxes(ctx, engine);
    this.drawQueueStrip(ctx, engine);

    // 4. Neutral Buffer Tray
    this.drawBufferTray(ctx, engine);

    // 5. Playfield (single viewport clip)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, LAYOUT.board.y - 6, LOGICAL_WIDTH, LOGICAL_HEIGHT - LAYOUT.board.y + 6);
    ctx.clip();

    // Render pre-bucketed planks and screws strictly from Layer 0 -> Layer 3 (ZERO allocations)
    for (let layer = 0; layer <= 3; layer++) {
      const layerPlanks = engine.planksByLayer[layer];
      for (let i = 0; i < layerPlanks.length; i++) {
        this.drawPlank(ctx, layerPlanks[i], options.debugOverlay);
      }

      const layerScrews = engine.screwsByLayer[layer];
      for (let i = 0; i < layerScrews.length; i++) {
        this.drawBoardScrew(ctx, layerScrews[i], options.debugOverlay);
      }
    }

    // Blocked pulse rings drawn on top of all planks for clarity
    for (let layer = 0; layer <= 3; layer++) {
      const layerScrews = engine.screwsByLayer[layer];
      for (let i = 0; i < layerScrews.length; i++) {
        const screw = layerScrews[i];
        if (screw.blockedPulseTimer > 0) {
          drawBlockedOverlay(ctx, screw);
        }
      }
    }

    ctx.restore(); // end playfield clip

    // 6. Flying screws
    this.drawFlyingScrews(ctx, engine);

    // 7. Pooled particles
    this.drawParticles(ctx, engine);

    // 8. Optional debug micro-profiler footer
    if (options.debugOverlay) {
      this.drawDebugFooter(ctx, engine, options.perfStats);
    }
  }

  private drawHeaderText(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    ctx.fillStyle = '#f5f1e8';
    ctx.font = '800 17px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('UNBOLT', 18, 22);

    ctx.fillStyle = '#8b99a8';
    ctx.font = '600 11px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(
      `${engine.level.name}  •  ${engine.activeScrewCount}/${engine.totalScrews} bolts`,
      18,
      40
    );
  }

  private drawTargetBoxes(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    for (let i = 0; i < ACTIVE_BOX_COUNT; i++) {
      const rect = getTargetBoxRect(i);
      const box = engine.activeBoxes[i];

      if (!box) {
        // Completed bay subtle checkmark
        ctx.save();
        ctx.strokeStyle = 'rgba(94, 230, 160, 0.35)';
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const cx = rect.x + rect.width * 0.5;
        const cy = rect.y + rect.height * 0.5;
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy + 1);
        ctx.lineTo(cx - 3, cy + 8);
        ctx.lineTo(cx + 11, cy - 8);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      this.drawSingleTargetBox(ctx, box, rect);
    }
  }

  private drawSingleTargetBox(
    ctx: CanvasRenderingContext2D,
    box: TargetBoxState,
    rect: { x: number; y: number; width: number; height: number }
  ): void {
    const sprite = this.boxSprites.get(box.color);
    if (!sprite) return;

    const isAnimating = box.state !== 'active';
    if (isAnimating) {
      const cx = rect.x + rect.width * 0.5;
      const cy = rect.y + rect.height * 0.5;
      let offsetY = 0;
      let scale = 1;
      let alpha = 1;

      if (box.state === 'entering') {
        const t = easeOutBack(box.animProgress);
        offsetY = (1 - t) * -36;
        scale = 0.85 + 0.15 * Math.min(1, t);
        alpha = Math.min(1, box.animProgress * 2.2);
      } else if (box.state === 'clearing') {
        const t = easeOutCubic(box.animProgress);
        scale = t < 0.35 ? 1 + (t / 0.35) * 0.08 : 1.08 - ((t - 0.35) / 0.65) * 0.28;
        offsetY = t > 0.35 ? -((t - 0.35) / 0.65) * 28 : 0;
        alpha = t > 0.35 ? 1 - (t - 0.35) / 0.65 : 1;
      }

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.translate(cx, cy + offsetY);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
    }

    ctx.drawImage(
      sprite.canvas,
      rect.x - sprite.padX,
      rect.y - sprite.padY,
      sprite.logicalWidth,
      sprite.logicalHeight
    );

    const boxScrewScale = 11.2 / SCREW_RADIUS;
    for (let h = 0; h < BOX_CAPACITY; h++) {
      const filledColor = box.slots[h];
      if (filledColor) {
        const hole = getTargetBoxHolePos(box.slotIndex, h);
        this.blitScrew(ctx, hole.x, hole.y, filledColor, false, boxScrewScale, 0);
      }
    }

    if (isAnimating) {
      ctx.restore();
    }
  }

  private drawQueueStrip(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    const y = LAYOUT.queueStrip.y + LAYOUT.queueStrip.height * 0.5;
    ctx.textBaseline = 'middle';
    ctx.font = '700 9.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = '#7e8d9c';
    ctx.textAlign = 'left';
    const label =
      engine.boxQueue.length > 0
        ? `NEXT BOXES (${engine.boxQueue.length})`
        : 'QUEUE CLEARED';
    ctx.fillText(label, 26, y);

    let pillX = 128;
    for (let i = 0; i < engine.boxQueue.length; i++) {
      const palette = SCREW_COLORS[engine.boxQueue[i]];
      drawRoundedRectPath(ctx, pillX, y - 5, 20, 10, 5);
      ctx.fillStyle = palette.main;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
      pillX += 26;
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#9aa8b6';
    ctx.fillText(`BOXES ${engine.boxesCompleted}/${engine.totalBoxes}`, 374, y);
  }

  private drawBufferTray(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    const tray = LAYOUT.bufferTray;
    const shakeX =
      engine.bufferTrayShakeTimer > 0
        ? Math.sin(engine.bufferTrayShakeTimer * 56) *
          5 *
          (engine.bufferTrayShakeTimer / 0.36)
        : 0;

    if (shakeX !== 0) {
      ctx.save();
      ctx.translate(shakeX, 0);
    }

    if (this.bufferTrayCanvas) {
      ctx.drawImage(
        this.bufferTrayCanvas,
        tray.x - 2,
        tray.y - 2,
        tray.width + 4,
        tray.height + 4
      );
    }

    if (engine.bufferFullWarning) {
      const warnPulse = 0.55 + 0.45 * Math.sin(engine.timeSec * 8);
      drawRoundedRectPath(ctx, tray.x, tray.y, tray.width, tray.height, 16);
      ctx.strokeStyle = `rgba(232, 72, 85, ${0.55 + warnPulse * 0.45})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    for (let i = 0; i < BUFFER_SLOT_COUNT; i++) {
      const slot = engine.bufferSlots[i];
      if (slot.color) {
        const pos = getBufferHolePos(i);
        this.blitScrew(ctx, pos.x, pos.y, slot.color, false, 1, 0);
      }
    }

    if (shakeX !== 0) {
      ctx.restore();
    }
  }

  private drawPlank(
    ctx: CanvasRenderingContext2D,
    plank: PlankState,
    debugOverlay: boolean
  ): void {
    const sprite = this.plankSprites.get(plank.id);
    if (!sprite) return;
    const style = LAYER_STYLES[plank.layer] ?? LAYER_STYLES[0];
    const { x, y } = plank.body.position;
    const angle = plank.body.angle;

    // 1. Pre-baked drop shadow shifted straight down (+shadowOffsetY) in world space
    ctx.save();
    ctx.translate(x, y + style.shadowOffsetY);
    if (angle !== 0) ctx.rotate(angle);
    ctx.drawImage(
      sprite.shadowCanvas,
      -sprite.shadowHalfW,
      -sprite.shadowHalfH,
      sprite.shadowHalfW * 2,
      sprite.shadowHalfH * 2
    );
    ctx.restore();

    // 2. Pre-baked plank body + bevel + border + punched bolt holes
    ctx.save();
    ctx.translate(x, y);
    if (angle !== 0) ctx.rotate(angle);
    ctx.drawImage(
      sprite.bodyCanvas,
      -sprite.halfW,
      -sprite.halfH,
      sprite.halfW * 2,
      sprite.halfH * 2
    );

    // Blocked-tap flash border (only active for 0.28s when tapping an occluded screw)
    if (plank.highlightTimer > 0) {
      const flash = plank.highlightTimer / 0.28;
      traceLocalPlankShape(ctx, plank);
      ctx.strokeStyle = `rgba(255, 224, 130, ${0.45 + flash * 0.55})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();

    // Optional debug badge
    if (debugOverlay) {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = 'rgba(14, 18, 24, 0.78)';
      drawRoundedRectPath(ctx, -20, -10, 40, 20, 6);
      ctx.fill();
      ctx.fillStyle = style.badgeColor;
      ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`L${plank.layer} (${plank.activeScrewIds.length})`, 0, 0.5);
      ctx.restore();
    }
  }

  private drawBoardScrew(
    ctx: CanvasRenderingContext2D,
    screw: ScrewState,
    debugOverlay: boolean
  ): void {
    const shakeX =
      screw.shakeTimer > 0
        ? Math.sin(screw.shakeTimer * 62) * 4.5 * (screw.shakeTimer / 0.34)
        : 0;

    if (debugOverlay) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(screw.x, screw.y, SCREW_HIT_RADIUS, 0, Math.PI * 2);
      ctx.strokeStyle = screw.occluded
        ? 'rgba(232, 72, 85, 0.45)'
        : 'rgba(94, 230, 160, 0.38)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }

    this.blitScrew(ctx, screw.x + shakeX, screw.y, screw.color, screw.occluded, 1, 0);
  }

  private drawFlyingScrews(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    for (let i = 0; i < engine.flyingScrews.length; i++) {
      const fly = engine.flyingScrews[i];
      if (fly.delay > 0) continue;
      const rawT = Math.min(1, fly.elapsed / fly.duration);
      const t = easeOutCubic(rawT);
      const inv = 1 - t;

      const x = inv * inv * fly.fromX + 2 * inv * t * fly.controlX + t * t * fly.toX;
      const y = inv * inv * fly.fromY + 2 * inv * t * fly.controlY + t * t * fly.toY;
      const liftScale = 1 + Math.sin(rawT * Math.PI) * 0.24;
      const spin = rawT * Math.PI * 2.5;

      this.blitScrew(ctx, x, y, fly.color, false, liftScale, spin);
    }
  }

  private blitScrew(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    color: ScrewColor,
    dimmed: boolean,
    scale: number,
    rotation: number
  ): void {
    const pair = this.screwSprites.get(color);
    if (!pair) return;
    const img = dimmed ? pair.dimmed : pair.normal;
    const size = pair.logicalSize * scale;
    const half = size * 0.5;

    if (rotation === 0) {
      ctx.drawImage(img, x - half, y - half, size, size);
      return;
    }

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.drawImage(img, -half, -half, size, size);
    ctx.restore();
  }

  private drawParticles(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
    const count = engine.activeParticleCount;
    if (count === 0) return;

    ctx.save();
    for (let i = 0; i < count; i++) {
      const p = engine.particles[i];
      const alpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawDebugFooter(
    ctx: CanvasRenderingContext2D,
    engine: UnboltGameEngine,
    perfStats?: PerfStats
  ): void {
    ctx.save();
    ctx.fillStyle = 'rgba(12, 16, 22, 0.86)';
    drawRoundedRectPath(ctx, 12, LOGICAL_HEIGHT - 44, LOGICAL_WIDTH - 24, 34, 8);
    ctx.fill();

    ctx.fillStyle = '#d9e3ee';
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `Planks: ${engine.activePlankCount} | Occluded: ${engine.occludedScrewCount} | HitR: ${SCREW_HIT_RADIUS}px | Masks: 1<<L`,
      LOGICAL_WIDTH / 2,
      LOGICAL_HEIGHT - 33
    );

    if (perfStats) {
      const mode = perfStats.idle ? 'IDLE (0%)' : `${perfStats.fps} FPS`;
      ctx.fillStyle = perfStats.idle ? '#64df9f' : '#ffd57a';
      ctx.fillText(
        `${mode} | step ${perfStats.stepMs.toFixed(2)}ms | draw ${perfStats.renderMs.toFixed(2)}ms | DPR ${this.cachedDpr}x`,
        LOGICAL_WIDTH / 2,
        LOGICAL_HEIGHT - 19
      );
    }
    ctx.restore();
  }
}

function getLocalPlankHalfExtents(plank: PlankState): { halfW: number; halfH: number } {
  const { shape } = plank;
  if (shape.kind === 'rect') {
    return { halfW: shape.width * 0.5, halfH: shape.height * 0.5 };
  }
  if (shape.kind === 'circle') {
    return { halfW: shape.radius, halfH: shape.radius };
  }
  const verts = plank.localVertices ?? shape.vertices;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < verts.length; i++) {
    const ax = Math.abs(verts[i].x);
    const ay = Math.abs(verts[i].y);
    if (ax > maxX) maxX = ax;
    if (ay > maxY) maxY = ay;
  }
  return { halfW: maxX, halfH: maxY };
}

function traceLocalPlankShape(ctx: CanvasRenderingContext2D, plank: PlankState): void {
  const { shape } = plank;
  if (shape.kind === 'rect') {
    drawRoundedRectPath(
      ctx,
      -shape.width * 0.5,
      -shape.height * 0.5,
      shape.width,
      shape.height,
      shape.chamfer ?? 6
    );
    return;
  }
  if (shape.kind === 'circle') {
    ctx.beginPath();
    ctx.arc(0, 0, shape.radius, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  const verts = plank.localVertices ?? shape.vertices;
  ctx.beginPath();
  if (verts.length > 0) {
    ctx.moveTo(verts[0].x, verts[0].y);
    for (let i = 1; i < verts.length; i++) {
      ctx.lineTo(verts[i].x, verts[i].y);
    }
    ctx.closePath();
  }
}

function drawBlockedOverlay(ctx: CanvasRenderingContext2D, screw: ScrewState): void {
  const progress = 1 - screw.blockedPulseTimer / 0.45;
  const radius = SCREW_RADIUS + 3 + progress * 14;
  const alpha = Math.max(0, 1 - progress);

  ctx.save();
  ctx.beginPath();
  ctx.arc(screw.x, screw.y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(255, 110, 106, ${alpha * 0.9})`;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.restore();
}

function bakeScrewGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: ScrewColor,
  dimmed: boolean
): void {
  const palette = SCREW_COLORS[color];

  ctx.save();
  ctx.translate(x, y);
  if (dimmed) {
    ctx.globalAlpha = 0.72;
  }

  // Ground shadow under bolt head
  ctx.beginPath();
  ctx.arc(0, 2, radius + 0.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
  ctx.fill();

  // Outer machined steel washer rim
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = palette.dark;
  ctx.fill();

  // Main anodized cap with radial metallic sheen
  const capGrad = ctx.createRadialGradient(
    -radius * 0.32,
    -radius * 0.32,
    radius * 0.12,
    0,
    0,
    radius * 0.95
  );
  capGrad.addColorStop(0, palette.light);
  capGrad.addColorStop(0.58, palette.main);
  capGrad.addColorStop(1, palette.dark);

  ctx.beginPath();
  ctx.arc(0, 0, radius - 1.6, 0, Math.PI * 2);
  ctx.fillStyle = capGrad;
  ctx.fill();

  // Crisp highlight rim
  ctx.beginPath();
  ctx.arc(0, 0, radius - 1.6, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  drawDriveSlot(ctx, palette.drive, radius * 0.48);

  ctx.restore();
}

function drawDriveSlot(
  ctx: CanvasRenderingContext2D,
  drive: DriveStyle,
  r: number
): void {
  ctx.save();
  ctx.fillStyle = 'rgba(18, 22, 28, 0.62)';
  ctx.strokeStyle = 'rgba(18, 22, 28, 0.68)';
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (drive) {
    case 'phillips': {
      ctx.beginPath();
      ctx.moveTo(-r, 0);
      ctx.lineTo(r, 0);
      ctx.moveTo(0, -r);
      ctx.lineTo(0, r);
      ctx.stroke();
      break;
    }
    case 'slot': {
      ctx.beginPath();
      ctx.moveTo(-r * 1.1, 0);
      ctx.lineTo(r * 1.1, 0);
      ctx.stroke();
      break;
    }
    case 'hex': {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        const px = Math.cos(a) * r * 0.92;
        const py = Math.sin(a) * r * 0.92;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'tri': {
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = (Math.PI * 2 * i) / 3 - Math.PI / 2;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'square': {
      const s = r * 0.72;
      ctx.fillRect(-s, -s, s * 2, s * 2);
      break;
    }
    case 'star': {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (Math.PI * i) / 5 - Math.PI / 2;
        const dist = i % 2 === 0 ? r * 1.05 : r * 0.46;
        const px = Math.cos(a) * dist;
        const py = Math.sin(a) * dist;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
  }

  ctx.restore();
}
