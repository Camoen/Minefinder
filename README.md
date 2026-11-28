# Minefinder

A browser-based Minesweeper game with individual and multiplayer modes.

## Run locally

Requires Node.js 18 or later and npm. Run from the repository root:

```sh
npm ci
npm start
```

Open `http://localhost:3000`. Set `PORT` to use another port. Browser assets (PixiJS 7, Vue 2, Vuetify 2, MDI) are loaded from pinned CDN URLs, so opening the game requires an internet connection.

## Checks

```sh
npm test
npm audit
```

The tests exercise HTTP serving, Socket.IO room permissions, board validation, spectators, scores, leader reassignment and room cleanup. The server keeps rooms in memory; restarting it clears them. Score and mine positions are reported by browsers, so multiplayer is intended for casual play rather than cheat-resistant competition. Vue 2 and Vuetify 2 are legacy browser frameworks; migrating them requires a separate UI rewrite.