import { Chessground } from '../vendor/chessground/chessground.js?v=8cd21275c6';
import { Chess } from '../vendor/chess.js?v=8cd21275c6';
import { Engine } from './engine.js?v=8cd21275c6';
import { analyseGame, terminalOf } from './positions.js?v=8cd21275c6';
import { buildReview, CLASSES, CLASS_ORDER, formatScore, formatLine, uciLineToSan, toWhite, forColor } from './review.js?v=8cd21275c6';
import { gameFromPgn, gameIdFromLink, fetchGameById, fetchUserGamesA, fetchUserGamesB, START_FEN } from './games.js?v=8cd21275c6';
import { winPercent, expectedPoints } from './math.js?v=8cd21275c6';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RETRYABLE = ['inaccuracy', 'mistake', 'blunder', 'miss'];
// Classification icons are SVG so they look the same in every browser and font.
const STROKE = 'stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"';
const txt = (t, size) => `<text x="12" y="12.5" text-anchor="middle" dominant-baseline="central" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="${size}" fill="#fff" letter-spacing="-0.6">${t}</text>`;
const GLYPHS = {
  brilliant: txt('!!', 12.5),
  great: txt('!', 15),
  best: '<polygon fill="#fff" points="12.00,5.20 13.82,9.89 18.85,10.18 14.95,13.36 16.23,18.22 12.00,15.50 7.77,18.22 9.05,13.36 5.15,10.18 10.18,9.89"/>',
  excellent: `<path d="M7.2 12.4l3.2 3.2 6.4-6.6" ${STROKE}/>`,
  good: `<path d="M7.2 12.4l3.2 3.2 6.4-6.6" ${STROKE}/>`,
  book: '<path fill="#fff" d="M5.8 7.6c0-.6.5-1 1-1h3.9c.6 0 1 .4 1 1v10c-.3-.4-.8-.7-1.3-.7H5.8zm12.4 0v9.3h-3.6c-.5 0-1 .3-1.3.7v-10c0-.6.4-1 1-1h3.9c.5 0 1 .4 1 1z"/>',
  forced: `<path d="M6.8 12h9.6M13 8.4l3.6 3.6-3.6 3.6" ${STROKE}/>`,
  inaccuracy: txt('?!', 12),
  mistake: txt('?', 15),
  miss: `<path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" ${STROKE}/>`,
  blunder: txt('??', 12),
  review: '<polygon fill="#fff" points="12.00,5.20 13.82,9.89 18.85,10.18 14.95,13.36 16.23,18.22 12.00,15.50 7.77,18.22 9.05,13.36 5.15,10.18 10.18,9.89"/>',
  explore: `<circle cx="10.8" cy="10.8" r="4.2" ${STROKE}/><path d="M14 14l3.6 3.6" ${STROKE}/>`,
};
const svgIcon = (glyph, color, title) => `<span class="cls-icon" title="${title}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="${color}"/>${glyph}</svg></span>`;
const icon = (cls) => svgIcon(GLYPHS[cls], CLASSES[cls].color, CLASSES[cls].label);
const moveNo = (m) => `${Math.ceil(m.ply / 2)}${m.color === 'w' ? '.' : '...'}`;

const state = {
  game: null, evals: null, review: null, ply: 0, orientation: 'white',
  mode: 'idle', // idle | analysing | review | retry
  variation: null, // { basePly, fens:[], sans:[], ucis:[], idx }
  retry: null,
  live: null, // { fen, lines }
  source: null, // { type:'id', id } | { type:'pgn', pgn }
};

let book;
const bookReady = fetch('data/openings.json?v=8cd21275c6').then((r) => r.json()).then((j) => { book = { names: j.names, book: new Set(j.book) }; });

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

document.querySelector('[data-body="game"]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = gameIdFromLink($('in-game').value);
  if (!id) return setError("That link isn't supported. Try pasting the game's PGN instead.");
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
  if (!name) return;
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

function renderGameList(games, user) {
  const list = $('game-list');
  if (!games.length) { list.innerHTML = '<li class="gl-meta">No games found.</li>'; return; }
  list.innerHTML = '';
  for (const g of games) {
    const li = document.createElement('li');
    const meWhite = g.white.toLowerCase() === user.toLowerCase();
    const won = (g.result === '1-0' && meWhite) || (g.result === '0-1' && !meWhite);
    const lost = (g.result === '0-1' && meWhite) || (g.result === '1-0' && !meWhite);
    li.innerHTML = `<span class="gl-players">${esc(g.white)} (${esc(g.whiteRating ?? '?')}) – ${esc(g.black)} (${esc(g.blackRating ?? '?')})</span>
      <span class="gl-result" style="color:${won ? '#81b64c' : lost ? '#ff7769' : 'inherit'}">${esc(g.result)}</span>
      <span class="gl-meta">${esc(g.speed || '')} · ${g.date.toLocaleDateString()}${g.opening ? ' · ' + esc(g.opening) : ''}</span>`;
    li.addEventListener('click', () => startReview(g.pgn, g.source === 'a' ? { type: 'id', id: g.id } : { type: 'pgn', pgn: g.pgn }, meWhite ? 'white' : 'black'));
    list.appendChild(li);
  }
}

async function loadById(id) {
  setError(null);
  try {
    const pgn = await fetchGameById(id);
    startReview(pgn, { type: 'id', id });
  } catch (err) { setError(err.message || 'Could not load that game.'); }
}

$('btn-new').addEventListener('click', () => {
  $('import-card').hidden = !$('import-card').hidden;
  if (!$('import-card').hidden) $('import-card').scrollIntoView({ behavior: 'smooth' });
});

// ---------------------------------------------------------------- analysis
let abort = null;
$('btn-cancel').addEventListener('click', () => { abort?.abort(); engine?.stop(); });

function cacheKey(game, depth) {
  const s = `${depth}|${game.startFen}|${game.moves.map((m) => m.uci).join(' ')}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `gr1:${h.toString(36)}:${s.length}`;
}
function cacheGet(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function cachePut(key, value) {
  const data = JSON.stringify(value);
  for (let attempt = 0; attempt < 2; attempt++) {
    try { localStorage.setItem(key, data); return; } catch {
      Object.keys(localStorage).filter((k) => k.startsWith('gr1:')).forEach((k) => localStorage.removeItem(k));
    }
  }
}

async function startReview(pgn, source, orientation = 'white') {
  setError(null);
  let game;
  try { game = gameFromPgn(pgn); } catch (err) { return setError(err.message?.includes('Invalid') || err.message?.includes('nvalid') ? `Couldn't read that PGN: ${err.message}` : (err.message || "Couldn't read that PGN.")); }
  if (!game.moves.length) return setError('That game has no moves.');
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') return setError("This browser can't run the chess engine (it needs WebAssembly and Web Workers).");
  abort?.abort();
  abort = new AbortController();
  const depth = +$('sel-depth').value;
  Object.assign(state, { game, evals: null, review: null, ply: 0, mode: 'analysing', variation: null, retry: null, source, orientation });
  if (source.type === 'id') history.replaceState(null, '', `?game=${source.id}`);
  else {
    const short = source.pgn.replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    history.replaceState(null, '', short.length < 2500 ? `?pgn=${encodeURIComponent(short)}` : location.pathname);
  }
  $('import-card').hidden = true;
  $('report-card').hidden = $('moves-card').hidden = $('coach-card').hidden = true;
  $('progress-card').hidden = false;
  $('progress-fill').style.width = '0%';
  $('progress-text').textContent = 'Starting Stockfish…';
  renderPlayers();
  render();
  try {
    await bookReady;
    const key = cacheKey(game, depth);
    let evals = cacheGet(key);
    if (!evals) {
      const t0 = performance.now();
      evals = await analyseGame(game, getEngine(), {
        depth, signal: abort.signal,
        onProgress: (done, total) => {
          const pct = (done / total) * 100;
          $('progress-fill').style.width = `${pct}%`;
          const elapsed = (performance.now() - t0) / 1000;
          const left = done > 3 ? Math.round((elapsed / done) * (total - done)) : null;
          $('progress-text').textContent = `Position ${done} of ${total} · depth ${depth}${left != null ? ` · about ${left}s left` : ''}`;
        },
      });
      cachePut(key, evals);
    }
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

function render() {
  const fen = currentFen();
  const chess = new Chess(fen);
  const turn = chess.turn() === 'w' ? 'white' : 'black';
  let lastMove;
  const shapes = [];
  let badge = null;

  if (state.retry) {
    lastMove = state.retry.lastMove;
  } else if (state.variation && state.variation.idx > 0) {
    const u = state.variation.ucis[state.variation.idx - 1];
    lastMove = [u.slice(0, 2), u.slice(2, 4)];
    const best = state.live?.fen === fen ? state.live.lines?.[0]?.pv?.[0] : null;
    if (best && $('chk-best').checked) shapes.push({ orig: best.slice(0, 2), dest: best.slice(2, 4), brush: 'paleBlue' });
  } else if (state.review && state.ply > 0) {
    const m = state.review.moves[state.ply - 1];
    lastMove = [m.from, m.to];
    badge = { sq: m.to, cls: m.cls };
    if ($('chk-best').checked && m.bestUci && !m.isBest && !['book', 'forced'].includes(m.cls)) {
      shapes.push({ orig: m.bestUci.slice(0, 2), dest: m.bestUci.slice(2, 4), brush: 'green' });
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
    b.style.left = `${((x + 1) / 8) * 100}%`;
    b.style.top = `${(y / 8) * 100}%`;
    b.innerHTML = icon(badge.cls);
    b.hidden = false;
  } else b.hidden = true;

  if (state.review) $('report-card').hidden = state.ply > 0 || !!state.variation || !!state.retry;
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

function renderPlayers() {
  const g = state.game;
  const side = (color) => {
    if (!g) return '';
    const p = color === 'w' ? g.white : g.black;
    const res = g.result === '1-0' ? (color === 'w' ? '1' : '0') : g.result === '0-1' ? (color === 'w' ? '0' : '1') : g.result === '1/2-1/2' ? '½' : '';
    return `<span class="dot ${color}"></span>${p.title ? `<span class="title">${esc(p.title)}</span>` : ''}<span class="name">${esc(p.name)}</span>${p.rating ? `<span class="rating">(${p.rating})</span>` : ''}<span class="result">${res}</span>`;
  };
  const whiteBottom = state.orientation === 'white';
  $('player-bottom').innerHTML = side(whiteBottom ? 'w' : 'b');
  $('player-top').innerHTML = side(whiteBottom ? 'b' : 'w');
}

// ---------------------------------------------------------------- coach
function summaryText() {
  const { review, game } = state;
  const W = review.sides.white, B = review.sides.black;
  const parts = [];
  const res = game.result === '1-0' ? `${game.white.name} won` : game.result === '0-1' ? `${game.black.name} won` : game.result.startsWith('1/2') ? 'The game was drawn' : 'The game is unfinished';
  parts.push(`${res}.`);
  if (W.accuracy != null && B.accuracy != null) {
    const better = W.accuracy >= B.accuracy ? game.white.name : game.black.name;
    parts.push(`${better} played more accurately (${W.accuracy.toFixed(1)} vs ${B.accuracy.toFixed(1)}).`);
  }
  const turning = [...review.moves].filter((m) => m.loss >= 0.1).sort((a, b) => b.loss - a.loss)[0];
  if (turning) parts.push(`The biggest swing was ${moveNo(turning)} ${turning.san}, a ${CLASSES[turning.cls].label.toLowerCase()}.`);
  const brill = review.moves.filter((m) => m.cls === 'brilliant');
  if (brill.length) parts.push(`Look out for ${brill.map((m) => `${moveNo(m)} ${m.san}`).join(', ')}: brilliant!`);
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

function renderCoach() {
  if (!state.review) return;
  const iconEl = $('coach-icon'), title = $('coach-title'), text = $('coach-text'), line = $('coach-line'), actions = $('coach-actions'), evalEl = $('coach-eval');
  actions.innerHTML = '';
  line.textContent = '';
  const s = displayedScore();
  evalEl.textContent = s ? formatScore(s) : '';
  evalEl.hidden = !s;
  evalEl.classList.toggle('neg', !!s && winPercent(s) < 50);

  if (state.retry) {
    const r = state.retry;
    const who = r.move.color === 'w' ? 'White' : 'Black';
    iconEl.innerHTML = icon(r.solved ? 'best' : r.move.cls);
    title.textContent = r.revealed ? 'Solution' : r.solved ? 'Solved!' : `Retry: find a better move for ${who}`;
    text.textContent = r.message;
    if (r.solved || r.revealed) line.textContent = `Best: ${formatLine(r.move.fenBefore, r.move.bestLine)}`;
    if (!r.solved && !r.revealed) actions.append(actionButton('Show solution', () => {
      const c = new Chess(r.move.fenBefore);
      c.move(r.move.bestSan);
      Object.assign(r, { revealed: true, solved: true, fen: c.fen(), lastMove: [r.move.bestUci.slice(0, 2), r.move.bestUci.slice(2, 4)], message: `The best move was ${r.move.bestSan}. ${r.move.comment.split('. ').slice(1).join('. ')}`.trim() });
      render();
    }));
    const next = nextRetryable(r.move.ply, r.move.color);
    if (next) actions.append(actionButton('Next mistake ▶', () => startRetry(next), r.solved));
    actions.append(actionButton('Back to review', () => exitRetry(r.move.ply)));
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
    if (terminalOf(fen)) line.textContent = terminalOf(fen) === 'mate' ? 'Checkmate.' : 'Draw.';
    else line.textContent = lines?.[0] ? `Engine (d${lines[0].depth}): ${formatLine(fen, uciLineToSan(fen, lines[0].pv, 8))}` : 'Engine thinking…';
    actions.append(actionButton('◀ Back to game', exitVariation, true));
    return;
  }

  const r = state.review;
  if (state.ply === 0) {
    iconEl.innerHTML = svgIcon(GLYPHS.review, '#81b64c', 'Game review');
    title.textContent = 'Game review';
    text.textContent = summaryText();
    actions.append(actionButton('Start review ▶', () => goTo(1), true));
    if (r.keyMoments.length) actions.append(actionButton('Key moments', () => goTo(r.keyMoments[0])));
    return;
  }
  const m = r.moves[state.ply - 1];
  iconEl.innerHTML = icon(m.cls);
  title.textContent = `${moveNo(m)} ${m.san} · ${CLASSES[m.cls].label}`;
  text.textContent = m.comment;
  if (!m.isBest && m.bestLine.length && !['book', 'forced'].includes(m.cls)) line.textContent = `Best: ${formatLine(m.fenBefore, m.bestLine)}`;
  else if (m.replyLine.length && m.cls !== 'book') line.textContent = `Engine: ${formatLine(m.fenAfter, m.replyLine)}`;
  const prevKey = [...r.keyMoments].reverse().find((p) => p < state.ply);
  const nextKey = r.keyMoments.find((p) => p > state.ply);
  if (RETRYABLE.includes(m.cls) && m.bestUci) actions.append(actionButton('↻ Retry', () => startRetry(m.ply), true));
  if (!m.isBest && m.bestLine.length && !['book', 'forced'].includes(m.cls)) actions.append(actionButton('Show best line', () => playLine(m.ply - 1, m.bestUciLine)));
  if (prevKey) actions.append(actionButton('◀ Key moment', () => goTo(prevKey)));
  actions.append(actionButton('Report', () => goTo(0)));
  if (nextKey) actions.append(actionButton('Key moment ▶', () => goTo(nextKey)));
  if (!nextKey && !prevKey && state.ply < r.moves.length) actions.append(actionButton('Next ▶', () => goTo(state.ply + 1)));
}

// ---------------------------------------------------------------- navigation
function goTo(ply) {
  if (!state.game) return;
  state.variation = null;
  state.retry = null;
  if (state.mode === 'retry') state.mode = 'review';
  state.ply = Math.max(0, Math.min(state.game.moves.length, ply));
  render();
  scrollActiveMove();
}

function step(dir) {
  if (state.retry) return;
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
  getLive().stop();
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
  renderPlayers();
  render();
}
$('btn-flip').addEventListener('click', flip);
$('chk-best').addEventListener('change', render);

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
  else if (e.key === 'Home') goTo(0);
  else if (e.key === 'End') goTo(state.game ? state.game.moves.length : 0);
  else if (e.key === 'f') flip();
  else if (e.key === 'Escape') { if (state.retry) exitRetry(state.retry.move.ply); else exitVariation(); }
});
$('board-wrap').addEventListener('wheel', (e) => {
  if (!state.review) return;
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
  const res = await eng.analyse(fen, {
    depth: 18, multiPv: 1,
    onInfo: (lines) => {
      if (token !== liveToken) return;
      state.live = { fen, lines, done: false };
      if (lines[0].depth % 2 === 0) { renderEvalBar(); renderCoach(); cg.setAutoShapes($('chk-best').checked && lines[0].pv[0] ? [{ orig: lines[0].pv[0].slice(0, 2), dest: lines[0].pv[0].slice(2, 4), brush: 'paleBlue' }] : []); }
    },
  });
  if (token !== liveToken) return;
  state.live = { fen, lines: res.lines, done: true };
  if (currentFen() === fen) render();
}

// ---------------------------------------------------------------- retry mistakes
function nextRetryable(afterPly, color) {
  return state.review.moves.find((m) => m.ply > afterPly && m.color === color && RETRYABLE.includes(m.cls) && m.bestUci)?.ply;
}

function startRetry(ply) {
  const m = state.review.moves[ply - 1];
  state.variation = null;
  state.ply = ply;
  state.mode = 'retry';
  const who = m.color === 'w' ? 'White' : 'Black';
  state.retry = { move: m, fen: m.fenBefore, lastMove: ply > 1 ? [state.game.moves[ply - 2].from, state.game.moves[ply - 2].to] : null, message: `${who} played ${m.san} here. Can you find something better?`, solved: false };
  if (state.orientation[0] !== m.color) { state.orientation = m.color === 'w' ? 'white' : 'black'; renderPlayers(); }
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
  const before = state.evals[m.ply - 1];
  const accept = (msg) => { r.solved = true; r.message = msg; render(); };
  if (uci === m.bestUci) return accept(`Correct! ${mv.san} is the best move.`);
  if (uci === m.uci) {
    r.message = `${mv.san} is what was played in the game. Try something else.`;
    render();
    return setTimeout(() => { if (state.retry === r && !r.solved) { r.fen = m.fenBefore; r.lastMove = null; render(); } }, 900);
  }
  const second = before.lines?.[1];
  if (second && second.pv[0] === uci && expectedPoints(before.lines[0].score) - expectedPoints(second.score) <= 0.02) return accept(`Correct! ${mv.san} is an excellent move too. The engine's top choice was ${m.bestSan}.`);
  r.checking = true;
  r.message = `Checking ${mv.san}…`;
  render();
  let ep;
  const t = terminalOf(fenAfter);
  if (t === 'mate') ep = 1;
  else if (t) ep = 0.5;
  else {
    getLive().stop();
    liveToken++;
    const res = await getLive().analyse(fenAfter, { depth: 14, multiPv: 1 });
    ep = expectedPoints(forColor(toWhite(res.lines[0].score, fenAfter), m.color));
  }
  if (state.retry !== r) return;
  r.checking = false;
  const loss = m.epBest - ep;
  if (loss <= 0.02) return accept(`Correct! ${mv.san} works just as well. The engine's top choice was ${m.bestSan}.`);
  r.message = loss <= 0.05 ? `${mv.san} is good, but there's something stronger. Try again.` : loss < m.loss ? `${mv.san} is better than the game move, but not the best. Try again.` : `${mv.san} isn't it. Try again.`;
  render();
  setTimeout(() => { if (state.retry === r && !r.solved) { r.fen = m.fenBefore; r.lastMove = null; render(); } }, 900);
}

// ---------------------------------------------------------------- report
function renderReport() {
  const { review, game } = state;
  const W = review.sides.white, B = review.sides.black;
  const gr = (side, player) => {
    if (!side.gameRating) return '<span class="gr">—</span>';
    const tip = `Your moves averaged ${side.acpl.toFixed(0)} centipawns lost, which matches an average online player rated about ${side.gameRating.performance}.` + (player.rating ? ` Blended with the ${player.rating} rating because a single game is a small sample.` : '');
    return `<span class="gr" title="${esc(tip)}">${side.gameRating.rating}</span>`;
  };
  const rows = CLASS_ORDER.map((c) => `<tr class="${W.counts[c] + B.counts[c] === 0 ? 'zero' : ''}"><td class="lbl">${icon(c)} ${CLASSES[c].label}</td><td class="count" style="color:${CLASSES[c].color}">${W.counts[c]}</td><td class="count" style="color:${CLASSES[c].color}">${B.counts[c]}</td></tr>`).join('');
  const phase = (ph) => {
    const cell = (s) => (s.phases[ph] ? `<span title="${s.phases[ph].accuracy.toFixed(0)}% accuracy">${icon(s.phases[ph].cls)}</span>` : '<span style="color:#8b8984">—</span>');
    return `<tr><td class="lbl">${ph[0].toUpperCase() + ph.slice(1)}</td><td>${cell(W)}</td><td>${cell(B)}</td></tr>`;
  };
  const opening = review.opening ? `${esc(review.opening.name)} (${esc(review.opening.eco)})` : null;
  $('report').innerHTML = `
    <div class="report-head">
      <span></span><span class="report-player" title="${esc(game.white.name)}">${esc(game.white.name)}</span><span class="report-player" title="${esc(game.black.name)}">${esc(game.black.name)}</span>
      <span class="lbl">Accuracy</span><span><span class="acc-box w">${W.accuracy != null ? W.accuracy.toFixed(1) : '—'}</span></span><span><span class="acc-box b">${B.accuracy != null ? B.accuracy.toFixed(1) : '—'}</span></span>
      <span class="lbl">Game rating</span><span>${gr(W, game.white)}</span><span>${gr(B, game.black)}</span>
    </div>
    <table>
      ${rows}
      <tr class="sep"><td class="lbl" style="color:#8b8984">Phase</td><td></td><td></td></tr>
      ${phase('opening')}${phase('middlegame')}${phase('endgame')}
    </table>
    ${opening ? `<p class="opening">Opening: ${opening}</p>` : ''}
    <div class="report-actions">
      <button type="button" class="primary" id="btn-start">Start review ▶</button>
      <button type="button" class="ghost" id="btn-share">Copy link</button>
    </div>
    <details><summary>How are these numbers worked out?</summary>
      <p>Accuracy is based on how much each move lowers your winning chances, weighted toward the critical moments. Moves are classified by how much they change your expected score, using chess.com's published thresholds: Excellent up to 2%, Good to 5%, Inaccuracy to 10%, Mistake to 20%, Blunder above that. Brilliant means a sound sacrifice the engine approves of; Great means the only good move; Miss means failing to punish the opponent's mistake.</p>
      <p>Game rating is the rating whose players, on average, lose the same number of centipawns per move. The curve was fitted on 45,160 rated online games (90,320 player-games) with engine analysis. Over a few dozen moves this number is noisy, so it is blended toward the player's real rating when one is known.</p>
    </details>`;
  $('btn-start').addEventListener('click', () => goTo(1));
  $('btn-share').addEventListener('click', async () => {
    let url = location.origin + location.pathname;
    if (state.source?.type === 'id') url += `?game=${state.source.id}`;
    else url += `?pgn=${encodeURIComponent(state.source.pgn.replace(/\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim())}`;
    try { await navigator.clipboard.writeText(url); $('btn-share').textContent = 'Copied!'; } catch { prompt('Copy this link', url); }
    setTimeout(() => { const b = $('btn-share'); if (b) b.textContent = 'Copy link'; }, 1500);
  });
}

// ---------------------------------------------------------------- move list
function renderMoves() {
  const el = $('moves');
  el.innerHTML = '';
  const moves = state.review.moves;
  const quiet = ['best', 'excellent', 'good', 'book', 'forced'];
  const cell = (m) => {
    const d = document.createElement('div');
    d.className = `mv${['excellent', 'good', 'forced'].includes(m.cls) ? ' quiet' : ''}`;
    d.dataset.ply = m.ply;
    d.innerHTML = `${icon(m.cls)}<span style="${quiet.includes(m.cls) ? '' : `color:${CLASSES[m.cls].color}`}">${esc(m.san)}</span>`;
    d.addEventListener('click', () => goTo(m.ply));
    return d;
  };
  let i = 0;
  if (moves[0]?.color === 'b') {
    el.insertAdjacentHTML('beforeend', `<div class="num">${Math.ceil(moves[0].ply / 2)}.</div><div class="mv">…</div>`);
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
}

function updateMoveHighlight() {
  const ply = state.variation ? state.variation.basePly : state.ply;
  document.querySelectorAll('#moves .mv').forEach((d) => d.classList.toggle('active', +d.dataset.ply === ply));
}
function scrollActiveMove() {
  const a = document.querySelector('#moves .mv.active');
  if (a) { const box = $('moves'); box.scrollTop = a.offsetTop - box.offsetTop - box.clientHeight / 2; }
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
  const phaseStarts = ['middlegame', 'endgame'].map((ph) => moves.find((m) => m.phase === ph)?.ply).filter(Boolean);
  const dots = moves.filter((m) => ['brilliant', 'great', 'miss', 'mistake', 'blunder'].includes(m.cls))
    .map((m) => `<circle cx="${X(m.ply).toFixed(1)}" cy="${Y(wins[m.ply]).toFixed(1)}" r="4" fill="${CLASSES[m.cls].color}" stroke="#262421" stroke-width="1"><title>${moveNo(m)} ${esc(m.san)} (${CLASSES[m.cls].label})</title></circle>`).join('');
  svg.innerHTML = `
    <rect x="0" y="0" width="${W}" height="${H}" fill="#403d39"/>
    <path d="${d}" fill="#f1f1f1"/>
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#8b8984" stroke-width="1" stroke-dasharray="3 3"/>
    ${phaseStarts.map((p) => `<line x1="${X(p)}" y1="0" x2="${X(p)}" y2="${H}" stroke="#8b8984" stroke-width="1" stroke-dasharray="2 3"/>`).join('')}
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
renderPlayers();
render();
const params = new URLSearchParams(location.search);
if (params.get('game')) {
  const id = gameIdFromLink(params.get('game'));
  if (id) { $('in-game').value = id; loadById(id); }
} else if (params.get('pgn')) {
  $('in-pgn').value = params.get('pgn');
  document.querySelector('[data-tab="pgn"]').click();
  startReview(params.get('pgn'), { type: 'pgn', pgn: params.get('pgn') });
}
window.__appReady = true;
if (/could not start/.test($('import-error').textContent)) setError(null);
