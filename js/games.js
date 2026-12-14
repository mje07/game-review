// Game import: PGN text, lichess game links, lichess and chess.com usernames.
import { Chess } from '../vendor/chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function gameFromPgn(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn.trim());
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
  const player = (name, elo, title) => ({ name: name || '?', rating: parseInt(elo, 10) || null, title: title || null });
  return {
    startFen,
    moves,
    headers,
    white: player(headers.White, headers.WhiteElo, headers.WhiteTitle),
    black: player(headers.Black, headers.BlackElo, headers.BlackTitle),
    result: headers.Result || '*',
    site: headers.Site || '',
  };
}

/** Extract a lichess game id from a URL or bare id. */
export function lichessId(input) {
  const s = input.trim();
  const m = s.match(/lichess\.org\/(?:embed\/(?:game\/)?)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:[/?#]|$)/) || s.match(/^([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?$/);
  return m ? m[1] : null;
}

export async function fetchLichessGame(id) {
  const res = await fetch(`https://lichess.org/game/export/${id}?clocks=false&evals=false&literate=false`, { headers: { Accept: 'application/x-chess-pgn' } });
  if (res.status === 404) throw new Error('That lichess game was not found.');
  if (res.status === 429) throw new Error('Lichess is rate limiting requests; wait a minute and try again.');
  if (!res.ok) throw new Error(`Lichess returned ${res.status}.`);
  return res.text();
}

export async function fetchLichessUserGames(user, max = 20) {
  const res = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=${max}&pgnInJson=true&clocks=false&evals=false&opening=true`, { headers: { Accept: 'application/x-ndjson' } });
  if (res.status === 404) throw new Error('No lichess user by that name.');
  if (res.status === 429) throw new Error('Lichess is rate limiting requests; wait a minute and try again.');
  if (!res.ok) throw new Error(`Lichess returned ${res.status}.`);
  const text = await res.text();
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((g) => g.variant === 'standard' || g.variant === 'fromPosition').map((g) => ({
    source: 'lichess',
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

export async function fetchChessComGames(user, max = 20) {
  const u = encodeURIComponent(user.toLowerCase());
  const res = await fetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  if (res.status === 404) throw new Error('No chess.com user by that name.');
  if (!res.ok) throw new Error(`Chess.com returned ${res.status}.`);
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
    source: 'chess.com',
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
