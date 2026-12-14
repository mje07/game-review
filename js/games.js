// Game import: PGN text, game links and usernames.
import { Chess } from '../vendor/chess.js?v=139e6507ff';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** Only the first game of a multi-game PGN file. */
function firstGame(pgn) {
  const text = pgn.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').trim();
  const parts = text.split(/\n\s*\n(?=\[Event )/);
  return parts[0].trim();
}

/** Seconds from a [%clk h:mm:ss(.f)] comment. */
const clockSeconds = (t) => t.split(':').reduce((acc, x) => acc * 60 + parseFloat(x), 0);

export function gameFromPgn(pgn) {
  const chess = new Chess();
  const text = firstGame(pgn);
  chess.loadPgn(text);
  const headers = chess.getHeaders ? chess.getHeaders() : chess.header();
  const variant = headers.Variant;
  if (variant && !/^(standard|from position)$/i.test(variant)) throw new Error(`${variant} games can't be reviewed; only standard chess is supported.`);
  const history = chess.history({ verbose: true });
  const startFen = history.length ? history[0].before : (headers.FEN || START_FEN);
  const moves = history.map((m) => ({
    san: m.san,
    uci: m.from + m.to + (m.promotion || ''),
    from: m.from,
    to: m.to,
    color: m.color,
    piece: m.piece,
    captured: m.captured || null,
    promotion: m.promotion || null,
    fenBefore: m.before,
    fenAfter: m.after,
    legalCount: new Chess(m.before).moves().length,
  }));
  // Clock times, when every move has one (both big sites export them).
  const clocks = [...text.replace(/^\[.*\]$/gm, '').matchAll(/\[%clk\s+([\d:.]+)\]/g)].map((m) => clockSeconds(m[1]));
  const [base, inc] = (headers.TimeControl || '').split('+').map(Number);
  if (clocks.length === moves.length && base > 0) {
    const last = { w: base, b: base };
    moves.forEach((m, i) => {
      m.clock = clocks[i];
      m.spent = Math.max(0, last[m.color] - clocks[i] + (inc || 0));
      last[m.color] = clocks[i];
    });
  }
  const clean = (n, fallback) => (!n || n === '?' ? fallback : n);
  const player = (name, elo, title, fallback) => ({ name: clean(name, fallback), rating: parseInt(elo, 10) || null, title: title || null });
  return {
    startFen,
    moves,
    headers,
    white: player(headers.White, headers.WhiteElo, headers.WhiteTitle, 'White'),
    black: player(headers.Black, headers.BlackElo, headers.BlackTitle, 'Black'),
    termination: headers.Termination || '',
    result: headers.Result || '*',
    site: headers.Site || '',
  };
}

/** Extract a game id from a game link or a bare id. */
export function gameIdFromLink(input) {
  const s = input.trim();
  const m = s.match(/lichess\.org\/(?:embed\/(?:game\/)?)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:[/?#]|$)/) || s.match(/^([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?$/);
  return m ? m[1] : null;
}

export async function fetchGameById(id) {
  const res = await fetch(`https://lichess.org/game/export/${id}?clocks=true&evals=false&literate=false`, { headers: { Accept: 'application/x-chess-pgn' } });
  if (res.status === 404) throw new Error('That game was not found.');
  if (res.status === 429) throw new Error('Too many requests right now; wait a minute and try again.');
  if (!res.ok) throw new Error(`The game server returned an error (${res.status}).`);
  return res.text();
}

export async function fetchUserGamesA(user, max = 20) {
  const res = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=${max}&pgnInJson=true&clocks=true&evals=false&opening=true`, { headers: { Accept: 'application/x-ndjson' } });
  if (res.status === 404) throw new Error('No player by that name.');
  if (res.status === 429) throw new Error('Too many requests right now; wait a minute and try again.');
  if (!res.ok) throw new Error(`The game server returned an error (${res.status}).`);
  const text = await res.text();
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((g) => g.variant === 'standard' || g.variant === 'fromPosition').map((g) => ({
    source: 'a',
    id: g.id,
    pgn: g.pgn,
    white: g.players.white.user?.name || (g.players.white.aiLevel ? `Stockfish level ${g.players.white.aiLevel}` : 'Anonymous'),
    black: g.players.black.user?.name || (g.players.black.aiLevel ? `Stockfish level ${g.players.black.aiLevel}` : 'Anonymous'),
    whiteRating: g.players.white.rating,
    blackRating: g.players.black.rating,
    result: g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½',
    speed: g.speed,
    date: new Date(g.createdAt),
    opening: g.opening?.name,
  }));
}

export async function fetchUserGamesB(user, max = 20) {
  const u = encodeURIComponent(user.toLowerCase());
  const res = await fetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  if (res.status === 404) throw new Error('No player by that name.');
  if (!res.ok) throw new Error(`The game server returned an error (${res.status}).`);
  const { archives } = await res.json();
  const games = [];
  for (const url of [...archives].reverse()) {
    const r = await fetch(url);
    if (!r.ok) break;
    const { games: gs } = await r.json();
    games.push(...gs.filter((g) => g.rules === 'chess' && g.pgn).reverse());
    if (games.length >= max) break;
  }
  const res2 = (g) => (g.white.result === 'win' ? '1-0' : g.black.result === 'win' ? '0-1' : '½-½');
  return games.slice(0, max).map((g) => ({
    source: 'b',
    id: g.url,
    pgn: g.pgn,
    white: g.white.username,
    black: g.black.username,
    whiteRating: g.white.rating,
    blackRating: g.black.rating,
    result: res2(g),
    speed: g.time_class,
    date: new Date(g.end_time * 1000),
    opening: (g.eco || '').split('/').pop().replace(/-/g, ' '),
  }));
}
