import { useCallback, useEffect, useRef, useState } from 'react';
import { UnboltGameEngine } from './game/engine';
import { SANDBOX_LEVEL } from './game/levels';
import { GameRenderer, type PerfStats } from './game/renderer';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type GameSnapshot,
} from './game/types';

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<UnboltGameEngine | null>(null);
  const debugRef = useRef<boolean>(false);
  const wakeLoopRef = useRef<(() => void) | null>(null);

  const [debugOverlay, setDebugOverlay] = useState(false);
  const [muted, setMuted] = useState(false);
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => {
    const totalScrews = SANDBOX_LEVEL.planks.reduce(
      (sum, plank) => sum + plank.screws.length,
      0
    );
    return {
      levelName: SANDBOX_LEVEL.name,
      status: 'playing',
      screwsRemaining: totalScrews,
      totalScrews,
      planksRemaining: SANDBOX_LEVEL.planks.length,
      totalPlanks: SANDBOX_LEVEL.planks.length,
      boxesCompleted: 0,
      totalBoxes: SANDBOX_LEVEL.boxQueue.length,
      bufferUsed: 0,
      bufferFullWarning: false,
      moves: 0,
      lastEventMessage: null,
    };
  });

  useEffect(() => {
    debugRef.current = debugOverlay;
    engineRef.current?.markDirty();
    wakeLoopRef.current?.();
  }, [debugOverlay]);

  useEffect(() => {
    const engine = new UnboltGameEngine(SANDBOX_LEVEL, {
      onSnapshotChange: (next) => {
        setSnapshot(next);
      },
    });
    engineRef.current = engine;

    const canvas = canvasRef.current;
    if (!canvas) return;

    // Cache opaque 2D context once so mobile compositors skip canvas alpha blending
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const renderer = new GameRenderer();
    let currentDpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;
    let lastTime = performance.now();
    let isDisposed = false;

    const perfStats: PerfStats = {
      fps: 60,
      stepMs: 0,
      renderMs: 0,
      idle: false,
    };

    const drawFrame = (now: number) => {
      rafId = 0;
      if (isDisposed || document.hidden) return;

      const dtSec = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const isIdleBefore = engine.isIdle();
      const wasDirty = engine.consumeDirtyRender();

      if (isIdleBefore && !wasDirty) {
        // Truly idle: stop scheduling RAF until next input, resize, or state change
        perfStats.idle = true;
        return;
      }

      const t0 = performance.now();
      if (!isIdleBefore) {
        engine.step(dtSec);
      }
      const t1 = performance.now();

      const nowIdle = engine.isIdle();
      perfStats.idle = nowIdle;

      const scaleX = canvas.width / LOGICAL_WIDTH;
      const scaleY = canvas.height / LOGICAL_HEIGHT;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      renderer.render(ctx, engine, {
        debugOverlay: debugRef.current,
        dpr: currentDpr,
        perfStats,
      });
      const t2 = performance.now();

      const instStep = t1 - t0;
      const instRender = t2 - t1;
      perfStats.stepMs = perfStats.stepMs === 0 ? instStep : perfStats.stepMs * 0.85 + instStep * 0.15;
      perfStats.renderMs =
        perfStats.renderMs === 0 ? instRender : perfStats.renderMs * 0.85 + instRender * 0.15;
      if (dtSec > 0.001) {
        const instFps = Math.min(120, Math.round(1 / dtSec));
        perfStats.fps = Math.round(perfStats.fps * 0.85 + instFps * 0.15);
      }

      if (!nowIdle) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    const wakeLoop = () => {
      if (isDisposed || document.hidden) return;
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(drawFrame);
      }
    };
    wakeLoopRef.current = wakeLoop;

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      // Cap DPR at 2x to cut mobile GPU fill-rate by ~55% on 3x screens
      currentDpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * currentDpr);
      const targetH = Math.round(rect.height * currentDpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      engine.markDirty();
      wakeLoop();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        engine.markDirty();
        wakeLoop();
      }
    };

    resizeCanvas();
    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas);
    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Prevent pull-to-refresh / pinch-zoom gestures on mobile browsers
    const preventTouchDefault = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };
    canvas.addEventListener('touchmove', preventTouchDefault, { passive: false });

    wakeLoop();

    return () => {
      isDisposed = true;
      wakeLoopRef.current = null;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', resizeCanvas);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      canvas.removeEventListener('touchmove', preventTouchDefault);
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const canvas = canvasRef.current;
      const engine = engineRef.current;
      if (!canvas || !engine) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const logicalX = ((e.clientX - rect.left) / rect.width) * LOGICAL_WIDTH;
      const logicalY = ((e.clientY - rect.top) / rect.height) * LOGICAL_HEIGHT;

      engine.handleTap(logicalX, logicalY);
      wakeLoopRef.current?.();
    },
    []
  );

  const handleRestart = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.loadLevel(SANDBOX_LEVEL);
    wakeLoopRef.current?.();
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (engineRef.current) {
        engineRef.current.sound.muted = next;
      }
      return next;
    });
  }, []);

  const handleToggleDebug = useCallback(() => {
    setDebugOverlay((prev) => !prev);
  }, []);

  return (
    <main className="app-shell">
      <section className="game-stage" aria-label="Unbolt Physics Puzzle Stage">
        <canvas
          ref={canvasRef}
          id="unbolt-canvas"
          className="game-canvas"
          onPointerDown={handlePointerDown}
          aria-label="Unbolt game board"
        />

        <div className="top-controls">
          <button
            id="btn-debug"
            type="button"
            className={`icon-btn${debugOverlay ? ' active' : ''}`}
            onClick={handleToggleDebug}
            title="Toggle physics layers, hitboxes & performance profiler"
          >
            LAYERS
          </button>
          <button
            id="btn-mute"
            type="button"
            className="icon-btn"
            onClick={handleToggleMute}
            title={muted ? 'Unmute sound effects' : 'Mute sound effects'}
          >
            {muted ? 'MUTE' : 'SFX'}
          </button>
          <button
            id="btn-restart"
            type="button"
            className="icon-btn"
            onClick={handleRestart}
            title="Restart level"
            aria-label="Restart level"
          >
            ↻
          </button>
        </div>

        {snapshot.status === 'playing' && snapshot.bufferFullWarning && (
          <div className="warning-toast" role="status">
            Buffer Full — Match an active box!
          </div>
        )}

        {snapshot.status !== 'playing' && (
          <div className="modal-backdrop" role="dialog" aria-modal="true">
            <div className="modal-card">
              <div className={`modal-badge ${snapshot.status}`}>
                {snapshot.status === 'won' ? '✓' : '✕'}
              </div>
              <h1 className="modal-title">
                {snapshot.status === 'won' ? 'Vault Unbolted!' : 'Buffer Jammed'}
              </h1>
              <p className="modal-subtitle">
                {snapshot.status === 'won'
                  ? 'Every plank released and all target trays cleared.'
                  : 'All 5 buffer holes are full with no valid box match remaining.'}
              </p>

              <div className="modal-stats">
                <div className="stat-pill">
                  <span className="stat-value">
                    {snapshot.boxesCompleted}/{snapshot.totalBoxes}
                  </span>
                  <span className="stat-label">Boxes Cleared</span>
                </div>
                <div className="stat-pill">
                  <span className="stat-value">{snapshot.moves}</span>
                  <span className="stat-label">Bolts Pulled</span>
                </div>
              </div>

              <button
                id="btn-play-again"
                type="button"
                className="primary-btn"
                onClick={handleRestart}
              >
                {snapshot.status === 'won' ? 'Play Again' : 'Try Again'}
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

export default App;
