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

export interface RenderOptions {
  debugOverlay: boolean;
}

export function renderGame(
  ctx: CanvasRenderingContext2D,
  engine: UnboltGameEngine,
  options: RenderOptions
): void {
  ctx.save();

  // 1. Workshop background
  drawBackground(ctx);

  // 2. Top header info (left side; right side holds React buttons)
  drawHeaderText(ctx, engine);

  // 3. Target Boxes (4 active color-coded trays) + queue preview
  drawTargetBoxes(ctx, engine);
  drawQueueStrip(ctx, engine);

  // 4. Neutral Buffer Tray (5 holes)
  drawBufferTray(ctx, engine);

  // 5. Recessed Pegboard Playfield
  drawPlayfieldBoard(ctx);

  // Clip falling planks cleanly inside the viewport (allow falling smoothly out of bottom)
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, LAYOUT.board.y - 6, LOGICAL_WIDTH, LOGICAL_HEIGHT - LAYOUT.board.y + 6);
  ctx.clip();

  // 6. Render planks and screws strictly from Layer 0 (bottom) to Layer 3 (top)
  for (let layer = 0; layer <= 3; layer++) {
    const layerPlanks = engine.planks.filter((p) => !p.removed && p.layer === layer);
    for (const plank of layerPlanks) {
      drawPlank(ctx, engine, plank, options.debugOverlay);
    }

    const layerScrews = engine.screws.filter((s) => !s.removed && s.layer === layer);
    for (const screw of layerScrews) {
      const occluded = engine.isScrewOccluded(screw);
      drawBoardScrew(ctx, screw, occluded, options.debugOverlay);
    }
  }

  // Re-draw blocked feedback rings on top of all planks so occluded tap feedback is crystal clear!
  for (const screw of engine.screws) {
    if (!screw.removed && screw.blockedPulseTimer > 0) {
      drawBlockedOverlay(ctx, screw);
    }
  }

  ctx.restore(); // end playfield clip

  // 7. Flying screws (rendered above board, buffer, and boxes)
  drawFlyingScrews(ctx, engine);

  // 8. Celebration / spark particles
  drawParticles(ctx, engine);

  // 9. Optional debug legend
  if (options.debugOverlay) {
    drawDebugFooter(ctx, engine);
  }

  ctx.restore();
}

function drawBackground(ctx: CanvasRenderingContext2D): void {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
  bgGrad.addColorStop(0, '#232b34');
  bgGrad.addColorStop(0.32, '#1d242c');
  bgGrad.addColorStop(1, '#181e25');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
}

function drawHeaderText(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  const screwsLeft = engine.screws.filter((s) => !s.removed).length;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  ctx.fillStyle = '#f5f1e8';
  ctx.font = '800 17px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('UNBOLT', 18, 22);

  ctx.fillStyle = '#8b99a8';
  ctx.font = '600 11px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(
    `${engine.level.name}  •  ${screwsLeft}/${engine.totalScrews} bolts`,
    18,
    40
  );
  ctx.restore();
}

function drawTargetBoxes(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  for (let i = 0; i < ACTIVE_BOX_COUNT; i++) {
    const rect = getTargetBoxRect(i);
    const box = engine.activeBoxes[i];

    // Recessed empty bay behind each box
    drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 14);
    ctx.fillStyle = 'rgba(11, 15, 20, 0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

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

    drawSingleTargetBox(ctx, box, rect);
  }
}

function drawSingleTargetBox(
  ctx: CanvasRenderingContext2D,
  box: TargetBoxState,
  rect: { x: number; y: number; width: number; height: number }
): void {
  const palette = SCREW_COLORS[box.color];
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

  // Box shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 4;
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 14);
  ctx.fillStyle = palette.boxBg;
  ctx.fill();
  ctx.restore();

  // Colored top header lip on box
  ctx.save();
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 14);
  ctx.clip();
  ctx.fillStyle = palette.main;
  ctx.fillRect(rect.x, rect.y, rect.width, 13);
  // Specular strip on header lip
  ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.fillRect(rect.x, rect.y, rect.width, 4);
  ctx.restore();

  // Box border
  drawRoundedRectPath(ctx, rect.x, rect.y, rect.width, rect.height, 14);
  ctx.strokeStyle = palette.boxBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // 3 circular sockets inside the box
  for (let h = 0; h < BOX_CAPACITY; h++) {
    const hole = getTargetBoxHolePos(box.slotIndex, h);
    ctx.beginPath();
    ctx.arc(hole.x, hole.y, 12.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 14, 18, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    const filledColor = box.slots[h];
    if (filledColor) {
      drawScrewGlyph(ctx, hole.x, hole.y, 11.2, filledColor, 0, false);
    }
  }

  ctx.restore();
}

function drawQueueStrip(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  const y = LAYOUT.queueStrip.y + LAYOUT.queueStrip.height * 0.5;
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.font = '700 9.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillStyle = '#7e8d9c';
  ctx.textAlign = 'left';
  const label =
    engine.boxQueue.length > 0
      ? `NEXT BOXES (${engine.boxQueue.length})`
      : 'QUEUE CLEARED';
  ctx.fillText(label, 26, y);

  // Small color-coded pills showing upcoming boxes in order
  let pillX = 128;
  for (let i = 0; i < engine.boxQueue.length; i++) {
    const color = engine.boxQueue[i];
    const palette = SCREW_COLORS[color];
    drawRoundedRectPath(ctx, pillX, y - 5, 20, 10, 5);
    ctx.fillStyle = palette.main;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    pillX += 26;
  }

  // Right side: boxes progress
  ctx.textAlign = 'right';
  ctx.fillStyle = '#9aa8b6';
  ctx.fillText(`BOXES ${engine.boxesCompleted}/${engine.totalBoxes}`, 374, y);
  ctx.restore();
}

function drawBufferTray(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  const tray = LAYOUT.bufferTray;
  const shakeX =
    engine.bufferTrayShakeTimer > 0
      ? Math.sin(engine.bufferTrayShakeTimer * 56) *
        5 *
        (engine.bufferTrayShakeTimer / 0.36)
      : 0;

  ctx.save();
  ctx.translate(shakeX, 0);

  // Machined metal/slate buffer rail
  drawRoundedRectPath(ctx, tray.x, tray.y, tray.width, tray.height, 16);
  const railGrad = ctx.createLinearGradient(tray.x, tray.y, tray.x, tray.y + tray.height);
  railGrad.addColorStop(0, '#2a333e');
  railGrad.addColorStop(1, '#1e252d');
  ctx.fillStyle = railGrad;
  ctx.fill();

  const warnPulse = engine.bufferFullWarning
    ? 0.55 + 0.45 * Math.sin(engine.timeSec * 8)
    : 0;
  ctx.strokeStyle = engine.bufferFullWarning
    ? `rgba(232, 72, 85, ${0.55 + warnPulse * 0.45})`
    : 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = engine.bufferFullWarning ? 2 : 1.5;
  ctx.stroke();

  // 5 neutral buffer holes
  for (let i = 0; i < BUFFER_SLOT_COUNT; i++) {
    const pos = getBufferHolePos(i);
    const slot = engine.bufferSlots[i];

    // Recessed hole socket
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, tray.holeRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#12171d';
    ctx.fill();

    // Inner metallic bevel
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, tray.holeRadius - 1, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Screw sitting in buffer hole
    if (slot.color) {
      drawScrewGlyph(ctx, pos.x, pos.y, SCREW_RADIUS, slot.color, 0, false);
    }
  }

  ctx.restore();
}

function drawPlayfieldBoard(ctx: CanvasRenderingContext2D): void {
  const b = LAYOUT.board;

  // Recessed warm matte pegboard surface
  drawRoundedRectPath(ctx, b.x, b.y, b.width, b.height, b.cornerRadius);
  const boardGrad = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.height);
  boardGrad.addColorStop(0, '#2c3540');
  boardGrad.addColorStop(1, '#232b34');
  ctx.fillStyle = boardGrad;
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Subtle workshop pegboard dot texture
  ctx.save();
  drawRoundedRectPath(ctx, b.x + 2, b.y + 2, b.width - 4, b.height - 4, b.cornerRadius - 2);
  ctx.clip();
  ctx.fillStyle = 'rgba(13, 17, 23, 0.36)';
  const step = 28;
  for (let x = b.x + 22; x < b.x + b.width - 14; x += step) {
    for (let y = b.y + 22; y < b.y + b.height - 14; y += step) {
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawPlank(
  ctx: CanvasRenderingContext2D,
  engine: UnboltGameEngine,
  plank: PlankState,
  debugOverlay: boolean
): void {
  const style = LAYER_STYLES[plank.layer] ?? LAYER_STYLES[0];
  const { body } = plank;

  ctx.save();

  // Elevation shadow scaled by z-layer
  ctx.shadowColor = 'rgba(8, 12, 18, 0.48)';
  ctx.shadowBlur = style.shadowBlur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = style.shadowOffsetY;

  ctx.globalAlpha = style.alpha;
  tracePlankShape(ctx, plank);
  ctx.fillStyle = style.fill;
  ctx.fill();

  // Reset shadow for crisp strokes and inner highlights
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Inner top-bevel highlight
  ctx.save();
  tracePlankShape(ctx, plank);
  ctx.clip();
  ctx.strokeStyle = style.highlight;
  ctx.lineWidth = 3;
  tracePlankShape(ctx, plank);
  ctx.stroke();
  ctx.restore();

  // Outer crisp border (flashes warm amber briefly if it blocked a tap!)
  tracePlankShape(ctx, plank);
  if (plank.highlightTimer > 0) {
    const flash = plank.highlightTimer / 0.28;
    ctx.strokeStyle = `rgba(255, 224, 130, ${0.45 + flash * 0.55})`;
    ctx.lineWidth = 3;
  } else {
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 2;
  }
  ctx.globalAlpha = 1;
  ctx.stroke();

  // Draw punched bolt holes (empty holes rotate dynamically with the plank!)
  for (const hole of plank.holes) {
    const pos = engine.getHoleWorldPosition(plank, hole);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 8.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 20, 26, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Subtle corner layer indicator pip on debug mode
  if (debugOverlay) {
    ctx.save();
    ctx.translate(body.position.x, body.position.y);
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

  ctx.restore();
}

function tracePlankShape(ctx: CanvasRenderingContext2D, plank: PlankState): void {
  const { body, shape } = plank;

  if (shape.kind === 'rect') {
    ctx.save();
    ctx.translate(body.position.x, body.position.y);
    ctx.rotate(body.angle);
    drawRoundedRectPath(
      ctx,
      -shape.width / 2,
      -shape.height / 2,
      shape.width,
      shape.height,
      shape.chamfer ?? 6
    );
    ctx.restore();
    return;
  }

  if (shape.kind === 'circle') {
    ctx.beginPath();
    ctx.arc(body.position.x, body.position.y, shape.radius, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }

  // Convex polygon: draw exact Matter.js body vertices for 1:1 physics fidelity
  const verts = body.vertices;
  ctx.beginPath();
  if (verts.length > 0) {
    ctx.moveTo(verts[0].x, verts[0].y);
    for (let i = 1; i < verts.length; i++) {
      ctx.lineTo(verts[i].x, verts[i].y);
    }
    ctx.closePath();
  }
}

function drawBoardScrew(
  ctx: CanvasRenderingContext2D,
  screw: ScrewState,
  occluded: boolean,
  debugOverlay: boolean
): void {
  const shakeX =
    screw.shakeTimer > 0
      ? Math.sin(screw.shakeTimer * 62) * 4.5 * (screw.shakeTimer / 0.34)
      : 0;
  const x = screw.x + shakeX;
  const y = screw.y;

  // Optional debug hitbox ring
  if (debugOverlay) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(screw.x, screw.y, SCREW_HIT_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = occluded
      ? 'rgba(232, 72, 85, 0.45)'
      : 'rgba(94, 230, 160, 0.38)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  }

  drawScrewGlyph(ctx, x, y, SCREW_RADIUS, screw.color, 0, occluded);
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

function drawScrewGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: ScrewColor,
  rotation: number,
  dimmed: boolean
): void {
  const palette = SCREW_COLORS[color];

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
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

  // Distinct geometric drive slot per color (double visual encoding!)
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

function drawFlyingScrews(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  for (const fly of engine.flyingScrews) {
    if (fly.delay > 0) continue;
    const rawT = Math.min(1, fly.elapsed / fly.duration);
    const t = easeOutCubic(rawT);
    const inv = 1 - t;

    const x = inv * inv * fly.fromX + 2 * inv * t * fly.controlX + t * t * fly.toX;
    const y = inv * inv * fly.fromY + 2 * inv * t * fly.controlY + t * t * fly.toY;
    const liftScale = 1 + Math.sin(rawT * Math.PI) * 0.24;
    const spin = rawT * Math.PI * 2.5;

    drawScrewGlyph(ctx, x, y, SCREW_RADIUS * liftScale, fly.color, spin, false);
  }
}

function drawParticles(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  for (const p of engine.particles) {
    const alpha = Math.max(0, 1 - p.life / p.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawDebugFooter(ctx: CanvasRenderingContext2D, engine: UnboltGameEngine): void {
  const activePlanks = engine.planks.filter((p) => !p.removed).length;
  const occludedCount = engine.screws.filter(
    (s) => !s.removed && engine.isScrewOccluded(s)
  ).length;

  ctx.save();
  ctx.fillStyle = 'rgba(12, 16, 22, 0.84)';
  drawRoundedRectPath(ctx, 16, LOGICAL_HEIGHT - 36, LOGICAL_WIDTH - 32, 26, 8);
  ctx.fill();
  ctx.fillStyle = '#d9e3ee';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    `DEBUG | Planks: ${activePlanks} | Occluded: ${occludedCount} | HitR: ${SCREW_HIT_RADIUS}px | Masks: 1<<L`,
    LOGICAL_WIDTH / 2,
    LOGICAL_HEIGHT - 23
  );
  ctx.restore();
}
