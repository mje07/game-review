// Thin UCI wrapper around Stockfish 19 (WASM, single-threaded so it runs on
// GitHub Pages without cross-origin isolation headers).

export class Engine {
  constructor(url = 'vendor/stockfish/stockfish-19-lite-single.js') {
    this.worker = new Worker(url);
    this.listeners = new Set();
    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const l of [...this.listeners]) l(line);
    };
    this.queue = Promise.resolve();
    this.multiPv = 1;
    this.ready = this.#init();
  }

  #send(cmd) { this.worker.postMessage(cmd); }

  #waitFor(pred) {
    return new Promise((resolve) => {
      const l = (line) => { if (pred(line)) { this.listeners.delete(l); resolve(line); } };
      this.listeners.add(l);
    });
  }

  async #init() {
    const ok = this.#waitFor((l) => l === 'uciok');
    this.#send('uci');
    await ok;
    this.#send('setoption name Hash value 64');
    await this.isReady();
  }

  async isReady() {
    const p = this.#waitFor((l) => l === 'readyok');
    this.#send('isready');
    await p;
  }

  /**
   * Analyse a FEN. Resolves to { lines: [{ score:{cp|mate} (side to move POV), pv:[uci], depth }], bestmove }.
   * Calls are serialised. onInfo(lines) streams partial results.
   */
  analyse(fen, { depth = 16, multiPv = 2, movetime, onInfo } = {}) {
    const run = async () => {
      await this.ready;
      if (multiPv !== this.multiPv) {
        this.#send(`setoption name MultiPV value ${multiPv}`);
        this.multiPv = multiPv;
      }
      const lines = [];
      const handler = (line) => {
        if (!line.startsWith('info') || !line.includes(' pv ')) return;
        const m = line.match(/ depth (\d+).* multipv (\d+).* score (cp|mate) (-?\d+)(?: (?:upperbound|lowerbound))?.* pv (.+)$/);
        if (!m) return;
        if (/ (upper|lower)bound/.test(line)) return;
        const idx = +m[2] - 1;
        lines[idx] = { depth: +m[1], score: m[3] === 'cp' ? { cp: +m[4] } : { mate: +m[4] }, pv: m[5].trim().split(' ') };
        if (onInfo && idx === 0) onInfo(lines.slice());
      };
      this.listeners.add(handler);
      const done = this.#waitFor((l) => l.startsWith('bestmove'));
      this.#send(`position fen ${fen}`);
      this.#send(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
      const best = await done;
      this.listeners.delete(handler);
      const bestmove = best.split(' ')[1];
      return { lines: lines.filter(Boolean), bestmove: bestmove === '(none)' ? null : bestmove };
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  stop() { this.#send('stop'); }

  newGame() { this.#send('ucinewgame'); }

  terminate() { this.worker.terminate(); }
}
