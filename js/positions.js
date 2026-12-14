// Runs the engine over every position of a game.
// (Not named analyse.js: EasyPrivacy blocks any file with that name as a tracker.)
import { Chess } from '../vendor/chess.js?v=139e6507ff';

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
  const total = game.moves.length + 1;
  const evals = [];
  engine.newGame?.();
  // Replay the game so repetitions and the 50-move rule count as draws.
  const replay = new Chess(game.startFen);
  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (i > 0) replay.move(game.moves[i - 1].san);
    let t = null;
    if (replay.isCheckmate()) t = 'mate';
    else if (replay.isStalemate() || replay.isInsufficientMaterial()) t = 'draw';
    // A repetition or 50-move draw only ends the game if nobody played on (over the board people sometimes do).
    else if (i === total - 1 && (replay.isThreefoldRepetition() || replay.isDrawByFiftyMoves())) t = 'draw';
    if (t) evals.push({ terminal: t });
    else {
      const moves = game.moves.slice(0, i).map((m) => m.uci);
      evals.push(await engine.analyse(replay.fen(), { depth, multiPv: 2, startFen: game.startFen, moves }));
    }
    onProgress?.(i + 1, total);
  }
  return evals;
}
