import { useCallback, useEffect, useRef, useState } from 'react';
import { UnboltGameEngine } from './game/engine';
import { SANDBOX_LEVEL } from './game/levels';
import { renderGame } from './game/renderer';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type GameSnapshot,
} from './game/types';

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<UnboltGameEngine | null>(null);
  const debugRef = useRef<boolean>(false);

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

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    resizeCanvas();
    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(canvas);
    window.addEventListener('resize', resizeCanvas);

    // Prevent pull-to-refresh / pinch-zoom gestures on mobile browsers
    const preventTouchDefault = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };
    canvas.addEventListener('touchmove', preventTouchDefault, { passive: false });

    let rafId = 0;
    let lastTime = performance.now();

    const loop = (now: number) => {
      const dtSec = (now - lastTime) / 1000;
      lastTime = now;

      engine.step(dtSec);

      const ctx = canvas.getContext('2d');
      if (ctx) {
        const scaleX = canvas.width / LOGICAL_WIDTH;
        const scaleY = canvas.height / LOGICAL_HEIGHT;
        ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        renderGame(ctx, engine, { debugOverlay: debugRef.current });
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', resizeCanvas);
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
    },
    []
  );

  const handleRestart = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.loadLevel(SANDBOX_LEVEL);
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
            title="Toggle physics layers & hitbox overlay"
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
