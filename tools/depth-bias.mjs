// Compares ACPL from server evals in a database dump with ACPL from the in-browser engine
// on the same games, to correct the game-rating curve for engine/depth bias.
// Usage: node tools/depth-bias.mjs <database dump .pgn.zst> <games> <depth>
import fs from 'node:fs'; import zlib from 'node:zlib'; import readline from 'node:readline';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.Worker = class { constructor() { this.sf = require('stockfish')('lite-single', (l) => this.onmessage?.({ data: l })); } postMessage(c) { setTimeout(() => this.sf.processCommand(c)); } };
const { Engine } = await import('../js/engine.js');
const { gameFromPgn } = await import('../js/games.js');
const { analyseGame } = await import('../js/positions.js');
const { buildReview } = await import('../js/review.js');
const { acpl } = await import('../js/math.js');
const raw = JSON.parse(fs.readFileSync('data/openings.json', 'utf8'));
const book = { names: raw.names, book: new Set(raw.book) };
const [file, N, depth] = [process.argv[2], +process.argv[3], +process.argv[4]];
const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createZstdDecompress()) });
const engine = new Engine();
let h = [], done = 0, seen = 0;
const rows = [];
for await (const line of rl) {
  if (line.startsWith('[')) { h.push(line); continue; }
  if (!line.startsWith('1.')) continue;
  const head = h.join('\n'); h = [];
  if (!line.includes('%eval') || !/TimeControl "(180|300|600|900)\+/.test(head)) continue;
  if (seen++ % 7) continue;
  const evals = [...line.matchAll(/\[%eval ([^\]]+)\]/g)].map((m) => (m[1].startsWith('#') ? { mate: parseInt(m[1].slice(1)) } : { cp: Math.round(parseFloat(m[1]) * 100) }));
  const clean = line.replace(/\{[^}]*\}/g, '').replace(/\d+\.\.\./g, '');
  const game = gameFromPgn(head + '\n\n' + clean);
  if (game.moves.length < 30 || evals.length < game.moves.length - 1) continue;
  const server = acpl([{ cp: 20 }, ...evals.slice(0, game.moves.length)]);
  const ev = await analyseGame(game, engine, { depth });
  const rev = buildReview(game, ev, book);
  for (const side of ['white', 'black']) rows.push({ server: server[side], local: rev.sides[side].acpl });
  console.log(done, 'server', server.white.toFixed(1), server.black.toFixed(1), 'local', rev.sides.white.acpl.toFixed(1), rev.sides.black.acpl.toFixed(1));
  if (++done >= N) break;
}
const ratio = rows.reduce((s, r) => s + Math.log(r.server / Math.max(r.local, 1)), 0) / rows.length;
console.log('mean log ratio server/local', ratio.toFixed(3), 'multiplier', Math.exp(ratio).toFixed(3));
process.exit(0);
