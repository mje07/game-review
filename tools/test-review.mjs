// End-to-end check of the review pipeline in Node, using the same Engine class
// as the browser through a tiny Worker shim.
// Usage: node tools/test-review.mjs [pgn file] [depth]
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

globalThis.Worker = class {
  constructor() {
    this.sf = require('stockfish')('lite-single', (line) => this.onmessage?.({ data: line }));
  }
  postMessage(cmd) { setTimeout(() => this.sf.processCommand(cmd)); }
  terminate() { this.sf.terminate?.(); }
};

const { Engine } = await import('../js/engine.js');
const { gameFromPgn } = await import('../js/games.js');
const { analyseGame } = await import('../js/positions.js');
const { buildReview, CLASSES } = await import('../js/review.js');

const OPERA = `[White "Paul Morphy"]\n[Black "Duke Karl / Count Isouard"]\n[Result "1-0"]\n\n1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0`;
const pgn = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : OPERA;
const depth = +(process.argv[3] || 14);

const raw = JSON.parse(fs.readFileSync('data/openings.json', 'utf8'));
const book = { names: raw.names, book: new Set(raw.book) };
const game = gameFromPgn(pgn);
const engine = new Engine();
const t0 = Date.now();
const evals = await analyseGame(game, engine, { depth });
const review = buildReview(game, evals, book);
for (const m of review.moves) {
  const n = Math.ceil(m.ply / 2) + (m.color === 'w' ? '.' : '...');
  console.log(`${n} ${m.san}`.padEnd(14), CLASSES[m.cls].label.padEnd(11), `loss=${m.loss.toFixed(3)}`, '|', m.comment);
}
console.log('opening:', review.opening);
for (const side of ['white', 'black']) {
  const s = review.sides[side];
  console.log(side, 'acc', s.accuracy?.toFixed(1), 'acpl', s.acpl?.toFixed(1), 'rating', s.gameRating, 'phases', JSON.stringify(Object.fromEntries(Object.entries(s.phases).map(([k, v]) => [k, v && v.cls]))));
}
console.log('key moments', review.keyMoments, `${((Date.now() - t0) / 1000).toFixed(1)}s`);
engine.terminate();
process.exit(0);
