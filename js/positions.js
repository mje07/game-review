// Runs the engine over every position of a game.
// (Not named analyse.js: EasyPrivacy blocks any file with that name as a tracker.)
import { Chess } from '../vendor/chess.js?v=8cd21275c6';

export function terminalOf(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return 'mate';
  if (c.isStalemate() || c.isInsufficientMaterial()) return 'draw';
  return null;
}

/**
 * @returns {Promise<Array>} evals per position (0 = start)
 */
export async function analyseGame(game, engine, { depth = 16, onProgress, signal } = {}) {
  const fens = [game.startFen, ...game.moves.map((m) => m.fenAfter)];
  const evals = [];
  engine.newGame?.();
  for (let i = 0; i < fens.length; i++) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const t = terminalOf(fens[i]);
    if (t) evals.push({ terminal: t });
    else evals.push(await engine.analyse(fens[i], { depth, multiPv: 2 }));
    onProgress?.(i + 1, fens.length);
  }
  return evals;
}
