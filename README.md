# Game Review

A free, chess.com-style **Game Review** that runs Stockfish 19 in your browser, so nothing is uploaded and there's no server.

**Live:** https://mje07.github.io/game-review/

Load a game from a game link, a username or a pasted PGN. To share a review, use a link like `?game=<gameId>`.

## Features

- **Move classifications:** Brilliant, Great, Best, Excellent, Good, Book, Forced, Inaccuracy, Mistake, Miss and Blunder, shown as badges on the board and in the move list
- **Accuracy** for each player
- **Estimated game rating**, calibrated on real rated games
- **Phase ratings** for opening, middlegame and endgame
- **Coach explanations** for every move
- **Key moments** navigation, a clickable eval graph and an eval bar
- **Retry** your mistakes until you find the right move
- Best-move arrows, the best line, and free exploration with a live engine
- A report card that counts each classification

## How it works

- **Classifications** use the expected-points thresholds chess.com publishes: Best is the engine's move, Excellent loses up to 0.02 of expected score, Good up to 0.05, Inaccuracy up to 0.10, Mistake up to 0.20, Blunder anything more.
  - **Brilliant** is a sound sacrifice: the move gives up material (checked by static exchange evaluation and by the engine's main line) and is still best or near-best.
  - **Great** is the only good move: the engine's second choice is at least 0.15 worse.
  - **Miss** means not punishing the opponent's mistake, or missing a forced mate in 3 or fewer.
  - **Book** uses an open (CC0) database of named opening lines.
- **Accuracy** comes from how much each move lowers the player's winning chances, weighted toward the critical moments of the game.
- **Game rating** means "you played like an average player rated X". `tools/calibrate.mjs` fitted median ACPL against rating on 45,160 rated online games from June 2025 that had engine analysis (90,320 player-games). `tools/depth-bias.mjs` then corrects for the in-browser engine reading about 10% more centipawn loss than deeper server analysis. When a player's real rating is known, the estimate is blended toward it, weighted by game length.

Chess.com's exact models are proprietary, so the classifications and ratings here are a close, documented approximation, not a copy.

## Development

It's a static site with no build step: vendored ES modules plus `index.html`.

```
npm install                                # only for the tools/ scripts
python -m http.server                      # then open http://localhost:8000
node tools/test-review.mjs [game.pgn] [depth]   # runs the review pipeline in Node
```

Run `node tools/stamp.mjs` before each commit. It adds version tags to script and stylesheet URLs, so browsers never mix cached old files with new ones after a deploy.

## Credits and licence

GPL-3.0-or-later. Built with chessground (GPL-3.0), [chess.js](https://github.com/jhlywa/chess.js) (BSD-2) and [Stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL-3.0). Their licence files are in `vendor/`. Not affiliated with chess.com.
