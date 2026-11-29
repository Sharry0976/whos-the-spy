# Who's the Spy — Multiplayer Web Game

A social deduction party game for **3–12 players** built with **Vanilla ES Modules**, **PeerJS WebRTC** (data + optional microphone voice), and a **transport-agnostic pure Game Engine**.

## Features
- **Built-in & Custom Word Pairs:** 60 curated word pairs across 6 categories (`Food`, `Tech`, `Travel`, `Everyday`, `Animals`, `Entertainment`) plus secret player-submitted custom pairs in the lobby (with `localStorage` save/load and optional non-submitter anti-spoiler selection).
- **Full Game Loop:** Lobby, Press-and-Hold Secret Word Reveal, Clue Turns (Text with exact-word anti-leak guard, Voice, or Both), Discussion & Secret Ballots, Tie Revotes (double-tie skips elimination), Role Reveals, Mr. White Final Guess & 1v1 Showdown, and Play Again.
- **Live Room Webchat + Optional WebRTC Voice:** Text chat works in every phase; optional microphone voice includes Mute/Unmute, Push-to-Talk (`Space` or Hold button), and live speaking indicators.

## Running Locally (VS Code Live Server or Python)
1. Open this folder in VS Code and click **Go Live** (Live Server), **or** run:
   ```bash
   python -m http.server 5500
   ```
2. Open `http://127.0.0.1:5500/index.html` in multiple browser tabs to test multiplayer locally.
   > **Note:** PeerJS uses its public signaling server (`0.peerjs.com`) to establish WebRTC peer connections, so internet access is required when creating/joining PeerJS rooms even on `localhost`.

## Deploying to GitHub Pages (Phase 1)
1. Push this repository to GitHub (no build step or `npm install` needed).
2. Enable **Settings → Pages → Deploy from a branch** (`main` / root).
3. GitHub Pages serves over `https://` automatically, enabling WebRTC microphone access across devices.

## Running Automated Verification Tests
Serve the folder via Live Server or Python HTTP server and open:
- `tests/engine.test.html` — Pure Game Engine tests (9 scenarios)
- `tests/network.test.html` — PeerJS Host/Client protocol tests
- `tests/ui.test.html` — Gameplay UI, Chat, & Modal tests
- `tests/voice.test.html` — WebRTC Voice controller & PTT tests

## Phase 2 Migration (Dedicated Node.js Server)
To move off P2P hosting onto a dedicated server:
1. Import the unchanged `src/engine/` modules in Node.js (`applyAction` + `getViewForPlayer`).
2. Implement `src/network/wsAdapter.js` following the `NetworkAdapter` contract in `src/network/adapter.js`.
3. Swap `PeerJSAdapter` for `WebSocketAdapter` in `src/main.js`.
