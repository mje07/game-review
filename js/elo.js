// "Game rating": the rating of the average lichess player who plays with this
// accuracy. Calibrated by tools/calibrate.mjs on 45,160 rated lichess games from
// June 2025 that have server analysis (blitz, rapid and classical, 90,320 player-games).
// Each row: rating-bucket midpoint -> median ACPL of players in that bucket.
const CURVE = [
  [650, 91.5], [750, 85.8], [850, 78.1], [950, 73.8], [1050, 68.0], [1150, 66.2],
  [1250, 63.8], [1350, 60.2], [1450, 58.4], [1550, 54.5], [1650, 53.0], [1750, 50.5],
  [1850, 48.1], [1950, 46.2], [2050, 44.0], [2150, 42.1], [2250, 38.5], [2350, 36.3],
  [2450, 34.6], [2550, 32.4], [2650, 30.6],
];
// Rating points per unit of ln(ACPL), from a log-linear fit of the table above.
const SLOPE = 1826;
const MIN = 100, MAX = 3200;
// The in-browser lite engine reads ~10% more centipawn loss than lichess's server
// analysis on the same games (tools/depth-bias.mjs, 32 player-games at depth 15).
const ENGINE_BIAS = 0.905;

/** Performance rating implied by an average centipawn loss. */
export function ratingFromAcpl(acpl) {
  const x = Math.log(Math.max(acpl, 1));
  const first = CURVE[0], last = CURVE[CURVE.length - 1];
  let r;
  if (x >= Math.log(first[1])) r = first[0] - SLOPE * (x - Math.log(first[1]));
  else if (x <= Math.log(last[1])) r = last[0] + SLOPE * (Math.log(last[1]) - x);
  else {
    for (let i = 0; i + 1 < CURVE.length; i++) {
      const [r1, a1] = CURVE[i], [r2, a2] = CURVE[i + 1];
      const x1 = Math.log(a1), x2 = Math.log(a2);
      if (x <= x1 && x >= x2) { r = x1 === x2 ? r1 : r1 + ((x1 - x) / (x1 - x2)) * (r2 - r1); break; }
    }
  }
  return Math.max(MIN, Math.min(MAX, r));
}

/**
 * Game rating for one player.
 * With a known rating, the performance is shrunk toward it: a 12-move game says
 * less than a 60-move one, which is also why chess.com's number moves with yours.
 * @param {number} acpl  average centipawn loss of this player in this game
 * @param {number} moves number of moves this player made
 * @param {number|null} rating the player's actual rating, if known
 */
export function gameRating(acpl, moves, rating) {
  if (acpl == null || moves < 5) return null;
  const perf = ratingFromAcpl(acpl * ENGINE_BIAS);
  const K = 16;
  const r = rating ? (moves * perf + K * rating) / (moves + K) : perf;
  return { rating: Math.round(r / 5) * 5, performance: Math.round(perf / 5) * 5 };
}
