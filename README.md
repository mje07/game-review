# Game Review for lichess

A free, chess.com-style **Game Review** for lichess games. It runs Stockfish 19 in your browser, so nothing is uploaded and there's no server.

**Live:** https://mje07.github.io/lichess-game-review/

Load a game from a lichess link, a lichess username, a chess.com username or a pasted PGN. To share a review, use a link like `?lichess=<gameId>`.

## What it adds to lichess's analysis

| Feature | lichess | chess.com | here |
|---|---|---|---|
| Accuracy | ✓ | ✓ (CAPS) | ✓ (lichess formula) |
| Inaccuracy / Mistake / Blunder | ✓ | ✓ | ✓ |
| **Brilliant / Great / Best / Excellent / Good / Book / Forced / Miss** | – | ✓ | ✓ |
| **Estimated game rating** | – | ✓ | ✓ (calibrated on lichess data) |
| **Phase ratings** (opening / middlegame / endgame) | – | ✓ | ✓ |
| **Coach explanations** for each move | – | ✓ | ✓ (rule-based) |
| **Key moments** navigation | – | ✓ | ✓ |
| Retry mistakes | ✓ (Learn from your mistakes) | ✓ | ✓ |
| Best-move arrows, best line, free exploration with a live engine | ✓ | ✓ | ✓ |
| Classification badges on the board, eval bar, eval graph | partial | ✓ | ✓ |
| Classification counts table | – | ✓ | ✓ |

## How it works

- **Classifications** use the expected-points thresholds chess.com publishes: Best is the engine's move, Excellent loses up to 0.02 of expected score, Good up to 0.05, Inaccuracy up to 0.10, Mistake up to 0.20, Blunder anything more.
  - **Brilliant** is a sound sacrifice: the move gives up material (checked by static exchange evaluation and by the engine's main line) and is still best or near-best.
  - **Great** is the only good move: the engine's second choice is at least 0.15 worse.
  - **Miss** means not punishing the opponent's mistake, or missing a forced mate in 3 or fewer.
  - **Book** uses lichess's [chess-openings](https://github.com/lichess-org/chess-openings) database.
- **Accuracy** is lichess's open-source formula, so it matches the number lichess shows.
- **Game rating** means "you played like an average lichess player rated X". `tools/calibrate.mjs` fitted median ACPL against rating on 45,160 rated lichess games from June 2025 that had server analysis (90,320 player-games). `tools/depth-bias.mjs` then corrects for the in-browser engine reading about 10% more centipawn loss than lichess's servers. When a player's real rating is known, the estimate is blended toward it, weighted by game length.
- **Phases** use a simplified version of lichess's game divider.

Chess.com's exact models are proprietary, so the classifications and ratings here are a close, documented approximation, not a copy.

## Development

It's a static site with no build step: vendored ES modules plus `index.html`.

```
npm install                                # only for the tools/ scripts
python -m http.server                      # then open http://localhost:8000
node tools/test-review.mjs [game.pgn] [depth]   # runs the review pipeline in Node
```

## Credits and licence

GPL-3.0-or-later. Built with lichess's [chessground](https://github.com/lichess-org/chessground) (GPL-3.0), [chess.js](https://github.com/jhlywa/chess.js) (BSD-2), [Stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL-3.0) and lichess's opening names (CC0). Not affiliated with lichess.org or chess.com.
