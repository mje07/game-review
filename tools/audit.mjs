// Review audit: runs the in-browser engine (via a Worker shim) over every PGN in a
// folder once, caches the evals next to each PGN, then rebuilds the review from the
// cache and prints every coach comment plus automatic consistency warnings.
// Usage: node tools/audit.mjs <folder of .pgn files> [depth=15] [--quiet]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.Worker = class { constructor() { this.sf = require('stockfish')('lite-single', (l) => this.onmessage?.({ data: l })); } postMessage(c) { setTimeout(() => this.sf.processCommand(c)); } terminate() {} };

const dir = process.argv[2];
const depth = +(process.argv[3] || 15);
const quiet = process.argv.includes('--quiet');
const evalsOnly = process.argv.includes('--evals-only');
const cachedOnly = process.argv.includes('--cached-only');
const { Engine } = await import('../js/engine.js');
const { gameFromPgn } = await import('../js/games.js');
const { analyseGame } = await import('../js/positions.js');
const review = await import('../js/review.js');
const raw = JSON.parse(fs.readFileSync(new URL('../data/openings.json', import.meta.url), 'utf8'));
const book = { names: raw.names, book: new Set(raw.book) };
let engine;

/** Automatic sanity checks on one reviewed move. */
function check(m) {
  const out = [];
  const c = m.comment || '';
  if (/undefined|null|NaN|\(\)|\s\s|\.\.(?!\.)|\s\./.test(c.replace(/\d+\.\.\./g, ''))) out.push('formatting');
  const same = c.match(/from ([a-z ]+?) (?:to|into) (?:an? )?([a-z ]+?)[ .(]/i);
  if (same && same[1].trim() === same[2].trim()) out.push('no-op change');
  const turns = c.match(/turns an? ([a-z ]+?) position into an? ([a-z ]+?) one/);
  if (turns && turns[1] === turns[2]) out.push('turns X into X');
  if (m.bestSan && c.includes(`${m.san} is`) && new RegExp(`\\b${m.bestSan.replace(/[+#]/g, '\\$&')} (wins|forces|was|keeps)`).test(c) && m.bestSan === m.san) out.push('best == played');
  if (m.cls === 'miss' && !['mistake', 'blunder'].includes(m.prevCls) && !(m.bestScore.mate > 0)) out.push('miss without prior error');
  if (['blunder', 'mistake'].includes(m.cls) && m.epAfter >= 0.9 && m.epBest - m.epAfter < 0.25) out.push('serious error while still clearly winning');
  if (m.cls === 'great' && m.legalCount <= 3) out.push('great with <=3 legal moves');
  if (/(\w+) \1\b/i.test(c.replace(/\d/g, ''))) out.push('repeated word');
  if (c.length > 260) out.push('long comment');
  return out;
}
const warnings = [];
const counts = {};
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.pgn')).sort()) {
  const game = gameFromPgn(fs.readFileSync(path.join(dir, f), 'utf8'));
  const cache = path.join(dir, f.replace('.pgn', `.d${depth}.json`));
  let evals;
  if (fs.existsSync(cache)) evals = JSON.parse(fs.readFileSync(cache, 'utf8'));
  else if (cachedOnly) continue;
  else { engine ??= new Engine(); evals = await analyseGame(game, engine, { depth }); fs.writeFileSync(cache, JSON.stringify(evals)); process.stderr.write(`analysed ${f}\n`); }
  if (evalsOnly) continue;
  const r = review.buildReview(game, evals, book);
  if (!quiet) console.log(`\n=== ${f} ${game.white.name} (${game.white.rating}) - ${game.black.name} (${game.black.rating}) ${game.result}`);
  for (const m of r.moves) {
    counts[m.cls] = (counts[m.cls] || 0) + 1;
    const tag = `${f} ${Math.ceil(m.ply / 2)}${m.color === 'w' ? '.' : '...'}${m.san} [${m.cls}]`;
    if (!quiet) console.log(`${tag} ep ${m.epBest.toFixed(2)}->${m.epAfter.toFixed(2)} | ${m.comment}`);
    for (const w of check(m)) warnings.push(`${tag}: ${w} | ${m.comment}`);
  }
  if (!quiet) for (const s of ['white', 'black']) console.log(s, JSON.stringify({ acc: r.sides[s].accuracy?.toFixed(1), rating: r.sides[s].gameRating, phases: Object.fromEntries(Object.entries(r.sides[s].phases).map(([k, v]) => [k, v?.cls])) }));
}
console.log('\nclass counts', JSON.stringify(counts));
console.log(`\n${warnings.length} warnings`);
for (const w of warnings) console.log('WARN', w);
engine?.terminate();
process.exit(0);
