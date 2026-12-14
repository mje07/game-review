// Turns engine output into a chess.com-style game review:
// move classifications, accuracy, game rating, phases, key moments and coach text.
import { Chess } from '../vendor/chess.js?v=da0864b4e6';
import { expectedPoints, winPercent, gameAccuracy, acpl } from './math.js?v=da0864b4e6';
import { gameRating } from './elo.js?v=da0864b4e6';

export const CLASSES = {
  brilliant: { label: 'Brilliant', symbol: '!!', color: '#26c2a3' },
  great: { label: 'Great', symbol: '!', color: '#749bbf' },
  best: { label: 'Best', symbol: '★', color: '#81b64c' },
  excellent: { label: 'Excellent', symbol: '✓', color: '#81b64c' },
  good: { label: 'Good', symbol: '✓', color: '#95af8a' },
  book: { label: 'Book', symbol: '📖', color: '#a88865' },
  forced: { label: 'Forced', symbol: '→', color: '#96af8b' },
  inaccuracy: { label: 'Inaccuracy', symbol: '?!', color: '#f7c631' },
  mistake: { label: 'Mistake', symbol: '?', color: '#ffa459' },
  miss: { label: 'Miss', symbol: '✕', color: '#ff7769' },
  blunder: { label: 'Blunder', symbol: '??', color: '#fa412d' },
};
export const CLASS_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const epd = (fen) => fen.split(' ').slice(0, 4).join(' ');

/** Material balance (white minus black) of a chess.js instance. */
function material(chess) {
  let s = 0;
  for (const row of chess.board()) for (const sq of row) if (sq) s += (sq.color === 'w' ? 1 : -1) * VALUE[sq.type];
  return s;
}

const flip = (s) => (s.mate !== undefined ? { ...s, mate: -s.mate } : { ...s, cp: -s.cp });
/** Convert a score from side-to-move POV into white POV. */
export const toWhite = (s, fen) => (fen.split(' ')[1] === 'w' ? s : flip(s));
/** Convert a white-POV score into the POV of `color` ('w'|'b'). */
export const forColor = (s, color) => (color === 'w' ? s : flip(s));

export function formatScore(s) {
  if (!s) return '';
  if (s.terminal) return s.terminal;
  if (s.mate !== undefined) return (s.mate > 0 ? '#' : '#-') + Math.abs(s.mate);
  const v = s.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(1);
}

/** UCI line -> SAN list. */
export function uciLineToSan(fen, uciMoves, max = 99) {
  const c = new Chess(fen);
  const out = [];
  for (const u of uciMoves.slice(0, max)) {
    try {
      const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      out.push(m.san);
    } catch { break; }
  }
  return out;
}

/** Formats a SAN line with move numbers starting from `fen`. */
export function formatLine(fen, sans) {
  const parts = fen.split(' ');
  let n = +parts[5];
  let white = parts[1] === 'w';
  const out = [];
  sans.forEach((s, i) => {
    if (white) out.push(`${n}. ${s}`);
    else { out.push(i === 0 ? `${n}... ${s}` : s); n++; }
    white = !white;
  });
  return out.join(' ');
}

/**
 * Walk a PV and report material swings from `color`'s point of view relative to the start.
 * Returns the material delta after each ply, plus the first capture made by the other side.
 */
function pvMaterial(fen, pv, color, plies = 6) {
  const c = new Chess(fen);
  const sign = color === 'w' ? 1 : -1;
  const m0 = material(c) * sign;
  const deltas = [];
  let firstCapture = null;
  for (const u of pv.slice(0, plies)) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    if (m.captured && !firstCapture && m.color !== color) firstCapture = m;
    deltas.push(material(c) * sign - m0);
  }
  return { deltas, firstCapture };
}

const ORDER = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

/** Static exchange evaluation: what the side to move gains by capturing on `square`. */
function see(chess, square) {
  const caps = chess.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  if (!caps.length) return 0;
  caps.sort((a, b) => ORDER[a.piece] - ORDER[b.piece]);
  const m = caps[0];
  chess.move(m);
  const v = VALUE[m.captured] - see(chess, square);
  chess.undo();
  return Math.max(0, v);
}

/** Did the mover give up material for (engine-approved) compensation? */
export function isSacrifice(fenBefore, uci, pvAfter, color) {
  // 1. The moved piece can be taken and the exchange loses material (static exchange).
  const c = new Chess(fenBefore);
  const sign = color === 'w' ? 1 : -1;
  const d0 = material(c) * sign;
  let mv;
  try { mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
  const dMove = material(c) * sign - d0;
  for (const cap of c.moves({ verbose: true }).filter((m) => m.to === mv.to && m.captured)) {
    if (VALUE[cap.captured] < 3) continue;
    c.move(cap);
    const oppGain = VALUE[cap.captured] - see(c, mv.to);
    c.undo();
    if (dMove - oppGain <= -1) return true; // e.g. a piece for two pawns
  }
  // 2. The engine's main line has the opponent winning material that stays won for a while.
  const { deltas } = pvMaterial(fenBefore, [uci, ...pvAfter], color, 7);
  // deltas[0] after our move, [1] after their reply, [2] after ours, ...
  for (const k of [1, 3]) {
    if (deltas.length <= k) break;
    const after = deltas[k];
    const next = deltas.length > k + 1 ? deltas[k + 1] : after;
    if (after <= -2 && next <= -1) return true;
  }
  return false;
}

/**
 * Game phase divider (simplified): middlegame begins when few pieces remain, the back
 * ranks thin out or development is done; endgame when at most six major/minor pieces remain.
 */
function phaseOf(fen, ply, state) {
  const c = new Chess(fen);
  let majorsMinors = 0;
  let whiteBack = 0, blackBack = 0;
  const board = c.board();
  board.forEach((row, r) => row.forEach((sq) => {
    if (!sq) return;
    if (sq.type !== 'p' && sq.type !== 'k') majorsMinors++;
    if (r === 7 && sq.color === 'w') whiteBack++;
    if (r === 0 && sq.color === 'b') blackBack++;
  }));
  if (majorsMinors <= 6) return 'endgame';
  if (state.middle || majorsMinors <= 10 || whiteBack < 4 || blackBack < 4 || ply > 30) { state.middle = true; return 'middlegame'; }
  return 'opening';
}

/**
 * Build the review.
 * @param {object} game { startFen, moves:[{san, uci, fenBefore, fenAfter, color, captured, piece, legalCount}], white, black }
 * @param {Array} evals evals[i] for position i (0 = start): { lines:[{score (stm POV), pv}], bestmove } or { terminal }
 * @param {object} book { names: {epd: [eco,name]}, book: Set<epd> }
 */
export function buildReview(game, evals, book) {
  const n = game.moves.length;
  // White-POV score of every position
  const scores = evals.map((e, i) => {
    const fen = i === 0 ? game.startFen : game.moves[i - 1].fenAfter;
    if (e.terminal === 'mate') return { mate: fen.split(' ')[1] === 'w' ? -0.5 : 0.5, terminal: fen.split(' ')[1] === 'w' ? '0-1' : '1-0' };
    if (e.terminal) return { cp: 0, terminal: '½-½' };
    return toWhite(e.lines[0].score, fen);
  });
  const wins = scores.map(winPercent);
  const accuracy = gameAccuracy(wins);
  const cpl = acpl(scores);

  let inBook = true;
  let opening = null;
  const phaseState = {};
  const moves = [];
  for (let i = 0; i < n; i++) {
    const mv = game.moves[i];
    const color = mv.color;
    const before = evals[i];
    const bestLine = before.lines?.[0];
    const secondLine = before.lines?.[1];
    const bestScore = bestLine ? bestLine.score : forColor(scores[i], color); // mover POV
    const afterScore = forColor(scores[i + 1], color);
    const epBest = expectedPoints(bestScore);
    const epAfter = expectedPoints(afterScore);
    const bestUci = before.bestmove || bestLine?.pv?.[0];
    const isBest = bestUci === mv.uci;
    // Playing the engine's move costs nothing, even if a deeper look at the next position disagrees.
    const loss = isBest ? 0 : Math.max(0, epBest - epAfter);
    const named = book.names[epd(mv.fenAfter)];
    if (named) opening = { eco: named[0], name: named[1] };
    inBook = inBook && book.book.has(epd(mv.fenAfter));

    let cls;
    if (mv.legalCount === 1) cls = 'forced';
    else if (inBook) cls = 'book';
    else if (isBest || loss <= 0.001) cls = 'best';
    else if (loss <= 0.02) cls = 'excellent';
    else if (loss <= 0.05) cls = 'good';
    else if (loss <= 0.10) cls = 'inaccuracy';
    else if (loss <= 0.20) cls = 'mistake';
    else cls = 'blunder';

    // Walking into a forced mate from a non-lost position is always a blunder.
    if (!isBest && afterScore.mate !== undefined && afterScore.mate < 0 && !afterScore.terminal && !(bestScore.mate < 0) && epBest > 0.1 && ['best', 'excellent', 'good', 'inaccuracy', 'mistake'].includes(cls)) cls = 'blunder';

    // Miss: the opponent just erred and this move fails to cash in.
    const prev = moves[i - 1];
    if (['mistake', 'blunder', 'inaccuracy'].includes(cls) && prev && ['mistake', 'blunder'].includes(prev.cls)) {
      const epBeforeTheirError = expectedPoints(forColor(scores[i - 1], color));
      if (epAfter >= epBeforeTheirError - 0.05) cls = 'miss';
    }
    // Missing a short forced mate while staying fine is a Miss too.
    if (['best', 'excellent', 'good', 'inaccuracy'].includes(cls) && !isBest && bestScore.mate > 0 && bestScore.mate <= 3 && !(afterScore.mate > 0)) cls = 'miss';

    // Great: the only good move in the position.
    if ((cls === 'best' || cls === 'excellent') && secondLine) {
      const epSecond = expectedPoints(secondLine.score);
      const gap = epBest - epSecond;
      const lastMove = game.moves[i - 1];
      const recapture = lastMove && lastMove.captured && mv.uci.slice(2, 4) === lastMove.uci.slice(2, 4);
      const ownPrev = moves[i - 2];
      const alreadyMating = bestScore.mate > 0 && ownPrev && ownPrev.bestScore.mate > 0;
      const mates = scores[i + 1].terminal === '1-0' || scores[i + 1].terminal === '0-1';
      if (gap >= 0.15 && epSecond < 0.9 && !recapture && !alreadyMating && !mates && loss <= 0.01) cls = 'great';
    }
    // Brilliant: a sound sacrifice.
    if (['best', 'excellent', 'great'].includes(cls) && loss <= 0.02 && epAfter >= 0.45 && !mv.promotion) {
      const pvAfter = evals[i + 1]?.lines?.[0]?.pv || [];
      if (isSacrifice(mv.fenBefore, mv.uci, pvAfter, color)) cls = 'brilliant';
    }

    const phase = phaseOf(mv.fenAfter, i + 1, phaseState);
    moves.push({
      ...mv, ply: i + 1, cls, opening, loss, epBest, epAfter, isBest, bestUci,
      bestScore, afterScore: scores[i + 1], phase, accuracy: accuracy.perMove[i],
      bestSan: bestUci ? uciLineToSan(mv.fenBefore, [bestUci])[0] : null,
      bestLine: bestLine ? uciLineToSan(mv.fenBefore, bestLine.pv, 8) : [],
      bestUciLine: bestLine?.pv || [],
      replyUci: evals[i + 1]?.lines?.[0]?.pv || [],
      replyLine: evals[i + 1]?.lines?.[0] ? uciLineToSan(mv.fenAfter, evals[i + 1].lines[0].pv, 8) : [],
    });
  }

  const sides = {};
  for (const color of ['w', 'b']) {
    const key = color === 'w' ? 'white' : 'black';
    const mine = moves.filter((m) => m.color === color);
    const counts = Object.fromEntries(CLASS_ORDER.map((c) => [c, 0]));
    mine.forEach((m) => counts[m.cls]++);
    const phases = {};
    for (const ph of ['opening', 'middlegame', 'endgame']) {
      const pm = mine.filter((m) => m.phase === ph && m.cls !== 'forced');
      if (!pm.length) { phases[ph] = null; continue; }
      if (pm.every((m) => m.cls === 'book')) { phases[ph] = { cls: 'book', accuracy: 100 }; continue; }
      const acc = pm.reduce((s, m) => s + m.accuracy, 0) / pm.length;
      let cls = acc >= 97 ? 'best' : acc >= 90 ? 'excellent' : acc >= 80 ? 'good' : acc >= 65 ? 'inaccuracy' : acc >= 50 ? 'mistake' : 'blunder';
      if (pm.some((m) => m.cls === 'brilliant') && acc >= 80) cls = 'brilliant';
      else if (pm.some((m) => m.cls === 'great') && acc >= 85) cls = 'great';
      phases[ph] = { cls, accuracy: acc };
    }
    const player = game[key];
    sides[key] = {
      accuracy: accuracy[key],
      acpl: cpl[key],
      counts,
      phases,
      gameRating: gameRating(cpl[key], cpl.count[key], player?.rating || null),
    };
  }

  // Key moments: brilliant/great finds, misses, mistakes, blunders and big swings.
  const keyMoments = moves.filter((m) => ['brilliant', 'great', 'miss', 'mistake', 'blunder'].includes(m.cls)).map((m) => m.ply);

  moves.forEach((m) => { m.comment = coachComment(m, m.opening); });
  return { moves, scores, wins, sides, opening, keyMoments };
}

function describeAdvantage(ep) {
  if (ep >= 0.97) return 'winning';
  if (ep >= 0.75) return 'clearly better';
  if (ep >= 0.6) return 'slightly better';
  if (ep > 0.4) return 'equal';
  if (ep > 0.25) return 'slightly worse';
  if (ep > 0.03) return 'clearly worse';
  return 'losing';
}

function consequence(m) {
  const after = m.afterScore;
  const moverMate = after.mate !== undefined ? (m.color === 'w' ? after.mate : -after.mate) : null;
  if (moverMate !== null && moverMate < 0 && !after.terminal) return `It allows a forced mate in ${Math.ceil(Math.abs(moverMate))}.`;
  const { deltas, firstCapture } = pvMaterial(m.fenAfter, (m.replyUci || []), m.color, 4);
  const lost = deltas.length ? -deltas[Math.min(deltas.length, 4) - 1] : 0;
  if (firstCapture && lost >= 1) {
    const what = lost >= 8 ? 'your queen' : lost >= 5 ? 'a rook' : lost >= 2 ? (lost === 2 ? 'the exchange' : `your ${PIECE_NAME[firstCapture.captured]}`) : 'a pawn';
    return `After ${firstCapture.san}, you lose ${what}.`;
  }
  return `Your position goes from ${describeAdvantage(m.epBest)} to ${describeAdvantage(m.epAfter)}.`;
}

function bestIdea(m) {
  const bs = m.bestScore;
  if (bs.mate !== undefined && bs.mate > 0) return `${m.bestSan} forces mate in ${bs.mate}.`;
  const { deltas } = pvMaterial(m.fenBefore, m.bestUciLine || [], m.color, 5);
  const gain = deltas.length ? deltas[Math.min(deltas.length, 4) - 1] : 0;
  if (gain >= 1) {
    const what = gain >= 8 ? 'the queen' : gain >= 5 ? 'a rook' : gain >= 3 ? 'a piece' : gain === 2 ? 'the exchange' : 'a pawn';
    return `${m.bestSan} wins ${what}.`;
  }
  return `The best move was ${m.bestSan}.`;
}

export function coachComment(m, opening) {
  const san = m.san;
  switch (m.cls) {
    case 'book': return `${san} is a book move.${opening ? ` ${opening.name} (${opening.eco}).` : ''}`;
    case 'forced': return `${san} is the only legal move.`;
    case 'brilliant': return `${san} is brilliant! You sacrifice material, and the engine agrees it's the best way forward.`;
    case 'great': return `${san} is a great move: the only move that keeps your position ${describeAdvantage(m.epAfter)}.`;
    case 'best': {
      if (m.afterScore.terminal === '1-0' || m.afterScore.terminal === '0-1') return `${san} is checkmate!`;
      return `${san} is the best move. Your position is ${describeAdvantage(m.epAfter)}.`;
    }
    case 'excellent': return `${san} is excellent. ${m.bestSan} was slightly more precise.`;
    case 'good': return `${san} is good. The best move was ${m.bestSan}.`;
    case 'inaccuracy': return `${san} is an inaccuracy. ${consequence(m)} ${bestIdea(m)}`;
    case 'mistake': return `${san} is a mistake. ${consequence(m)} ${bestIdea(m)}`;
    case 'blunder': return `${san} is a blunder. ${consequence(m)} ${bestIdea(m)}`;
    case 'miss': return `${san} misses a chance after your opponent's error. ${bestIdea(m)}`;
    default: return san;
  }
}

/** Accuracy colour for UI */
export const accuracyLabel = (a) => (a == null ? '—' : a.toFixed(1));
