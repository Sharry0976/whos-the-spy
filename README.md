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

## Phase 2: Dedicated Node.js + WebSocket Server (Best for Mobile Data)
Phase 2 is built in `server/server.js`, `server/roomManager.js`, and `src/network/wsAdapter.js` using the unchanged `src/engine/` modules.

### Run Locally (with Node.js 18+)
```bash
npm install
npm start
```
Then open `http://localhost:3000` and enter `ws://localhost:3000` under **Network Settings** (or host on Render/Railway).

### Deploy Server Free on Render.com (for GitHub Pages Frontend)
1. Push this repo to GitHub.
2. On [render.com](https://render.com), create a **New Web Service** connected to your repo:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. Copy your Render URL (e.g. `https://whos-the-spy-xxxx.onrender.com`), open your GitHub Pages site (`Network Settings`), paste `wss://whos-the-spy-xxxx.onrender.com`, and click **Use Server**.
4. Invite links automatically include `?room=CODE&server=wss://...` so friends connect with zero setup!
