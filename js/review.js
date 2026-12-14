// Turns engine output into a chess.com-style game review:
// move classifications, accuracy, game rating, phases, key moments and coach text.
import { Chess } from '../vendor/chess.js?v=139e6507ff';
import { expectedPoints, winPercent, gameAccuracy, acpl } from './math.js?v=139e6507ff';
import { gameRating } from './elo.js?v=139e6507ff';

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

/**
 * Did the mover give up material for (engine-approved) compensation?
 * Returns the type of the piece given up ('n', 'q', ...) or null.
 */
export function isSacrifice(fenBefore, uci, pvAfter, color) {
  // 1. The moved piece can be taken and the exchange loses material (static exchange).
  const c = new Chess(fenBefore);
  const sign = color === 'w' ? 1 : -1;
  const d0 = material(c) * sign;
  let mv;
  try { mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return null; }
  const dMove = material(c) * sign - d0;
  for (const cap of c.moves({ verbose: true }).filter((m) => m.to === mv.to && m.captured)) {
    if (VALUE[cap.captured] < 3) continue;
    c.move(cap);
    const oppGain = VALUE[cap.captured] - see(c, mv.to);
    c.undo();
    if (dMove - oppGain <= -1) return cap.captured; // e.g. a piece for two pawns
  }
  // 2. The engine's main line has the opponent winning material that stays won for a while.
  const line = [uci, ...pvAfter];
  const { deltas } = pvMaterial(fenBefore, line, color, 7);
  // deltas[0] after our move, [1] after their reply, [2] after ours, ...
  for (const k of [1, 3]) {
    if (deltas.length <= k) break;
    const after = deltas[k];
    const next = deltas.length > k + 1 ? deltas[k + 1] : after;
    if (after <= -2 && next <= -1) {
      const { lost } = materialTrade(fenBefore, line.slice(0, k + 1), color);
      return lost.sort((a, b) => VALUE[b] - VALUE[a])[0] || 'n';
    }
  }
  return null;
}

/**
 * Play a line from `fen` and list which pieces `color` lost and won along it.
 * `net` is the material change for `color` at the end of the line.
 */
function materialTrade(fen, line, color) {
  const c = new Chess(fen);
  const lost = [], won = [];
  for (const u of line) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    if (m.captured) (m.color === color ? won : lost).push(m.captured);
    if (m.promotion) (m.color === color ? won : lost).push(m.promotion), (m.color === color ? lost : won).push('p');
  }
  const sum = (xs) => xs.reduce((s, t) => s + VALUE[t], 0);
  return { lost, won, net: sum(won) - sum(lost) };
}

/**
 * Settle a line at a quiet point: stop after one of `color`'s own moves (so a capture
 * that is about to be recaptured doesn't count) and look at most `max` plies ahead.
 * `startsWithUs` says whether line[0] is played by `color`.
 */
function settle(fen, line, color, startsWithUs, max = 5) {
  let k = Math.min(line.length, max);
  // keep the cut right after our move when possible
  while (k > 1 && ((k - 1) % 2 === 0) !== startsWithUs) k--;
  return materialTrade(fen, line.slice(0, k), color);
}

const ARTICLE_PIECE = { p: 'a pawn', n: 'a knight', b: 'a bishop', r: 'a rook', q: 'the queen', k: 'the king' };
const YOUR_PIECE = { p: 'a pawn', n: 'your knight', b: 'your bishop', r: 'a rook', q: 'your queen', k: 'your king' };

/** "a knight for a pawn", "the exchange", "two pawns", "your queen" ... ('' if nothing is lost overall). */
function describeTrade(lost, won, own = true) {
  const sum = (xs) => xs.reduce((s, t) => s + VALUE[t], 0);
  const big = (xs) => [...xs].sort((a, b) => VALUE[b] - VALUE[a]);
  const L = big(lost), W = big(won);
  // Drop pieces that cancel out (a knight for a bishop and so on).
  for (let i = 0; i < L.length; i++) {
    const j = W.findIndex((t) => VALUE[t] === VALUE[L[i]]);
    if (j >= 0) { W.splice(j, 1); L.splice(i, 1); i--; }
  }
  const net = sum(L) - sum(W);
  if (net <= 0) return '';
  const pawns = (n) => (n === 1 ? 'a pawn' : n === 2 ? 'two pawns' : `${n} pawns`);
  const one = (t, mine) => (t === 'p' ? 'a pawn' : (mine ? YOUR_PIECE : ARTICLE_PIECE)[t]);
  if (!W.length) {
    if (L.every((t) => t === 'p')) return pawns(L.length);
    if (L.length === 1) return one(L[0], own);
    if (L.filter((t) => t !== 'p').length === 1) return `${one(L[0], own)} and ${pawns(L.length - 1)}`;
  }
  if (L.length === 1 && W.length === 1) {
    if (L[0] === 'r' && VALUE[W[0]] === 3) return 'the exchange';
    return `${one(L[0], own)} for ${one(W[0], false)}`;
  }
  if (L.length === 1 && W.every((t) => t === 'p')) return `${one(L[0], own)} for ${pawns(W.length)}`;
  // Anything more tangled: describe the net amount.
  return net >= 9 ? "a queen's worth of material" : net >= 5 ? "a rook's worth of material" : net >= 3 ? "a piece's worth of material" : pawns(net);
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

    // Allowing a forced mate that wasn't there before is always serious.
    const allowsMate = !isBest && afterScore.mate !== undefined && afterScore.mate < 0 && !afterScore.terminal && !(bestScore.mate < 0);
    if (allowsMate) {
      const floor = epBest > 0.1 ? 'blunder' : Math.abs(afterScore.mate) <= 3 ? 'mistake' : 'inaccuracy';
      if (CLASS_ORDER.indexOf(cls) < CLASS_ORDER.indexOf(floor) || ['book', 'forced'].includes(cls)) cls = floor;
    }

    // Miss: the opponent just erred and this move (a real mistake, not a slip) fails to cash in.
    const prev = moves[i - 1];
    if (['mistake', 'blunder'].includes(cls) && !allowsMate && prev && ['mistake', 'blunder'].includes(prev.cls)) {
      const epBeforeTheirError = expectedPoints(forColor(scores[i - 1], color));
      if (epAfter >= epBeforeTheirError - 0.05) cls = 'miss';
    }
    // Missing a short forced mate is a Miss unless the move played still wins easily.
    let missedMate = null;
    if (!isBest && bestScore.mate > 0 && bestScore.mate <= 3 && !(afterScore.mate > 0) && !afterScore.terminal) {
      missedMate = bestScore.mate;
      if (['best', 'excellent', 'good', 'inaccuracy'].includes(cls) && epAfter < 0.95) cls = 'miss';
    }

    // Great: the only good move. Not for trades, grabbing loose pieces or escaping check.
    if ((cls === 'best' || cls === 'excellent') && secondLine) {
      const epSecond = expectedPoints(secondLine.score);
      const gap = epBest - epSecond;
      const ownPrev = moves[i - 2];
      const alreadyMating = bestScore.mate > 0 && ownPrev && ownPrev.bestScore.mate > 0;
      const mates = scores[i + 1].terminal === '1-0' || scores[i + 1].terminal === '0-1';
      const inCheck = mv.san && new Chess(mv.fenBefore).inCheck();
      let plainCapture = false;
      if (mv.captured) {
        const c = new Chess(mv.fenBefore);
        c.move({ from: mv.from, to: mv.to, promotion: mv.promotion || undefined });
        plainCapture = VALUE[mv.captured] - see(c, mv.to) >= 0;
      }
      if (gap >= 0.2 && epSecond < 0.9 && !plainCapture && !inCheck && !alreadyMating && !mates && loss <= 0.01) cls = 'great';
    }
    // Brilliant: a sound piece sacrifice (not just a pawn).
    let sacrificed = null;
    // Not when you were already completely winning anyway, unless the sacrifice forces mate.
    const alreadyWon = epBest >= 0.97 && !(afterScore.mate > 0 && !(moves[i - 2]?.bestScore.mate > 0));
    if (['best', 'excellent', 'great'].includes(cls) && loss <= 0.02 && epAfter > 0.53 && !alreadyWon && !mv.promotion) {
      const pvAfter = evals[i + 1]?.lines?.[0]?.pv || [];
      const sac = isSacrifice(mv.fenBefore, mv.uci, pvAfter, color);
      if (sac && VALUE[sac] >= 3) { sacrificed = sac; cls = 'brilliant'; }
    }

    const phase = phaseOf(mv.fenAfter, i + 1, phaseState);
    moves.push({
      ...mv, ply: i + 1, cls, opening, loss, epBest, epAfter, isBest, bestUci, sacrificed, missedMate,
      bestMover: bestScore, afterMover: afterScore,
      prevMove: game.moves[i - 1] || null, prevCls: prev?.cls || null,
      bestEvalText: moverEval(bestLine ? toWhite(bestLine.score, mv.fenBefore) : scores[i], color),
      afterEvalText: moverEval(scores[i + 1], color),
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

// ------------------------------------------------------------------ coach text
// Words follow the eval in pawns (what players think in), not win probability.

/** Mover-POV score -> centipawns, mates as ±10000. */
const cpOf = (s) => (s.mate !== undefined ? (s.mate > 0 ? 10000 : -10000) : s.cp);

function level(s) {
  if (s.terminal) return s.terminal === '½-½' ? 'equal' : null;
  const cp = cpOf(s);
  if (cp >= 300) return 'winning';
  if (cp >= 150) return 'clearly better';
  if (cp >= 50) return 'slightly better';
  if (cp > -50) return 'equal';
  if (cp > -150) return 'slightly worse';
  if (cp > -300) return 'clearly worse';
  return 'losing';
}

/** +1.4 / −0.6 / mate in 3 / mated in 2, from a mover-POV score. */
function evalText(s) {
  if (!s || s.terminal) return '';
  if (s.mate !== undefined) return s.mate > 0 ? `mate in ${Math.round(s.mate)}` : `mated in ${Math.abs(Math.round(s.mate))}`;
  const v = s.cp / 100;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
}
const moverEval = (score, color) => evalText(forColor(score, color));

/** "You're winning (+3.4)." for a mover-POV score. */
function situationOf(s) {
  if (s.mate !== undefined && !s.terminal) {
    const n = Math.abs(Math.round(s.mate));
    if (s.mate > 0) return n === 1 ? 'You have mate in one.' : `You have a forced mate in ${n}.`;
    return n === 1 ? 'You face mate in one.' : `You face a forced mate in ${n}.`;
  }
  const e = evalText(s) ? ` (${evalText(s)})` : '';
  switch (level(s)) {
    case 'winning': return `You're winning${e}.`;
    case 'clearly better': return `You're clearly better${e}.`;
    case 'slightly better': return `You're slightly better${e}.`;
    case 'equal': return `The position is about equal${e}.`;
    case 'slightly worse': return `You're slightly worse${e}.`;
    case 'clearly worse': return `You're clearly worse${e}.`;
    default: return `You're losing${e}.`;
  }
}
/** Situation sentence for a white-POV score, from `color`'s side (used for the opponent's moves too). */
export const situationFor = (whiteScore, color) => situationOf(forColor(whiteScore, color));

const an = (w) => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`);
const pick = (m, options) => options[m.ply % options.length];

/** How the position changed between the best move and the move played. */
function describeChange(m) {
  const b = m.bestMover, a = m.afterMover;
  const l1 = level(b), l2 = level(a);
  const nums = evalText(b) && evalText(a) ? ` (${evalText(b)} → ${evalText(a)})` : '';
  if (l1 && l2 && l1 !== l2) {
    if (l1 === 'winning') return `It lets a winning position slip: you're now ${l2 === 'equal' ? 'only equal' : l2}${nums}.`;
    return `It turns ${an(l1)} position into ${an(l2)} one${nums}.`;
  }
  switch (l1) {
    case 'winning': return `You're still winning, but it makes the job harder${nums}.`;
    case 'clearly better': case 'slightly better': return `You keep an edge, but it shrinks${nums}.`;
    case 'equal': return `It's still about equal, but you give up some ground${nums}.`;
    case 'losing': return `Your position was already difficult, and this makes it worse${nums}.`;
    default: return `Your position gets harder${nums}.`;
  }
}

/** Is a material claim backed by the evals? (Stops "wins a queen" when the line just stops mid-exchange.) */
function believable(m, pawns) {
  const b = cpOf(m.bestMover), a = cpOf(m.afterMover);
  if (Math.abs(b) >= 600 && Math.abs(a) >= 600) return true; // both decided: evals saturate
  return b - a >= Math.min(pawns * 60, 350);
}

const isRecapture = (m) => m.prevMove?.captured && m.bestUci?.slice(2, 4) === m.prevMove.uci.slice(2, 4);

/** What the played move allows. */
function consequence(m) {
  const after = m.afterMover;
  if (after.mate !== undefined && after.mate < 0 && !after.terminal) {
    const n = Math.ceil(Math.abs(after.mate));
    const first = m.replyLine[0] ? `, starting with ${m.replyLine[0]}` : '';
    return n === 1 ? `It allows mate in one${m.replyLine[0] ? ` with ${m.replyLine[0]}` : ''}.` : `It allows a forced mate in ${n}${first}.`;
  }
  const played = settle(m.fenBefore, [m.uci, ...m.replyUci], m.color, true);
  const best = settle(m.fenBefore, m.bestUciLine, m.color, true);
  const lostPawns = best.net - played.net;
  if (played.net <= -1 && lostPawns >= 1 && m.replyLine.length && believable(m, lostPawns)) {
    const what = describeTrade(played.lost, played.won);
    if (what) return `After ${m.replyLine[0]}, you lose ${what}.`;
  }
  return describeChange(m);
}

/** What the engine's move would have achieved. */
function bestIdea(m) {
  const bs = m.bestMover;
  const best = m.bestSan;
  if (!best) return '';
  if (bs.mate !== undefined && bs.mate > 0) return bs.mate === 1 ? `${best} was mate in one.` : `${best} forces mate in ${bs.mate}.`;
  const bestLine = settle(m.fenBefore, m.bestUciLine, m.color, true);
  const played = settle(m.fenBefore, [m.uci, ...m.replyUci], m.color, true);
  if (bestLine.net >= 1 && played.net < 1 && bestLine.net - played.net >= 1 && believable(m, bestLine.net - played.net)) {
    if (isRecapture(m) && bestLine.net <= VALUE[m.prevMove.captured]) return `${best}, taking back the ${PIECE_NAME[m.prevMove.captured]}, was best.`;
    const what = describeTrade(bestLine.won, bestLine.lost, false);
    if (what) return `${best} wins ${what}.`;
  }
  const e = evalText(bs) ? ` (${evalText(bs)})` : '';
  switch (level(bs)) {
    case 'winning': return `${best} keeps a winning position${e}.`;
    case 'clearly better': case 'slightly better': return `${best} keeps your advantage${e}.`;
    case 'equal': return `${best} keeps the balance${e}.`;
    case 'slightly worse': return `${best} keeps you in the game${e}.`;
    default: return `${best} was the toughest defence${e}.`;
  }
}

const PIECE_SAC = { p: 'a pawn', n: 'a knight', b: 'a bishop', r: 'a rook', q: 'your queen' };

export function coachComment(m, opening) {
  const san = m.san;
  const punishes = ['mistake', 'blunder'].includes(m.prevCls);
  const sit = situationOf(m.afterMover);
  const mateNote = m.missedMate && m.cls !== 'miss' ? ` (${m.bestSan} was mate in ${m.missedMate}.)` : '';
  switch (m.cls) {
    case 'book': return opening ? `${san} is a book move in the ${opening.name}.` : `${san} is a book move.`;
    case 'forced': return `${san} is the only legal move.`;
    case 'brilliant': return `${san} is brilliant! You sacrifice ${PIECE_SAC[m.sacrificed] || 'material'}, and it works. ${sit}`;
    case 'great': {
      if (punishes) return `${san} is a great move: the only one that punishes your opponent's mistake. ${sit}`;
      const l = level(m.afterMover);
      const what = ['winning', 'clearly better', 'slightly better'].includes(l) ? 'keeps your advantage' : l === 'equal' ? 'holds the balance' : 'keeps you in the game';
      return `${san} is a great move: the only one that ${what}. Every other move was clearly worse.`;
    }
    case 'best': {
      if (m.afterScore.terminal === '1-0' || m.afterScore.terminal === '0-1') return `${san} is checkmate!`;
      if (m.afterScore.terminal) return `${san} is the best move, and the game ends in a draw.`;
      if (m.afterMover.mate > 0) return `${san} is the best move. ${sit}`;
      if (punishes) return `${san} is the best move, punishing your opponent's mistake. ${sit}`;
      const gain = settle(m.fenBefore, [m.uci, ...m.replyUci], m.color, true);
      const takesBack = m.prevMove?.captured && m.uci.slice(2, 4) === m.prevMove.uci.slice(2, 4);
      if (gain.net >= 1 && !takesBack && cpOf(m.afterMover) > -150 && (cpOf(m.afterMover) >= 60 * gain.net || cpOf(m.afterMover) >= 600)) {
        const what = describeTrade(gain.won, gain.lost, false);
        if (what) return `${san} is the best move, winning ${what}. ${sit}`;
      }
      if (level(m.afterMover) === 'losing' || level(m.afterMover) === 'clearly worse') return `${pick(m, [`${san} is the best move in a difficult position.`, `${san} is the most stubborn defence.`, `${san} is the best try here.`])} ${sit}`;
      return `${pick(m, [`${san} is the best move.`, `${san} is the engine's top choice.`, `${san} is spot on.`])} ${sit}`;
    }
    case 'excellent': return `${san} is excellent, nearly as good as ${m.bestSan}. ${sit}${mateNote}`;
    case 'good': return `${san} is a good move, but ${m.bestSan} was stronger (${m.bestSan} ${evalText(m.bestMover)}, ${san} ${evalText(m.afterMover)}).${mateNote}`;
    case 'inaccuracy': case 'mistake': case 'blunder': {
      const label = { inaccuracy: 'an inaccuracy', mistake: 'a mistake', blunder: 'a blunder' }[m.cls];
      const c = consequence(m);
      const idea = bestIdea(m);
      // Don't repeat the same numbers twice.
      const ideaText = c.includes('→') ? idea.replace(/ \([^)]*\)\.$/, '.') : idea;
      return [`${san} is ${label}.`, c, ideaText].filter(Boolean).join(' ');
    }
    case 'miss': {
      if (m.missedMate) return `${san} misses a forced mate: ${m.missedMate === 1 ? `${m.bestSan} was mate in one` : `${m.bestSan} mates in ${m.missedMate}`}. ${sit}`;
      return `Your opponent's last move was a mistake, but ${san} doesn't punish it. ${bestIdea(m)}`;
    }
    default: return san;
  }
}
