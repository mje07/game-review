// Core review math shared by the browser app and the calibration script.
// Accuracy: per-move accuracy from the drop in win%, combined with a
// volatility-weighted mean and a harmonic mean (open-source formula).

export const CP_CEIL = 1000;

/** Engine score object: { cp } or { mate } (white point of view). */
export function scoreToCp(s) {
  if (!s) return 0;
  if (s.mate !== undefined && s.mate !== null) {
    if (s.mate === 0) return 0;
    return s.mate > 0 ? CP_CEIL : -CP_CEIL;
  }
  return Math.max(-CP_CEIL, Math.min(CP_CEIL, s.cp));
}

/** Winning chances in [-1, 1] (logistic on centipawns). */
export function winningChances(cp) {
  const c = Math.max(-CP_CEIL, Math.min(CP_CEIL, cp));
  return 2 / (1 + Math.exp(-0.00368208 * c)) - 1;
}

/** Win percent 0..100 for white. Mate scores map to 0/100. */
export function winPercent(s) {
  if (s && s.mate !== undefined && s.mate !== null) {
    if (s.mate === 0) return 50; // handled by caller (mated side)
    return s.mate > 0 ? 100 : 0;
  }
  return 50 + 50 * winningChances(scoreToCp(s));
}

/** Expected points (0..1) for white. */
export const expectedPoints = (s) => winPercent(s) / 100;

export function moveAccuracy(winBefore, winAfter) {
  // winBefore / winAfter: win% from the mover's perspective
  if (winAfter >= winBefore) return 100;
  const diff = winBefore - winAfter;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * diff) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
}

function stdDev(xs) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

/**
 * Game accuracy per color, volatility-weighted.
 * @param {number[]} whiteWins win% for white at every ply, index 0 = start position.
 * @returns {{white:number|null, black:number|null, perMove:number[]}} perMove[i] = accuracy of ply i+1
 */
export function gameAccuracy(whiteWins) {
  const n = whiteWins.length - 1;
  const perMove = [];
  if (n < 1) return { white: null, black: null, perMove };
  const windowSize = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows = [];
  const firstCount = Math.min(windowSize, whiteWins.length) - 2;
  for (let i = 0; i < firstCount; i++) windows.push(whiteWins.slice(0, windowSize));
  for (let i = 0; i + windowSize <= whiteWins.length; i++) windows.push(whiteWins.slice(i, i + windowSize));
  const weights = windows.map((w) => Math.max(0.5, Math.min(12, stdDev(w))));
  const acc = { white: [], black: [] };
  for (let i = 0; i < n; i++) {
    const white = i % 2 === 0;
    const before = white ? whiteWins[i] : 100 - whiteWins[i];
    const after = white ? whiteWins[i + 1] : 100 - whiteWins[i + 1];
    const a = moveAccuracy(before, after);
    perMove.push(a);
    acc[white ? 'white' : 'black'].push([a, weights[i] ?? weights[weights.length - 1]]);
  }
  const combine = (xs) => {
    if (!xs.length) return null;
    const wsum = xs.reduce((s, [, w]) => s + w, 0);
    const weighted = xs.reduce((s, [a, w]) => s + a * w, 0) / wsum;
    const harmonic = xs.length / xs.reduce((s, [a]) => s + 1 / Math.max(a, 0.01), 0);
    return (weighted + harmonic) / 2;
  };
  return { white: combine(acc.white), black: combine(acc.black), perMove };
}

/** Average centipawn loss per color (scores clamped to ±1000). */
export function acpl(whiteScores) {
  const loss = { white: [], black: [] };
  for (let i = 0; i + 1 < whiteScores.length; i++) {
    const white = i % 2 === 0;
    const b = scoreToCp(whiteScores[i]);
    const a = scoreToCp(whiteScores[i + 1]);
    const l = white ? b - a : a - b;
    loss[white ? 'white' : 'black'].push(Math.max(0, l));
  }
  const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  return { white: avg(loss.white), black: avg(loss.black), count: { white: loss.white.length, black: loss.black.length } };
}
