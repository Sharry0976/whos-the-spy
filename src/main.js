/**
 * [Step 2 — Network Adapter & PeerJS Lobby]
 * Application bootstrap:
 * - Reads ?room=CODE from URL invite links
 * - Instantiates NetworkAdapter (PeerJSAdapter in Phase 1; swap to WebSocketAdapter in Phase 2)
 * - Routes between Home Screen, Lobby Screen, and (in Step 3) Gameplay Screen
 */

/* [Previous Step 2-4 imports — updated with ?v=7 cache-busting for GitHub Pages in Step 7]
import { PeerJSAdapter } from './network/peerjsAdapter.js';
import { PHASES } from './engine/stateMachine.js';
import { renderHomeScreen, renderLobbyScreen } from './ui/lobbyView.js';
import { renderGameScreen } from './ui/gameView.js';
import { createChatPanel } from './ui/chatPanel.js';
import {
  showRulesModal,
  showMrWhiteGuessModal,
  showNoticeModal,
} from './ui/modalView.js';
import { createVoiceController } from './ui/voiceControls.js';
*/
/* [Previous Step 8 imports — updated to ?v=9 and active WebSocketAdapter in Step 9]
import { PeerJSAdapter } from './network/peerjsAdapter.js?v=8';
import { PHASES } from './engine/stateMachine.js?v=8';
import { renderHomeScreen, renderLobbyScreen } from './ui/lobbyView.js?v=8';
import { renderGameScreen } from './ui/gameView.js?v=8';
import { createChatPanel } from './ui/chatPanel.js?v=8';
import {
  showRulesModal,
  showMrWhiteGuessModal,
  showNoticeModal,
} from './ui/modalView.js?v=8';
import { createVoiceController } from './ui/voiceControls.js?v=8';
*/
import { PeerJSAdapter } from './network/peerjsAdapter.js?v=9';
// [Step 9 — Phase 2 Node.js + WebSocket Server] Active WebSocketAdapter for dedicated server mode
import {
  WebSocketAdapter,
  loadSavedWsUrl,
  normalizeWsUrl,
  saveWsUrl,
} from './network/wsAdapter.js?v=9';
import { PHASES } from './engine/stateMachine.js?v=9';
import { renderHomeScreen, renderLobbyScreen } from './ui/lobbyView.js?v=9';
// [Step 3 — Core Gameplay UI & Webchat] Added gameplay, persistent chat, and modal views
import { renderGameScreen } from './ui/gameView.js?v=9';
import { createChatPanel } from './ui/chatPanel.js?v=9';
import {
  showRulesModal,
  showMrWhiteGuessModal,
  showNoticeModal,
} from './ui/modalView.js?v=9';
// [Step 4 — Built-in WebRTC Voice & Polish] Added persistent voice controller
import { createVoiceController } from './ui/voiceControls.js?v=9';

const NAME_STORAGE_KEY = 'wspy_display_name';

const appRoot = document.getElementById('app-root');
const statusEl = document.getElementById('connection-status');
const toastContainer = document.getElementById('toast-container');
const modalRoot = document.getElementById('modal-root');

const urlParams = new URLSearchParams(window.location.search);
let initialRoomCode = urlParams.get('room') || '';
const urlServerParam = urlParams.get('server') ? normalizeWsUrl(urlParams.get('server')) : '';
if (urlServerParam) {
  saveWsUrl(urlServerParam);
}
let activeServerUrl = urlServerParam || loadSavedWsUrl();

/* [Previous Step 2-8 code — replaced in Step 9 to select PeerJSAdapter or WebSocketAdapter]
const adapter = new PeerJSAdapter();

let currentView = null;
let isBusy = false;
let initialRoomCode = new URLSearchParams(window.location.search).get('room') || '';
*/
function createActiveAdapter(serverUrl) {
  return serverUrl ? new WebSocketAdapter({ serverUrl }) : new PeerJSAdapter();
}

let adapter = createActiveAdapter(activeServerUrl);
let adapterUnsubs = [];
let currentView = null;
let isBusy = false;
// [Step 3 — Core Gameplay UI & Webchat] Persistent chat panel & one-time modal guard
let lastPromptedMrWhiteRound = null;
const chatPanel = createChatPanel({
  onSendChat: (text) => adapter.sendChat(text),
});
// [Step 4 — Built-in WebRTC Voice & Polish] Persistent WebRTC voice bar controller
const voiceController = createVoiceController({
  adapter,
  onNotify: (msg, isErr) => showToast(msg, Boolean(isErr)),
});

function getSavedName() {
  try {
    return sessionStorage.getItem(NAME_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveName(name) {
  try {
    sessionStorage.setItem(NAME_STORAGE_KEY, name);
  } catch {
    // ignore
  }
}

function showToast(message, isError = false) {
  const toast = document.createElement('div');
  toast.className = `toast ${isError ? 'is-error' : ''}`;
  toast.textContent = message;
  toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

/* [Previous Step 2 code — moved to src/ui/modalView.js in Step 3]
function showRulesModal() {
  modalRoot.hidden = false;
  modalRoot.innerHTML = `
    <div class="modal-card">
      <div class="card-head">
        <h2>How to Play Who's the Spy</h2>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-close-rules">Close</button>
      </div>
      <ul>
        <li><strong>Civilians</strong> all share the same secret word (e.g., <em>Coffee</em>).</li>
        <li><strong>Spies</strong> get a closely related word (e.g., <em>Tea</em>) — nobody knows their role at first!</li>
        <li><strong>Mr. White (optional)</strong> gets <em>no word</em> and must bluff from everyone else's clues.</li>
        <li><strong>Each Round:</strong> Every alive player gives 1 clue (text or voice), discusses, and votes secretly.</li>
        <li><strong>Win Conditions:</strong> Civilians win by eliminating all Spies &amp; Mr. White. Spies win by reaching parity with Civilians. Eliminated Mr. White gets 1 guess to steal a solo win!</li>
      </ul>
    </div>
  `;
  modalRoot.querySelector('#btn-close-rules').addEventListener('click', () => {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
  });
}
*/

function setStatusBadge(text, variant = '') {
  statusEl.textContent = text;
  statusEl.className = `status-pill ${variant}`.trim();
}

/* [Previous Step 3 code — expanded in Step 4 with #voice-bar-slot above workspace]
function ensureRoomWorkspace() {
  let workspace = appRoot.querySelector('.room-workspace');
  if (!workspace) {
    appRoot.innerHTML = `
      <div class="room-workspace">
        <div id="main-view-slot"></div>
        <div id="chat-slot"></div>
      </div>
    `;
    workspace = appRoot.querySelector('.room-workspace');
  }
  return {
    mainSlot: workspace.querySelector('#main-view-slot'),
    chatSlot: workspace.querySelector('#chat-slot'),
  };
}
*/

// [Step 4 — Built-in WebRTC Voice & Polish] Persistent #voice-bar-slot + #main-view-slot + #chat-slot
function ensureRoomWorkspace() {
  let workspace = appRoot.querySelector('.room-workspace');
  if (!workspace) {
    appRoot.innerHTML = `
      <div id="voice-bar-slot" class="voice-bar-slot"></div>
      <div class="room-workspace">
        <div id="main-view-slot"></div>
        <div id="chat-slot"></div>
      </div>
    `;
    workspace = appRoot.querySelector('.room-workspace');
  }
  return {
    voiceSlot: appRoot.querySelector('#voice-bar-slot'),
    mainSlot: workspace.querySelector('#main-view-slot'),
    chatSlot: workspace.querySelector('#chat-slot'),
  };
}

function render() {
  if (!currentView) {
    chatPanel.clear();
    voiceController.leaveVoice({ notifyAdapter: false });
    lastPromptedMrWhiteRound = null;
    renderHomeScreen(appRoot, {
      initialRoomCode,
      initialName: getSavedName(),
      initialServerUrl: activeServerUrl,
      isBusy,
      onCreate: handleCreateRoom,
      onJoin: handleJoinRoom,
      onShowRules: () => showRulesModal(modalRoot),
      onNotify: (msg, isErr) => showToast(msg, Boolean(isErr)),
      onServerChange: handleServerChange,
    });
    return;
  }

  const { publicState, privateState } = currentView;
  // [Step 3 & Step 4] Mount persistent voice bar and chat panel so neither resets on STATE_SYNC
  const { voiceSlot, mainSlot, chatSlot } = ensureRoomWorkspace();
  voiceController.mount(voiceSlot);
  chatPanel.mount(chatSlot, privateState.playerId);

  if (publicState.phase === PHASES.LOBBY) {
    lastPromptedMrWhiteRound = null;
    renderLobbyScreen(mainSlot, {
      publicState,
      privateState,
      serverUrl: activeServerUrl,
      onDispatch: (action) => adapter.dispatch(action),
      onLeave: handleLeaveRoom,
      onNotify: (msg) => showToast(msg, false),
      onShowRules: () => showRulesModal(modalRoot),
    });
    return;
  }

  /* [Previous Step 2 code — replaced by gameView.js in Step 3]
  if (publicState.phase === PHASES.LOBBY) {
    renderLobbyScreen(appRoot, {
      publicState,
      privateState,
      onDispatch: (action) => adapter.dispatch(action),
      onLeave: handleLeaveRoom,
      onNotify: (msg) => showToast(msg, false),
      onShowRules: showRulesModal,
    });
    return;
  }

  // [Step 2 placeholder] Step 3 will replace this block with gameView.js + chatPanel.js
  appRoot.innerHTML = `
    <section class="card">
      <h2>Game Started — Phase: ${publicState.phase}</h2>
      <p class="muted">
        Step 2 (PeerJS Lobby &amp; Sync) is working! Next in Step 3 we will build
        <code>gameView.js</code>, <code>chatPanel.js</code>, and <code>modalView.js</code>
        for secret word reveal, clues, chat, voting, and Game Over.
      </p>
      <p>Your private word: <strong>${
        privateState.isMrWhite ? 'Mr. White (No word)' : privateState.word || '—'
      }</strong></p>
      <button type="button" class="btn btn-danger-ghost" id="btn-temp-leave">Leave Room</button>
    </section>
  `;
  appRoot.querySelector('#btn-temp-leave').addEventListener('click', handleLeaveRoom);
  */

  renderGameScreen(mainSlot, {
    publicState,
    privateState,
    onDispatch: (action) => adapter.dispatch(action),
    onLeave: handleLeaveRoom,
    onShowRules: () => showRulesModal(modalRoot),
  });

  if (
    publicState.phase === PHASES.MR_WHITE_GUESS &&
    publicState.mrWhiteGuessPlayerId === privateState.playerId &&
    lastPromptedMrWhiteRound !== publicState.round
  ) {
    lastPromptedMrWhiteRound = publicState.round;
    const aliveCount = publicState.players.filter((p) => p.isAlive && !p.isSpectator).length;
    showMrWhiteGuessModal(modalRoot, {
      isShowdown: aliveCount === 2,
      onSubmit: (guess) =>
        adapter.dispatch({ type: 'SUBMIT_MR_WHITE_GUESS', payload: { guess } }),
    });
  }
}

function updateUrlRoomState(roomCode) {
  const params = new URLSearchParams();
  if (roomCode) params.set('room', roomCode);
  if (activeServerUrl) params.set('server', activeServerUrl);
  const query = params.toString();
  window.history.replaceState({}, '', query ? `?${query}` : window.location.pathname);
}

async function handleCreateRoom(playerName) {
  if (!playerName) {
    showToast('Please enter your display name.', true);
    return;
  }
  saveName(playerName);
  isBusy = true;
  render();
  try {
    const { roomCode } = await adapter.createRoom(playerName);
    updateUrlRoomState(roomCode);
    showToast(`Room ${roomCode} created!`);
  } catch (err) {
    showToast(err.message, true);
    setStatusBadge('Not in a room');
  } finally {
    isBusy = false;
    render();
  }
}

async function handleJoinRoom(roomCode, playerName) {
  if (!playerName) {
    showToast('Please enter your display name.', true);
    return;
  }
  if (!roomCode) {
    showToast('Please enter a room code.', true);
    return;
  }
  saveName(playerName);
  isBusy = true;
  render();
  try {
    await adapter.joinRoom(roomCode, playerName);
    updateUrlRoomState(roomCode);
    showToast(`Joined room ${roomCode}!`);
  } catch (err) {
    showToast(err.message, true);
    setStatusBadge('Not in a room');
  } finally {
    isBusy = false;
    render();
  }
}

function handleLeaveRoom() {
  // [Step 4 — Built-in WebRTC Voice & Polish] Stop mic & close calls cleanly on room exit
  voiceController.leaveVoice({ notifyAdapter: false });
  adapter.disconnect();
  currentView = null;
  initialRoomCode = '';
  updateUrlRoomState('');
  setStatusBadge('Not in a room');
  render();
}

// [Step 9 — Phase 2 Node.js + WebSocket Server] Dynamic adapter binding for P2P <-> Server switching
function bindAdapterEvents(targetAdapter) {
  for (const unsub of adapterUnsubs) unsub?.();
  adapterUnsubs = [
    targetAdapter.on('state', (view) => {
      currentView = view;
      render();
    }),
    targetAdapter.on('chat', (message) => {
      chatPanel.addMessage(message);
    }),
    targetAdapter.on('error', ({ message }) => {
      showToast(message, true);
    }),
    targetAdapter.on('status', (info) => {
      if (info.status === 'connected') {
        setStatusBadge(`Room ${info.roomCode} (${info.isHost ? 'Host' : 'Player'})`, 'is-connected');
      } else if (info.status === 'connecting' || info.status === 'reconnecting') {
        setStatusBadge(info.message || 'Connecting...');
      } else if (info.hostDisconnected) {
        setStatusBadge('Room ended', 'is-error');
        showNoticeModal(modalRoot, {
          title: 'Room Ended',
          message: info.message || 'Host disconnected — room ended.',
          onConfirm: handleLeaveRoom,
        });
      } else if (info.status === 'disconnected') {
        setStatusBadge(info.message || 'Disconnected (Tap to retry)', 'is-error');
      }
    }),
  ];
}

function handleServerChange(nextServerUrl) {
  activeServerUrl = nextServerUrl || '';
  adapter.disconnect();
  adapter = createActiveAdapter(activeServerUrl);
  bindAdapterEvents(adapter);
  voiceController.setAdapter(adapter);
  updateUrlRoomState(initialRoomCode);
  render();
}

bindAdapterEvents(adapter);

/* [Previous Step 2-7 code — moved into bindAdapterEvents() in Step 9 for dynamic adapter switching]
// Subscribe to NetworkAdapter events
adapter.on('state', (view) => {
  currentView = view;
  render();
});

// [Step 3 — Core Gameplay UI & Webchat] Route incoming chat packets to persistent chatPanel
adapter.on('chat', (message) => {
  chatPanel.addMessage(message);
});

adapter.on('error', ({ message }) => {
  showToast(message, true);
});

adapter.on('status', (info) => {
  if (info.status === 'connected') {
    setStatusBadge(`Room ${info.roomCode} (${info.isHost ? 'Host' : 'Player'})`, 'is-connected');
  } else if (info.status === 'connecting' || info.status === 'reconnecting') {
    // [Step 6 — Mobile Signaling Resilience] Show reconnecting state while auto-retrying
    setStatusBadge(info.message || 'Connecting...');
  } else if (info.hostDisconnected) {
    setStatusBadge('Room ended', 'is-error');
    showNoticeModal(modalRoot, {
      title: 'Room Ended',
      message: info.message || 'Host disconnected — room ended.',
      onConfirm: handleLeaveRoom,
    });
  } else if (info.status === 'disconnected') {
    setStatusBadge(info.message || 'Disconnected (Tap to retry)', 'is-error');
  }
});
*/

// [Step 7] Allow tapping the red/amber status pill on mobile to manually trigger reconnect
statusEl.addEventListener('click', () => {
  if (statusEl.classList.contains('is-error') || statusEl.textContent.includes('Reconnect')) {
    adapter.reconnectNow?.();
  }
});

render();
