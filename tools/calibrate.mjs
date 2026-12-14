// Calibrates the "game rating" model on real rated online games.
// Usage: node tools/calibrate.mjs <database dump *.pgn.zst (may be a truncated prefix)> [maxGames]
// Reads games that carry server-side [%eval] annotations, computes each player's
// accuracy / ACPL with the same code the app uses, and prints the mean metrics per
// rating bucket. The app inverts that curve: "you played like an average X-rated player".
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { gameAccuracy, acpl, winPercent } from '../js/math.js';

const file = process.argv[2];
const maxGames = +(process.argv[3] || 60000);
const input = fs.createReadStream(file).pipe(zlib.createZstdDecompress()).on('error', () => {});
const rl = readline.createInterface({ input, crlfDelay: Infinity });

const samples = [];
let headers = {};
let used = 0;
const parseEval = (t) => (t.startsWith('#') ? { mate: parseInt(t.slice(1), 10) } : { cp: Math.round(parseFloat(t) * 100) });

function handle(moves) {
  if (!moves.includes('%eval')) return;
  const tc = headers.TimeControl || '-';
  const [base, inc] = tc.split('+').map(Number);
  if (!base) return;
  const est = base + 40 * inc;
  const speed = est < 180 ? 'bullet' : est < 480 ? 'blitz' : est < 1500 ? 'rapid' : 'classical';
  if (speed === 'bullet') return;
  const evals = [...moves.matchAll(/\[%eval ([^\]]+)\]/g)].map((m) => parseEval(m[1]));
  if (evals.length < 20) return;
  const scores = [{ cp: 20 }, ...evals];
  const wins = scores.map(winPercent);
  const acc = gameAccuracy(wins);
  const cpl = acpl(scores);
  const we = +headers.WhiteElo, be = +headers.BlackElo;
  if (!we || !be) return;
  samples.push({ speed, rating: we, opp: be, acc: acc.white, acpl: cpl.white, n: cpl.count.white });
  samples.push({ speed, rating: be, opp: we, acc: acc.black, acpl: cpl.black, n: cpl.count.black });
  used++;
}

try {
for await (const line of rl) {
  if (line.startsWith('[')) {
    const m = line.match(/^\[(\w+) "(.*)"\]$/);
    if (m) headers[m[1]] = m[2];
  } else if (line.startsWith('1.')) {
    handle(line);
    headers = {};
    if (used >= maxGames) break;
  }
}
} catch (e) { /* truncated archive: stop at the cut */ }

const buckets = new Map();
for (const s of samples) {
  const b = Math.max(600, Math.min(2800, Math.floor(s.rating / 100) * 100));
  if (!buckets.has(b)) buckets.set(b, []);
  buckets.get(b).push(s);
}
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
console.log(`games=${used} samples=${samples.length}`);
console.log('bucket\tn\tmeanAcc\tmedAcc\tmeanACPL\tmedACPL');
const table = [];
for (const b of [...buckets.keys()].sort((x, y) => x - y)) {
  const xs = buckets.get(b);
  if (xs.length < 30) continue;
  const row = { rating: b + 50, n: xs.length, meanAcc: mean(xs.map((x) => x.acc)), medAcc: median(xs.map((x) => x.acc)), meanAcpl: mean(xs.map((x) => x.acpl)), medAcpl: median(xs.map((x) => x.acpl)) };
  table.push(row);
  console.log([b, row.n, row.meanAcc.toFixed(1), row.medAcc.toFixed(1), row.meanAcpl.toFixed(1), row.medAcpl.toFixed(1)].join('\t'));
}
fs.writeFileSync(new URL('./calibration.json', import.meta.url), JSON.stringify(table, null, 1));
