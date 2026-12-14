// Builds data/openings.json from lichess-org/chess-openings TSV files (CC0).
// Usage: node tools/build-openings.mjs <dir containing a.tsv..e.tsv>
import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';
const dir = process.argv[2];
const epd = (fen) => fen.split(' ').slice(0, 4).join(' ');
const names = {};
const book = new Set();
for (const f of ['a', 'b', 'c', 'd', 'e']) {
  const lines = fs.readFileSync(path.join(dir, f + '.tsv'), 'utf8').split('\n').slice(1).filter(Boolean);
  for (const line of lines) {
    const [eco, name, pgn] = line.split('\t');
    const c = new Chess();
    const sans = pgn.replace(/\d+\.(\.\.)?/g, ' ').trim().split(/\s+/);
    for (const san of sans) { c.move(san); book.add(epd(c.fen())); }
    names[epd(c.fen())] = [eco, name];
  }
}
fs.writeFileSync('data/openings.json', JSON.stringify({ names, book: [...book] }));
console.log(Object.keys(names).length, 'named,', book.size, 'book positions');
