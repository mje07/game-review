import { Chessground } from '../vendor/chessground/chessground.js?v=139e6507ff';
import { Chess } from '../vendor/chess.js?v=139e6507ff';
import { Engine } from './engine.js?v=139e6507ff';
import { analyseGame, terminalOf } from './positions.js?v=139e6507ff';
import { buildReview, CLASSES, CLASS_ORDER, formatScore, formatLine, uciLineToSan, toWhite, forColor, situationFor } from './review.js?v=139e6507ff';
import { gameFromPgn, gameIdFromLink, fetchGameById, fetchUserGamesA, fetchUserGamesB, START_FEN } from './games.js?v=139e6507ff';
import { winPercent, expectedPoints } from './math.js?v=139e6507ff';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RETRYABLE = ['inaccuracy', 'mistake', 'blunder', 'miss'];
const KEY_CLASSES = ['brilliant', 'great', 'miss', 'mistake', 'blunder'];
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// ---------------------------------------------------------------- icons
// Classification icons are SVG so they look the same in every browser and font.
const STROKE = 'stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"';
const txt = (t, size) => `<text x="12" y="12.5" text-anchor="middle" dominant-baseline="central" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${size}" fill="#fff" letter-spacing="-0.6">${t}</text>`;
const STAR = '<polygon fill="#fff" points="12.00,5.20 13.82,9.89 18.85,10.18 14.95,13.36 16.23,18.22 12.00,15.50 7.77,18.22 9.05,13.36 5.15,10.18 10.18,9.89"/>';
const GLYPHS = {
  brilliant: txt('!!', 12.5),
  great: txt('!', 15),
  best: STAR,
  excellent: `<path d="M7.2 12.4l3.2 3.2 6.4-6.6" ${STROKE}/>`,
  good: `<path d="M7.2 12.4l3.2 3.2 6.4-6.6" ${STROKE}/>`,
  book: '<path fill="#fff" d="M5.8 7.6c0-.6.5-1 1-1h3.9c.6 0 1 .4 1 1v10c-.3-.4-.8-.7-1.3-.7H5.8zm12.4 0v9.3h-3.6c-.5 0-1 .3-1.3.7v-10c0-.6.4-1 1-1h3.9c.5 0 1 .4 1 1z"/>',
  forced: `<path d="M6.8 12h9.6M13 8.4l3.6 3.6-3.6 3.6" ${STROKE}/>`,
  inaccuracy: txt('?!', 12),
  mistake: txt('?', 15),
  miss: `<path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" ${STROKE}/>`,
  blunder: txt('??', 12),
  review: STAR,
  explore: `<circle cx="10.8" cy="10.8" r="4.2" ${STROKE}/><path d="M14 14l3.6 3.6" ${STROKE}/>`,
  opponent: '<circle cx="12" cy="9.2" r="3.2" fill="#fff"/><path fill="#fff" d="M6.4 18.2c.6-3.2 2.9-5 5.6-5s5 1.8 5.6 5z"/>',
};
const svgIcon = (glyph, color, title) => `<span class="cls-icon" title="${title}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="${color}"/>${glyph}</svg></span>`;
const icon = (cls) => svgIcon(GLYPHS[cls], CLASSES[cls].color, CLASSES[cls].label);
const moveNo = (m) => `${Math.ceil(m.ply / 2)}${m.color === 'w' ? '.' : '...'}`;
const fmtTime = (sec) => {
  if (sec == null) return '';
  if (sec < 10) return `${sec.toFixed(1)}s`;
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const fmtClock = (sec) => {
  if (sec == null) return '';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

// ---------------------------------------------------------------- state & settings
const state = {
  game: null, evals: null, review: null, ply: 0, orientation: 'white',
  side: null, // 'w' | 'b': the player whose moves are reviewed
  mode: 'idle', // idle | analysing | review | retry
  variation: null, // { basePly, fens:[], sans:[], ucis:[], idx }
  retry: null,
  live: null, // { fen, lines, done }
  source: null, // { type:'id', id } | { type:'pgn', pgn }
  pgn: null,
  depth: 15,
};

const settings = (() => { try { return JSON.parse(localStorage.getItem('gr-settings')) || {}; } catch { return {}; } })();
const saveSettings = () => { try { localStorage.setItem('gr-settings', JSON.stringify(settings)); } catch { /* private mode */ } };
if (settings.depth && [...$('sel-depth').options].some((o) => o.value === String(settings.depth))) $('sel-depth').value = String(settings.depth);
if (settings.showBest === false) $('chk-best').checked = false;
$('sel-depth').addEventListener('change', () => { settings.depth = +$('sel-depth').value; saveSettings(); });
$('chk-best').addEventListener('change', () => { settings.showBest = $('chk-best').checked; saveSettings(); render(); });

/** Usernames the person has reviewed as, so their side can be picked automatically. */
const myNames = () => new Set((settings.names || []).map((n) => n.toLowerCase()));
function rememberName(name) {
  if (!name || name === 'White' || name === 'Black') return;
  const names = (settings.names || []).filter((n) => n.toLowerCase() !== name.toLowerCase());
  settings.names = [name, ...names].slice(0, 10);
  saveSettings();
}

let book;
const bookReady = fetch('data/openings.json?v=139e6507ff').then((r) => r.json()).then((j) => { book = { names: j.names, book: new Set(j.book) }; });

let engine, liveEngine;
const getEngine = () => (engine ??= new Engine());
const getLive = () => (liveEngine ??= new Engine());

const cg = Chessground($('board'), {
  fen: START_FEN,
  coordinates: true,
  animation: { duration: 180 },
  movable: { free: false, color: undefined, showDests: true, events: { after: onUserMove } },
  premovable: { enabled: false },
  highlight: { lastMove: true, check: true },
  drawable: { enabled: true },
});
new ResizeObserver(() => { document.body.dispatchEvent(new Event('chessground.resize')); if (state.review) renderGraph(); }).observe($('board-wrap'));

// ---------------------------------------------------------------- import UI
// (Tab switching lives in an inline script in index.html so it works before this module loads.)

function setError(msg) { $('import-error').hidden = !msg; $('import-error').textContent = msg || ''; }

document.querySelector('[data-body="game"]').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = $('in-game').value.trim();
  if (!value) return setError('Paste a game link or ID first.');
  const id = gameIdFromLink(value);
  if (!id) return setError("That link isn't supported. Search by username instead, or paste the game's PGN.");
  loadById(id);
});
document.querySelector('[data-body="pgn"]').addEventListener('submit', (e) => {
  e.preventDefault();
  const pgn = $('in-pgn').value;
  if (!pgn.trim()) return setError('Paste a PGN first.');
  startReview(pgn, { type: 'pgn', pgn });
});
document.querySelector('[data-body="user"]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('in-user').value.trim();
  if (!name) return setError('Type a username first.');
  setError(null);
  $('game-list').innerHTML = '<li class="gl-meta">Loading games…</li>';
  // Look the name up on both supported sites and merge the results, newest first.
  const results = await Promise.allSettled([fetchUserGamesA(name), fetchUserGamesB(name)]);
  const games = results.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value).sort((a, b) => b.date - a.date).slice(0, 30);
  if (games.length) return renderGameList(games, name);
  $('game-list').innerHTML = '';
  const failure = results.find((r) => r.status === 'rejected' && !/No player/.test(r.reason?.message));
  setError(failure ? failure.reason.message : 'No games found for that username.');
});
if (settings.names?.[0]) $('in-user').value = settings.names[0];

function renderGameList(games, user) {
  const list = $('game-list');
  list.innerHTML = '';
  for (const g of games) {
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    const meWhite = g.white.toLowerCase() === user.toLowerCase();
    const me = meWhite ? { name: g.white, rating: g.whiteRating } : { name: g.black, rating: g.blackRating };
    const opp = meWhite ? { name: g.black, rating: g.blackRating } : { name: g.white, rating: g.whiteRating };
    const won = (g.result === '1-0' && meWhite) || (g.result === '0-1' && !meWhite);
    const lost = (g.result === '0-1' && meWhite) || (g.result === '1-0' && !meWhite);
    const outcome = won ? 'Won' : lost ? 'Lost' : 'Draw';
    li.innerHTML = `<span class="gl-players"><span class="dot ${meWhite ? 'w' : 'b'}"></span>vs ${esc(opp.name)} <span class="gl-rating">(${esc(opp.rating ?? '?')})</span></span>
      <span class="gl-result ${won ? 'won' : lost ? 'lost' : ''}">${outcome}</span>
      <span class="gl-meta">${esc(g.speed || '')} · ${g.date.toLocaleDateString()}${g.opening ? ' · ' + esc(g.opening) : ''}</span>`;
    const open = () => {
      rememberName(me.name);
      startReview(g.pgn, g.source === 'a' ? { type: 'id', id: g.id } : { type: 'pgn', pgn: g.pgn }, meWhite ? 'w' : 'b');
    };
    li.addEventListener('click', open);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    list.appendChild(li);
  }
}

async function loadById(id, side = null) {
  setError(null);
  try {
    const pgn = await fetchGameById(id);
    startReview(pgn, { type: 'id', id }, side);
  } catch (err) { setError(err.message || 'Could not load that game.'); }
}

$('btn-new').addEventListener('click', () => {
  $('import-card').hidden = !$('import-card').hidden;
  if (!$('import-card').hidden) $('import-card').scrollIntoView({ behavior: 'smooth' });
});

// Drop a .pgn file anywhere on the page.
document.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', async (e) => {
  document.body.classList.remove('dropping');
  const file = e.dataTransfer.files?.[0];
  if (!file) return;
  e.preventDefault();
  if (file.size > 5e6) return setError('That file is too big to be a single game.');
  const text = await file.text();
  $('in-pgn').value = text;
  startReview(text, { type: 'pgn', pgn: text });
});

// ---------------------------------------------------------------- analysis
let abort = null;
$('btn-cancel').addEventListener('click', () => { abort?.abort(); engine?.stop(); });

function cacheKey(game, depth) {
  const s = `${depth}|${game.startFen}|${game.moves.map((m) => m.uci).join(' ')}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `gr2:${h.toString(36)}:${s.length}`;
}
function cacheGet(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function cachePut(key, value) {
  const data = JSON.stringify(value);
  for (let attempt = 0; attempt < 2; attempt++) {
    try { localStorage.setItem(key, data); return; } catch {
      Object.keys(localStorage).filter((k) => /^gr\d:/.test(k)).forEach((k) => localStorage.removeItem(k));
    }
  }
}

/** Which side the person played: given, remembered by name, or asked. */
function knownSide(game, side) {
  if (side === 'w' || side === 'b') return side;
  const names = myNames();
  const w = names.has(game.white.name.toLowerCase()), b = names.has(game.black.name.toLowerCase());
  if (w && !b) return 'w';
  if (b && !w) return 'b';
  return null;
}

let sidePicked = null;
function askSide(game) {
  $('side-name-w').textContent = game.white.name;
  $('side-name-b').textContent = game.black.name;
  $('side-pick').hidden = false;
  return new Promise((resolve) => { sidePicked = resolve; });
}
document.querySelectorAll('[data-side]').forEach((b) => b.addEventListener('click', () => {
  const side = b.dataset.side;
  $('side-pick').hidden = true;
  rememberName(side === 'w' ? state.game.white.name : state.game.black.name);
  setSide(side);
  sidePicked?.(side);
  sidePicked = null;
}));

function setSide(side) {
  state.side = side;
  state.orientation = side === 'b' ? 'black' : 'white';
  updateUrl();
  renderPlayers();
  if (state.review) { renderReport(); renderMoves(); renderGraph(); }
  render();
}

function updateUrl() {
  const side = state.side ? `&side=${state.side}` : '';
  if (state.source?.type === 'id') history.replaceState(null, '', `?game=${state.source.id}${side}`);
  else if (state.source?.type === 'pgn') {
    const short = state.source.pgn.replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    history.replaceState(null, '', short.length < 2500 ? `?pgn=${encodeURIComponent(short)}${side}` : location.pathname);
  }
}

function shareUrl() {
  let url = location.origin + location.pathname;
  const side = state.side ? `&side=${state.side}` : '';
  if (state.source?.type === 'id') return `${url}?game=${state.source.id}${side}`;
  return `${url}?pgn=${encodeURIComponent(state.source.pgn.replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim())}${side}`;
}

async function startReview(pgn, source, side = null, depth = +$('sel-depth').value) {
  setError(null);
  let game;
  try { game = gameFromPgn(pgn); } catch (err) { return setError(/nvalid|expected/i.test(err.message || '') ? `Couldn't read that PGN: ${err.message}` : (err.message || "Couldn't read that PGN.")); }
  if (!game.moves.length) return setError('That game has no moves to review.');
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') return setError("This browser can't run the chess engine (it needs WebAssembly and Web Workers).");
  abort?.abort();
  sidePicked = null;
  abort = new AbortController();
  const known = knownSide(game, side);
  Object.assign(state, { game, evals: null, review: null, ply: 0, mode: 'analysing', variation: null, retry: null, source, pgn, depth, side: known, orientation: known === 'b' ? 'black' : 'white' });
  updateUrl();
  $('import-card').hidden = true;
  $('report-card').hidden = $('moves-card').hidden = $('coach-card').hidden = true;
  $('progress-card').hidden = false;
  $('side-pick').hidden = true;
  $('progress-fill').style.width = '0%';
  $('progress-text').textContent = 'Starting Stockfish…';
  renderPlayers();
  render();
  const sideReady = known ? Promise.resolve(known) : askSide(game);
  try {
    await bookReady;
    const key = cacheKey(game, depth);
    let evals = cacheGet(key);
    if (!evals) {
      const t0 = performance.now();
      evals = await analyseGame(game, getEngine(), {
        depth, signal: abort.signal,
        onProgress: (done, total) => {
          $('progress-fill').style.width = `${(done / total) * 100}%`;
          const elapsed = (performance.now() - t0) / 1000;
          const left = done > 3 ? Math.round((elapsed / done) * (total - done)) : null;
          $('progress-text').textContent = `Position ${done} of ${total} · depth ${depth}${left != null ? ` · about ${left}s left` : ''}`;
        },
      });
      cachePut(key, evals);
    }
    if (!state.side) $('progress-text').textContent = 'Analysis done. Which side were you?';
    const signal = abort.signal;
    await sideReady;
    if (signal.aborted) return;
    state.evals = evals;
    state.review = buildReview(game, evals, book);
    state.mode = 'review';
    $('progress-card').hidden = true;
    renderReport();
    renderMoves();
    renderGraph();
    $('report-card').hidden = $('moves-card').hidden = $('coach-card').hidden = false;
    goTo(0);
  } catch (err) {
    $('progress-card').hidden = true;
    $('import-card').hidden = false;
    state.mode = 'idle';
    if (err.name !== 'AbortError') {
      console.error(err);
      engine?.terminate();
      engine = null; // start a fresh engine next time
      setError(`Analysis failed: ${err.message}`);
    }
  }
}

// ---------------------------------------------------------------- helpers for "my" moves
const isMine = (m) => m && m.color === state.side;
const myMoves = () => state.review.moves.filter(isMine);
const myKeyMoments = () => myMoves().filter((m) => KEY_CLASSES.includes(m.cls)).map((m) => m.ply);
const sideKey = () => (state.side === 'w' ? 'white' : 'black');
const me = () => (state.side === 'w' ? state.game.white : state.game.black);
const opponent = () => (state.side === 'w' ? state.game.black : state.game.white);

// ---------------------------------------------------------------- board rendering
function currentFen() {
  if (state.retry) return state.retry.fen;
  if (state.variation && state.variation.idx > 0) return state.variation.fens[state.variation.idx - 1];
  const base = state.variation ? state.variation.basePly : state.ply;
  if (!state.game) return START_FEN;
  return base === 0 ? state.game.startFen : state.game.moves[base - 1].fenAfter;
}

function destsOf(chess) {
  const d = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!d.has(m.from)) d.set(m.from, []);
    d.get(m.from).push(m.to);
  }
  return d;
}

function squarePos(sq) {
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  const white = state.orientation === 'white';
  return { x: white ? f : 7 - f, y: white ? 7 - r : r };
}

const arrow = (uci, brush) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush });

function render() {
  const fen = currentFen();
  const chess = new Chess(fen);
  const turn = chess.turn() === 'w' ? 'white' : 'black';
  let lastMove;
  const shapes = [];
  let badge = null;
  const showBest = $('chk-best').checked;

  if (state.retry) {
    lastMove = state.retry.lastMove;
  } else if (state.variation && state.variation.idx > 0) {
    const u = state.variation.ucis[state.variation.idx - 1];
    lastMove = [u.slice(0, 2), u.slice(2, 4)];
    const best = state.live?.fen === fen ? state.live.lines?.[0]?.pv?.[0] : null;
    if (best && showBest) shapes.push(arrow(best, 'paleBlue'));
  } else if (state.review && state.ply > 0) {
    const m = state.review.moves[state.ply - 1];
    lastMove = [m.from, m.to];
    if (isMine(m)) {
      badge = { sq: m.to, cls: m.cls };
      if (showBest && m.bestUci && !m.isBest && !['book', 'forced'].includes(m.cls)) shapes.push(arrow(m.bestUci, 'green'));
      // Show how the opponent punishes a mistake.
      if (showBest && ['mistake', 'blunder'].includes(m.cls) && m.replyUci?.[0]) shapes.push(arrow(m.replyUci[0], 'paleRed'));
    }
  } else if (state.game && state.ply > 0) {
    const m = state.game.moves[state.ply - 1];
    lastMove = [m.from, m.to];
  }

  const canMove = state.mode === 'review' || state.mode === 'retry';
  const movableColor = state.retry ? (state.retry.solved || state.retry.checking ? undefined : turn) : canMove ? turn : undefined;
  cg.set({
    fen, orientation: state.orientation, turnColor: turn, lastMove: lastMove || undefined,
    check: chess.inCheck() ? turn : false,
    movable: { color: movableColor, dests: movableColor ? destsOf(chess) : new Map() },
  });
  cg.setAutoShapes(shapes);

  const b = $('badge');
  if (badge) {
    const { x, y } = squarePos(badge.sq);
    // Keep the badge inside the board on the right-hand file and top rank.
    b.style.left = `${Math.min((x + 1) / 8, 0.97) * 100}%`;
    b.style.top = `${Math.max(y / 8, 0.03) * 100}%`;
    b.innerHTML = icon(badge.cls);
    b.hidden = false;
  } else b.hidden = true;

  if (state.review) $('report-card').hidden = state.ply > 0 || !!state.variation || !!state.retry;
  renderPlayers();
  renderEvalBar();
  renderCoach();
  updateMoveHighlight();
  updateGraphCursor();
}

function displayedScore() {
  if (state.retry) return null;
  if (state.variation && state.variation.idx > 0) {
    const fen = currentFen();
    const t = terminalOf(fen);
    if (t === 'mate') return { mate: fen.split(' ')[1] === 'w' ? -0.5 : 0.5, terminal: fen.split(' ')[1] === 'w' ? '0-1' : '1-0' };
    if (t) return { cp: 0, terminal: '½-½' };
    if (state.live?.fen === fen && state.live.lines?.[0]) return toWhite(state.live.lines[0].score, fen);
    return null;
  }
  if (!state.review) return null;
  const base = state.variation ? state.variation.basePly : state.ply;
  return state.review.scores[base];
}

function renderEvalBar() {
  const s = displayedScore();
  const bar = $('evalbar');
  bar.classList.toggle('flipped', state.orientation === 'black');
  const val = $('evalbar-val');
  if (!s) { $('evalbar-white').style.height = '50%'; val.textContent = ''; return; }
  const w = winPercent(s);
  $('evalbar-white').style.height = `${w}%`;
  let text;
  if (s.terminal) text = s.terminal === '½-½' ? '½' : s.terminal;
  else if (s.mate !== undefined) text = `M${Math.abs(Math.round(s.mate))}`;
  else { const v = Math.abs(s.cp) / 100; text = v >= 9.95 ? String(Math.round(v)) : v.toFixed(1); }
  val.textContent = text;
  // The number sits at the leading side's end of the bar, in a colour that contrasts with that side's fill.
  const whiteAhead = w >= 50;
  const whiteAtBottom = state.orientation === 'white';
  val.className = `evalbar-val ${whiteAhead === whiteAtBottom ? 'at-bottom' : 'at-top'} ${whiteAhead ? 'on-white' : 'on-black'}`;
}

/** Material balance (white minus black) and captured pieces, from a FEN. */
function materialOf(fen) {
  const board = fen.split(' ')[0];
  const count = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of board) {
    const t = ch.toLowerCase();
    if (!(t in count.w)) continue;
    count[ch === t ? 'b' : 'w'][t]++;
  }
  const sum = (c) => Object.entries(c).reduce((s, [t, n]) => s + VALUE[t] * n, 0);
  return { diff: sum(count.w) - sum(count.b) };
}

function renderPlayers() {
  const g = state.game;
  const fen = currentFen();
  const { diff } = materialOf(fen);
  const ply = state.variation ? state.variation.basePly : state.ply;
  const clockAt = (color) => {
    if (!g?.moves[0]?.clock && g?.moves[0]?.clock !== 0) return null;
    for (let i = ply - 1; i >= 0; i--) if (g.moves[i].color === color) return g.moves[i].clock;
    const base = +(g.headers.TimeControl || '').split('+')[0];
    return base || null;
  };
  const side = (color) => {
    if (!g) return '';
    const p = color === 'w' ? g.white : g.black;
    const res = g.result === '1-0' ? (color === 'w' ? '1' : '0') : g.result === '0-1' ? (color === 'w' ? '0' : '1') : g.result === '1/2-1/2' ? '½' : '';
    const adv = color === 'w' ? diff : -diff;
    const you = state.side === color ? '<span class="you">You</span>' : '';
    const clock = clockAt(color);
    return `<span class="dot ${color}"></span>${p.title ? `<span class="title">${esc(p.title)}</span>` : ''}<span class="name">${esc(p.name)}</span>${p.rating ? `<span class="rating">(${p.rating})</span>` : ''}${you}${adv > 0 ? `<span class="material">+${adv}</span>` : ''}<span class="spacer"></span>${clock != null ? `<span class="clock">${fmtClock(clock)}</span>` : ''}<span class="result">${ply === g.moves.length ? res : ''}</span>`;
  };
  const whiteBottom = state.orientation === 'white';
  $('player-bottom').innerHTML = side(whiteBottom ? 'w' : 'b');
  $('player-top').innerHTML = side(whiteBottom ? 'b' : 'w');
}

// ---------------------------------------------------------------- coach
function howItEnded() {
  const { game, review } = state;
  const t = (game.termination || '').toLowerCase();
  const last = review.scores[review.scores.length - 1];
  if (game.result === '1/2-1/2') {
    if (last.terminal === '½-½') return ''; // stalemate, repetition or no material: the board shows it
    if (t.includes('time')) return ' on time';
    if (t.includes('repetition')) return ' by repetition';
    if (t.includes('stalemate')) return ' by stalemate';
    return ' by agreement';
  }
  if (last.terminal === '1-0' || last.terminal === '0-1') return ' by checkmate';
  if (t.includes('time')) return ' on time';
  if (t.includes('abandon')) return ' by abandonment';
  if (t.includes('resign') || t === 'normal') return ' by resignation';
  return '';
}

function summaryText() {
  const { review, game } = state;
  const mine = review.sides[sideKey()];
  const parts = [];
  const won = (game.result === '1-0') === (state.side === 'w');
  if (game.result === '1/2-1/2') parts.push(`You drew${howItEnded()}.`);
  else if (game.result === '*') parts.push('The game is unfinished.');
  else parts.push(`You ${won ? 'won' : 'lost'}${howItEnded()}.`);
  if (mine.accuracy != null) {
    const gr = mine.gameRating ? `, playing like a ${mine.gameRating.rating}-rated player` : '';
    parts.push(`Your accuracy was ${mine.accuracy.toFixed(1)}${gr}.`);
  }
  const brill = myMoves().filter((m) => m.cls === 'brilliant');
  const great = myMoves().filter((m) => m.cls === 'great');
  if (brill.length) parts.push(`You found ${brill.length === 1 ? 'a brilliant move' : `${brill.length} brilliant moves`}: ${brill.map((m) => `${moveNo(m)} ${m.san}`).join(', ')}.`);
  else if (great.length) parts.push(`You found ${great.length === 1 ? 'a great move' : `${great.length} great moves`}: ${great.map((m) => `${moveNo(m)} ${m.san}`).join(', ')}.`);
  const worst = myMoves().filter((m) => m.loss >= 0.1).sort((a, b) => b.loss - a.loss)[0];
  if (worst) parts.push(`Your costliest move was ${moveNo(worst)} ${worst.san} (${CLASSES[worst.cls].label.toLowerCase()}).`);
  else if (mine.accuracy != null) parts.push('You made no serious mistakes. Well played!');
  return parts.join(' ');
}

function actionButton(label, fn, primary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = primary ? 'primary' : 'ghost';
  b.textContent = label;
  b.addEventListener('click', fn);
  return b;
}

function opponentComment(m) {
  const opp = opponent().name;
  if (m.afterScore.terminal === '1-0' || m.afterScore.terminal === '0-1') return `${opp} plays ${m.san}, checkmate.`;
  if (m.afterScore.terminal) return `${opp} plays ${m.san}, and the game is drawn.`;
  if (m.cls === 'book') return `${opp} plays ${m.san}, a book move.`;
  if (m.cls === 'forced') return `${opp} plays ${m.san}, the only legal move.`;
  const where = situationFor(m.afterScore, state.side);
  if (['mistake', 'blunder', 'miss'].includes(m.cls)) return `${opp} plays ${m.san}, a ${m.cls === 'blunder' ? 'blunder' : 'mistake'}. Look for a way to punish it. ${where}`;
  if (m.cls === 'inaccuracy') return `${opp} plays ${m.san}, a slight inaccuracy. ${where}`;
  return `${opp} plays ${m.san}. ${where}`;
}

function renderCoach() {
  if (!state.review) return;
  const iconEl = $('coach-icon'), title = $('coach-title'), text = $('coach-text'), line = $('coach-line'), actions = $('coach-actions'), evalEl = $('coach-eval');
  actions.innerHTML = '';
  line.textContent = '';
  const s = displayedScore();
  // The eval chip is from your point of view.
  const mineScore = s && state.side ? forColor(s, state.side) : s;
  evalEl.textContent = mineScore ? formatScore(mineScore).replace('-', '−') : '';
  evalEl.hidden = !s;
  evalEl.title = 'Evaluation from your point of view';
  evalEl.classList.toggle('neg', !!s && winPercent(mineScore) < 50);

  if (state.retry) {
    const r = state.retry;
    iconEl.innerHTML = icon(r.solved && !r.revealed ? 'best' : r.move.cls);
    title.textContent = r.revealed ? 'Solution' : r.solved ? 'Solved!' : 'Retry: find a better move';
    text.textContent = r.message;
    if (r.solved || r.revealed) line.textContent = `Best: ${formatLine(r.move.fenBefore, r.move.bestLine)}`;
    if (!r.solved && !r.revealed) {
      actions.append(actionButton('Hint', () => {
        const c = new Chess(r.move.fenBefore);
        const piece = c.get(r.move.bestUci.slice(0, 2));
        const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
        r.message = `Hint: move your ${names[piece.type]}.`;
        cg.setAutoShapes([{ orig: r.move.bestUci.slice(0, 2), brush: 'green' }]);
        text.textContent = r.message;
      }));
      actions.append(actionButton('Show solution', () => {
        const c = new Chess(r.move.fenBefore);
        c.move(r.move.bestSan);
        Object.assign(r, { revealed: true, solved: true, fen: c.fen(), lastMove: [r.move.bestUci.slice(0, 2), r.move.bestUci.slice(2, 4)], message: `The best move was ${r.move.bestSan}.` });
        render();
      }));
    }
    const next = nextRetryable(r.move.ply);
    if (next) actions.append(actionButton('Next mistake ▶', () => startRetry(next), r.solved));
    actions.append(actionButton('Back to review', () => exitRetry(r.move.ply), !next && r.solved));
    return;
  }

  if (state.variation && state.variation.idx > 0) {
    const v = state.variation;
    iconEl.innerHTML = svgIcon(GLYPHS.explore, '#3692e7', 'Exploring');
    title.textContent = 'Exploring';
    const fen = currentFen();
    const startFen = v.basePly === 0 ? state.game.startFen : state.game.moves[v.basePly - 1].fenAfter;
    text.innerHTML = `<span class="explore-bar"><span class="line">${esc(formatLine(startFen, v.sans.slice(0, v.idx)))}</span></span>`;
    const lines = state.live?.fen === fen ? state.live.lines : null;
    const t = terminalOf(fen);
    if (t) line.textContent = t === 'mate' ? 'Checkmate.' : 'Draw.';
    else line.textContent = lines?.[0] ? `Engine (depth ${lines[0].depth}): ${formatLine(fen, uciLineToSan(fen, lines[0].pv, 8))}` : 'Engine thinking…';
    actions.append(actionButton('◀ Back to game', exitVariation, true));
    return;
  }

  const r = state.review;
  const keys = myKeyMoments();
  if (state.ply === 0) {
    iconEl.innerHTML = svgIcon(GLYPHS.review, '#81b64c', 'Game review');
    title.textContent = 'Game review';
    text.textContent = summaryText();
    const first = myMoves()[0];
    if (first) actions.append(actionButton('Start review ▶', () => goTo(first.ply), true));
    if (keys.length) actions.append(actionButton(`Key moments (${keys.length})`, () => goTo(keys[0])));
    if (myMoves().some((m) => RETRYABLE.includes(m.cls))) actions.append(actionButton('↻ Practise mistakes', () => startRetry(nextRetryable(0))));
    return;
  }
  const m = r.moves[state.ply - 1];
  const prevKey = [...keys].reverse().find((p) => p < state.ply);
  const nextKey = keys.find((p) => p > state.ply);
  const nextMine = myMoves().find((x) => x.ply > state.ply);
  if (!isMine(m)) {
    iconEl.innerHTML = svgIcon(GLYPHS.opponent, '#5f5c58', 'Opponent');
    title.textContent = `${moveNo(m)} ${m.san}`;
    text.textContent = opponentComment(m);
  } else {
    iconEl.innerHTML = icon(m.cls);
    title.textContent = `${moveNo(m)} ${m.san} · ${CLASSES[m.cls].label}`;
    text.textContent = m.comment;
    if (!m.isBest && m.bestLine.length && !['book', 'forced'].includes(m.cls)) line.textContent = `Best: ${formatLine(m.fenBefore, m.bestLine)}`;
    if (RETRYABLE.includes(m.cls) && m.bestUci) actions.append(actionButton('↻ Retry', () => startRetry(m.ply), true));
    if (!m.isBest && m.bestLine.length && !['book', 'forced'].includes(m.cls)) actions.append(actionButton('Show best line', () => playLine(m.ply - 1, m.bestUciLine)));
  }
  if (m.spent != null) line.textContent += `${line.textContent ? ' · ' : ''}${fmtTime(m.spent)} on this move`;
  if (nextMine) actions.append(actionButton('Next move ▶', () => goTo(nextMine.ply), !isMine(m) || !RETRYABLE.includes(m.cls)));
  if (prevKey) actions.append(actionButton('◀ Key moment', () => goTo(prevKey)));
  if (nextKey) actions.append(actionButton('Key moment ▶', () => goTo(nextKey)));
  actions.append(actionButton('Summary', () => goTo(0)));
}

// ---------------------------------------------------------------- navigation
function goTo(ply) {
  if (!state.game) return;
  state.variation = null;
  state.retry = null;
  if (state.mode === 'retry') state.mode = 'review';
  liveToken++;
  state.ply = Math.max(0, Math.min(state.game.moves.length, ply));
  render();
  scrollActiveMove();
}

function step(dir) {
  if (state.retry || !state.game) return;
  const v = state.variation;
  if (v) {
    const idx = v.idx + dir;
    if (idx <= 0) return exitVariation();
    if (idx > v.ucis.length) return;
    v.idx = idx;
    render();
    requestLive();
    return;
  }
  goTo(state.ply + dir);
}

function exitVariation() {
  if (!state.variation) return;
  const base = state.variation.basePly;
  state.variation = null;
  liveEngine?.stop();
  goTo(base);
}

document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => {
  const nav = b.dataset.nav;
  if (nav === 'prev') step(-1);
  else if (nav === 'next') step(1);
  else if (nav === 'first') goTo(0);
  else if (nav === 'last') goTo(state.game ? state.game.moves.length : 0);
}));

function flip() {
  state.orientation = state.orientation === 'white' ? 'black' : 'white';
  render();
}
$('btn-flip').addEventListener('click', flip);

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
  else if (e.key === 'ArrowUp' || e.key === 'Home') { goTo(0); e.preventDefault(); }
  else if (e.key === 'ArrowDown' || e.key === 'End') { goTo(state.game ? state.game.moves.length : 0); e.preventDefault(); }
  else if (e.key === 'f') flip();
  else if (e.key === 'Escape') { if (state.retry) exitRetry(state.retry.move.ply); else exitVariation(); }
});
$('board-wrap').addEventListener('wheel', (e) => {
  if (!state.review || state.retry) return;
  e.preventDefault();
  step(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

// ---------------------------------------------------------------- moves on the board
function onUserMove(orig, dest) {
  const fen = currentFen();
  const chess = new Chess(fen);
  const piece = chess.get(orig);
  const promotion = piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1') ? 'q' : undefined;
  let mv;
  try { mv = chess.move({ from: orig, to: dest, promotion }); } catch { render(); return; }
  const uci = orig + dest + (promotion || '');

  if (state.retry) return handleRetryMove(mv, uci, chess.fen());

  // Playing the game's own next move just steps forward.
  if (!state.variation && state.ply < state.game.moves.length && state.game.moves[state.ply].uci === uci) return goTo(state.ply + 1);
  if (!state.variation) state.variation = { basePly: state.ply, fens: [], sans: [], ucis: [], idx: 0 };
  const v = state.variation;
  v.fens.length = v.sans.length = v.ucis.length = v.idx;
  v.fens.push(chess.fen());
  v.sans.push(mv.san);
  v.ucis.push(uci);
  v.idx++;
  render();
  requestLive();
}

function playLine(basePly, ucis) {
  const fen0 = basePly === 0 ? state.game.startFen : state.game.moves[basePly - 1].fenAfter;
  const c = new Chess(fen0);
  const v = { basePly, fens: [], sans: [], ucis: [], idx: 0 };
  for (const u of ucis.slice(0, 10)) {
    try { const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); v.fens.push(c.fen()); v.sans.push(m.san); v.ucis.push(u); } catch { break; }
  }
  if (!v.ucis.length) return;
  v.idx = 1;
  state.variation = v;
  render();
  requestLive();
}

let liveToken = 0;
async function requestLive() {
  const fen = currentFen();
  if (state.live?.fen === fen && state.live.done) { render(); return; }
  const token = ++liveToken;
  const eng = getLive();
  eng.stop();
  if (terminalOf(fen)) return;
  state.live = { fen, lines: null, done: false };
  try {
    const res = await eng.analyse(fen, {
      depth: 18, multiPv: 1,
      onInfo: (lines) => {
        if (token !== liveToken) return;
        state.live = { fen, lines, done: false };
        if (lines[0].depth % 2 === 0 && currentFen() === fen) { renderEvalBar(); renderCoach(); if ($('chk-best').checked && lines[0].pv[0]) cg.setAutoShapes([arrow(lines[0].pv[0], 'paleBlue')]); }
      },
    });
    if (token !== liveToken) return;
    state.live = { fen, lines: res.lines, done: true };
    if (currentFen() === fen) render();
  } catch (err) {
    console.error(err);
    liveEngine?.terminate();
    liveEngine = null;
  }
}

// ---------------------------------------------------------------- retry mistakes
function nextRetryable(afterPly) {
  return myMoves().find((m) => m.ply > afterPly && RETRYABLE.includes(m.cls) && m.bestUci)?.ply;
}

function startRetry(ply) {
  if (!ply) return;
  const m = state.review.moves[ply - 1];
  state.variation = null;
  state.ply = ply;
  state.mode = 'retry';
  liveToken++;
  state.retry = { move: m, fen: m.fenBefore, lastMove: ply > 1 ? [state.game.moves[ply - 2].from, state.game.moves[ply - 2].to] : null, message: `You played ${m.san} here. Can you find something better?`, solved: false, tries: 0 };
  render();
}

function exitRetry(ply) {
  state.retry = null;
  state.mode = 'review';
  goTo(ply);
}

async function handleRetryMove(mv, uci, fenAfter) {
  const r = state.retry;
  const m = r.move;
  r.fen = fenAfter;
  r.lastMove = [mv.from, mv.to];
  r.tries++;
  const before = state.evals[m.ply - 1];
  const accept = (msg) => { r.solved = true; r.message = msg; render(); };
  const reset = () => setTimeout(() => { if (state.retry === r && !r.solved) { r.fen = m.fenBefore; r.lastMove = null; render(); } }, 900);
  if (uci === m.bestUci) return accept(`Correct! ${mv.san} is the best move.${r.tries === 1 ? ' First try!' : ''}`);
  if (uci === m.uci) {
    r.message = `${mv.san} is the move you played in the game. Try something else.`;
    render();
    return reset();
  }
  const second = before.lines?.[1];
  if (second && second.pv[0] === uci && expectedPoints(before.lines[0].score) - expectedPoints(second.score) <= 0.02) return accept(`Correct! ${mv.san} is excellent too. The engine slightly prefers ${m.bestSan}.`);
  r.checking = true;
  r.message = `Checking ${mv.san}…`;
  render();
  let ep;
  const t = terminalOf(fenAfter);
  if (t === 'mate') ep = 1;
  else if (t) ep = 0.5;
  else {
    liveToken++;
    liveEngine?.stop();
    try {
      const res = await getLive().analyse(fenAfter, { depth: 14, multiPv: 1 });
      ep = expectedPoints(forColor(toWhite(res.lines[0].score, fenAfter), m.color));
    } catch (err) {
      console.error(err);
      liveEngine?.terminate();
      liveEngine = null;
      r.checking = false;
      r.message = 'The engine stopped unexpectedly. Try the move again.';
      render();
      return reset();
    }
  }
  if (state.retry !== r) return;
  r.checking = false;
  const loss = m.epBest - ep;
  if (loss <= 0.02) return accept(`Correct! ${mv.san} works just as well. The engine's top choice was ${m.bestSan}.`);
  r.message = loss <= 0.05 ? `${mv.san} is good, but there's something stronger. Try again.`
    : loss < m.loss - 0.02 ? `${mv.san} is better than your game move, but not the best. Try again.`
      : `${mv.san} isn't it. Try again.`;
  render();
  reset();
}

// ---------------------------------------------------------------- report
function renderReport() {
  const { review, game } = state;
  const mine = review.sides[sideKey()];
  const p = me(), o = opponent();
  const gr = mine.gameRating
    ? `<span class="gr" title="${esc(`Your moves lost ${mine.acpl.toFixed(0)} centipawns on average, which matches an average online player rated about ${mine.gameRating.performance}.${p.rating ? ` That is blended with your ${p.rating} rating, because one game is a small sample.` : ''}`)}">${mine.gameRating.rating}</span>`
    : '<span class="gr" title="Too few moves to estimate">—</span>';
  const rows = CLASS_ORDER.map((c) => `<tr class="${mine.counts[c] === 0 ? 'zero' : ''}"><td class="lbl">${icon(c)} ${CLASSES[c].label}</td><td class="count" style="color:${CLASSES[c].color}">${mine.counts[c]}</td></tr>`).join('');
  const phase = (ph) => {
    const v = mine.phases[ph];
    const cell = v ? `<span class="phase-cell" title="${v.accuracy.toFixed(0)}% accuracy">${icon(v.cls)} <span class="phase-acc">${v.cls === 'book' ? 'Book' : `${v.accuracy.toFixed(0)}%`}</span></span>` : '<span class="muted">—</span>';
    return `<tr><td class="lbl">${ph[0].toUpperCase() + ph.slice(1)}</td><td>${cell}</td></tr>`;
  };
  const opening = review.opening ? `${esc(review.opening.name)} <span class="muted">(${esc(review.opening.eco)})</span>` : null;
  const depthOpts = [...$('sel-depth').options].map((o) => +o.value);
  const deeper = depthOpts.find((d) => d > state.depth);
  $('report').innerHTML = `
    <div class="report-who">
      <span class="dot ${state.side}"></span><span class="report-player">${esc(p.name)}</span>${p.rating ? `<span class="muted">(${p.rating})</span>` : ''}
      <span class="vs muted">vs ${esc(o.name)}${o.rating ? ` (${o.rating})` : ''}</span>
    </div>
    <div class="report-stats">
      <div class="stat"><span class="stat-lbl">Accuracy</span><span class="acc-box ${state.side}">${mine.accuracy != null ? mine.accuracy.toFixed(1) : '—'}</span></div>
      <div class="stat"><span class="stat-lbl">Game rating</span>${gr}</div>
    </div>
    <table>
      ${rows}
      <tr class="sep"><td class="lbl muted">Phase</td><td></td></tr>
      ${phase('opening')}${phase('middlegame')}${phase('endgame')}
    </table>
    ${opening ? `<p class="opening">Opening: ${opening}</p>` : ''}
    <div class="report-actions">
      <button type="button" class="primary" id="btn-start">Start review ▶</button>
      <button type="button" class="ghost" id="btn-share">Copy link</button>
    </div>
    <div class="report-links">
      <button type="button" class="link" id="btn-switch">I played ${state.side === 'w' ? 'Black' : 'White'} instead</button>
      ${deeper ? `<button type="button" class="link" id="btn-deeper">Analyse deeper (depth ${deeper})</button>` : ''}
    </div>
    <details><summary>How are these numbers worked out?</summary>
      <p>Each of your moves is judged by how much it changes your expected score, using chess.com's published thresholds: Excellent loses up to 2%, Good up to 5%, Inaccuracy up to 10%, Mistake up to 20%, and Blunder anything more. Brilliant means a sound sacrifice; Great means the only good move; Miss means not punishing your opponent's mistake.</p>
      <p>Accuracy is based on how much each move lowers your winning chances, weighted toward the critical moments. Game rating is the rating whose players, on average, lose as many centipawns per move as you did. It was fitted on 45,160 rated online games. One game is a small sample, so it is blended toward your real rating when that is known.</p>
      <p>Analysed at depth ${state.depth}.</p>
    </details>`;
  const first = myMoves()[0];
  $('btn-start').addEventListener('click', () => goTo(first ? first.ply : 1));
  $('btn-share').addEventListener('click', async () => {
    const url = shareUrl();
    try { await navigator.clipboard.writeText(url); $('btn-share').textContent = 'Copied!'; } catch { prompt('Copy this link', url); }
    setTimeout(() => { const b = $('btn-share'); if (b) b.textContent = 'Copy link'; }, 1500);
  });
  $('btn-switch').addEventListener('click', () => {
    const side = state.side === 'w' ? 'b' : 'w';
    rememberName(side === 'w' ? game.white.name : game.black.name);
    setSide(side);
  });
  $('btn-deeper')?.addEventListener('click', () => {
    $('sel-depth').value = String(deeper);
    settings.depth = deeper;
    saveSettings();
    startReview(state.pgn, state.source, state.side, deeper);
  });
}

// ---------------------------------------------------------------- move list
function renderMoves() {
  const el = $('moves');
  el.innerHTML = '';
  const moves = state.review.moves;
  const cell = (m) => {
    const d = document.createElement('div');
    const mine = isMine(m);
    d.className = `mv${mine ? ' mine' : ' theirs'}`;
    d.dataset.ply = m.ply;
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    const colored = mine && !['best', 'excellent', 'good', 'book', 'forced'].includes(m.cls);
    d.title = mine ? `${CLASSES[m.cls].label} · ${formatScore(forColor(m.afterScore, state.side))}` : `Opponent · ${formatScore(forColor(m.afterScore, state.side))}`;
    d.innerHTML = `${mine ? icon(m.cls) : '<span class="cls-icon blank"></span>'}<span class="san" style="${colored ? `color:${CLASSES[m.cls].color}` : ''}">${esc(m.san)}</span>${m.spent != null ? `<span class="spent">${fmtTime(m.spent)}</span>` : ''}`;
    d.addEventListener('click', () => goTo(m.ply));
    d.addEventListener('keydown', (e) => { if (e.key === 'Enter') goTo(m.ply); });
    return d;
  };
  let i = 0;
  if (moves[0]?.color === 'b') {
    el.insertAdjacentHTML('beforeend', `<div class="num">${+moves[0].fenBefore.split(' ')[5]}.</div><div class="mv empty">…</div>`);
    el.appendChild(cell(moves[0]));
    i = 1;
  }
  for (; i < moves.length; i += 2) {
    const num = +moves[i].fenBefore.split(' ')[5];
    el.insertAdjacentHTML('beforeend', `<div class="num">${num}.</div>`);
    el.appendChild(cell(moves[i]));
    if (moves[i + 1]) el.appendChild(cell(moves[i + 1]));
    else el.insertAdjacentHTML('beforeend', '<div></div>');
  }
  if (state.review.opening) $('moves-opening').textContent = `${state.review.opening.eco} · ${state.review.opening.name}`;
}

function updateMoveHighlight() {
  const ply = state.variation ? state.variation.basePly : state.ply;
  document.querySelectorAll('#moves .mv').forEach((d) => d.classList.toggle('active', +d.dataset.ply === ply));
}
function scrollActiveMove() {
  const a = document.querySelector('#moves .mv.active');
  const box = $('moves');
  if (!a) { box.scrollTop = 0; return; }
  const top = a.offsetTop - box.offsetTop;
  if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - a.offsetHeight) box.scrollTop = top - box.clientHeight / 2;
}

// ---------------------------------------------------------------- eval graph
function renderGraph() {
  const svg = $('graph');
  const W = Math.max(200, Math.round(svg.clientWidth || 448)), H = 110;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const { wins, moves } = state.review;
  const n = wins.length - 1;
  const X = (i) => (n ? (i / n) * W : 0);
  const Y = (w) => H - (w / 100) * H;
  let d = `M0,${H} `;
  wins.forEach((w, i) => { d += `L${X(i).toFixed(1)},${Y(w).toFixed(1)} `; });
  d += `L${W},${H} Z`;
  const phaseStarts = ['middlegame', 'endgame'].map((ph) => [ph, moves.find((m) => m.phase === ph)?.ply]).filter(([, p]) => p);
  const dots = moves.filter((m) => isMine(m) && KEY_CLASSES.includes(m.cls))
    .map((m) => `<circle cx="${X(m.ply).toFixed(1)}" cy="${Math.min(H - 5, Math.max(5, Y(wins[m.ply]))).toFixed(1)}" r="4.5" fill="${CLASSES[m.cls].color}" stroke="#262421" stroke-width="1.5"><title>${moveNo(m)} ${esc(m.san)} (${CLASSES[m.cls].label})</title></circle>`).join('');
  svg.innerHTML = `
    <rect x="0" y="0" width="${W}" height="${H}" fill="#403d39"/>
    <path d="${d}" fill="#f1f1f1"/>
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#8b8984" stroke-width="1" stroke-dasharray="3 3"/>
    ${phaseStarts.map(([ph, p]) => `<line x1="${X(p)}" y1="0" x2="${X(p)}" y2="${H}" stroke="#8b8984" stroke-width="1" stroke-dasharray="2 3"/><text x="${X(p) + 3}" y="10" class="phase-lbl">${ph === 'middlegame' ? 'Middlegame' : 'Endgame'}</text>`).join('')}
    <line id="graph-cursor" x1="0" y1="0" x2="0" y2="${H}" stroke="#3692e7" stroke-width="2"/>
    ${dots}`;
  svg.onclick = (e) => {
    const rect = svg.getBoundingClientRect();
    goTo(Math.round(((e.clientX - rect.left) / rect.width) * n));
  };
  updateGraphCursor();
}
function updateGraphCursor() {
  const c = document.getElementById('graph-cursor');
  if (!c || !state.review) return;
  const n = state.review.wins.length - 1;
  const W = +$('graph').getAttribute('viewBox').split(' ')[2];
  const ply = state.variation ? state.variation.basePly : state.ply;
  const x = n ? (ply / n) * W : 0;
  c.setAttribute('x1', x); c.setAttribute('x2', x);
}

// ---------------------------------------------------------------- boot
render();
const params = new URLSearchParams(location.search);
const sideParam = ['w', 'b'].includes(params.get('side')) ? params.get('side') : null;
if (params.get('game')) {
  const id = gameIdFromLink(params.get('game'));
  if (id) { $('in-game').value = id; loadById(id, sideParam); }
} else if (params.get('pgn')) {
  $('in-pgn').value = params.get('pgn');
  document.querySelector('[data-tab="pgn"]').click();
  startReview(params.get('pgn'), { type: 'pgn', pgn: params.get('pgn') }, sideParam);
}
window.__appReady = true;
if (/could not start/.test($('import-error').textContent)) setError(null);
