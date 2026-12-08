/**
 * [Step 2 — Network Adapter & PeerJS Lobby]
 * Phase 1 NetworkAdapter powered by PeerJS WebRTC DataChannels.
 *
 * Architecture:
 * - Star topology: all clients connect to the Host (`wspy-<CODE>`).
 * - Host holds authoritative GameState, runs `applyAction`, and pushes
 *   personalized `getViewForPlayer(state, playerId)` snapshots (`STATE_SYNC`).
 * - Clients send intents (`ACTION`) and chat (`CHAT`); they never see raw secrets.
 */

import { NetworkAdapter } from './adapter.js';
import { createInitialState, applyAction } from '../engine/gameEngine.js';
import { getViewForPlayer } from '../engine/projections.js';
import { PHASES } from '../engine/stateMachine.js';
import {
  fetchCommunityPairs,
  saveCommunityPairs,
  loadSavedBackendUrl,
  normalizeBackendUrl,
} from './communityApi.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_TOKEN_KEY = 'wspy_session_token';
const PLAYER_ID_KEY = 'wspy_player_id';

function randomToken(prefix = 'id') {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

function getOrCreateSessionIdentity() {
  try {
    let sessionToken = sessionStorage.getItem(SESSION_TOKEN_KEY);
    let playerId = sessionStorage.getItem(PLAYER_ID_KEY);
    if (!sessionToken) {
      sessionToken = randomToken('tok');
      sessionStorage.setItem(SESSION_TOKEN_KEY, sessionToken);
    }
    if (!playerId) {
      playerId = randomToken('p');
      sessionStorage.setItem(PLAYER_ID_KEY, playerId);
    }
    return { sessionToken, playerId };
  } catch {
    return {
      sessionToken: randomToken('tok'),
      playerId: randomToken('p'),
    };
  }
}

export function generateRoomCode(length = 5) {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export function roomCodeToPeerId(roomCode) {
  return `wspy-${String(roomCode).trim().toUpperCase()}`;
}

// [Step 8 — WebRTC ICE Diagnostics & Custom TURN Relay]
const TURN_STORAGE_KEY = 'wspy_turn_config';

export function loadSavedTurnConfig() {
  try {
    const raw = localStorage.getItem(TURN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.urls ? parsed : null;
  } catch {
    return null;
  }
}

export function saveTurnConfig(turnConfig) {
  try {
    if (!turnConfig || !turnConfig.urls) {
      localStorage.removeItem(TURN_STORAGE_KEY);
    } else {
      localStorage.setItem(TURN_STORAGE_KEY, JSON.stringify(turnConfig));
    }
  } catch {
    // ignore storage errors
  }
}

function buildDefaultPeerOptions(serverIceServers = []) {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];
  if (Array.isArray(serverIceServers)) {
    for (const entry of serverIceServers) {
      if (entry?.urls) iceServers.push(entry);
    }
  }
  const customTurn = loadSavedTurnConfig();
  if (customTurn) {
    iceServers.push({
      urls: customTurn.urls,
      ...(customTurn.username ? { username: customTurn.username } : {}),
      ...(customTurn.credential ? { credential: customTurn.credential } : {}),
    });
  }
  return {
    debug: 1,
    config: { iceServers },
  };
}

export class PeerJSAdapter extends NetworkAdapter {
  /**
   * @param {object} [options={}]
   * @param {Function} [options.PeerClass] - Defaults to globalThis.Peer (from PeerJS CDN)
   * @param {object} [options.peerOptions] - Optional PeerJS configuration (host, port, iceServers)
   * @param {Array<object>} [options.serverIceServers] - Optional backend-provided ICE servers
   * @param {string} [options.backendUrl] - Optional backend API URL for community word bank
   * @param {Function} [options.fetchFn] - Optional fetch implementation for tests
   * @param {Function} [options.onPersistCustomPairs] - Optional persistence callback for tests
   */
  constructor(options = {}) {
    super();
    this.PeerClass = options.PeerClass || globalThis.Peer;
    this.serverIceServers = Array.isArray(options.serverIceServers)
      ? options.serverIceServers
      : [];
    this.backendUrl =
      options.backendUrl !== undefined
        ? normalizeBackendUrl(options.backendUrl)
        : loadSavedBackendUrl();
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.onPersistCustomPairs = options.onPersistCustomPairs || null;
    this._customPeerOptions = options.peerOptions || null;
    this.peerOptions =
      this._customPeerOptions || buildDefaultPeerOptions(this.serverIceServers);
    this._manualDisconnect = false;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
    this._boundResumeHandler = null;
    // [Step 7 — Mobile Wake Lock & Hardened Join] Keep mobile screen awake while hosting/playing
    this._wakeLock = null;
    this._hadClientsInRoom = false;
    this._savingCustomPairs = false;

    const identity = getOrCreateSessionIdentity();
    this.sessionToken = identity.sessionToken;
    this.playerId = identity.playerId;

    this.peer = null;
    this.isHost = false;
    this.roomCode = null;

    // Host-only state
    this.hostState = null;
    /** @type {Map<string, object>} playerId -> DataConnection */
    this.connectionsByPlayerId = new Map();
    /** @type {Map<string, string>} remotePeerId -> playerId */
    this.playerIdByPeerId = new Map();
    /** @type {Map<string, string>} playerId -> remotePeerId (also used by Step 4 Voice) */
    this.peerIdByPlayerId = new Map();

    // Client-only connection to host
    this.hostConn = null;

    // [Step 4 — WebRTC Voice] Active voice-enabled peers roster
    this.voiceJoinedPlayerIds = new Set();
    this.voiceRoster = [];
  }

  _requirePeerClass() {
    if (!this.PeerClass) {
      throw new Error(
        'PeerJS library failed to load. Check your internet connection or PeerJS script tag.'
      );
    }
  }

  /**
   * Creates and hosts a new room under deterministic Peer ID `wspy-<CODE>`.
   * @param {string} playerName
   * @returns {Promise<{ roomCode: string, playerId: string }>}
   */
  async createRoom(playerName) {
    this._requirePeerClass();
    this.disconnect();
    if (!this._customPeerOptions) {
      this.peerOptions = buildDefaultPeerOptions(this.serverIceServers);
    }

    const cleanName = String(playerName ?? '').trim();
    if (!cleanName) {
      throw new Error('Please enter your name before creating a room.');
    }

    this.isHost = true;
    const roomCode = generateRoomCode(5);
    this.roomCode = roomCode;
    const hostPeerId = roomCodeToPeerId(roomCode);

    this.emit('status', {
      status: 'connecting',
      message: `Creating room ${roomCode}...`,
      roomCode,
      isHost: true,
    });

    await new Promise((resolve, reject) => {
      const peer = new this.PeerClass(hostPeerId, this.peerOptions);
      this.peer = peer;
      this._manualDisconnect = false;
      this._reconnectAttempts = 0;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.disconnect();
          reject(new Error('Timed out connecting to PeerJS signaling server.'));
        }
      }, 15000);

      /* [Previous Step 2 code — updated in Step 6 so subsequent open events restore status after reconnect]
      peer.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        this.hostState = createInitialState({
          roomCode,
          hostPlayer: {
            id: this.playerId,
            name: cleanName,
            sessionToken: this.sessionToken,
          },
        });
        this.peerIdByPlayerId.set(this.playerId, hostPeerId);

        this.emit('status', {
          status: 'connected',
          message: `Hosting room ${roomCode}`,
          roomCode,
          isHost: true,
        });
        this._emitHostView();
        resolve({ roomCode, playerId: this.playerId });
      });
      */

      // [Step 6 — Mobile Signaling Resilience] Handle both initial open and post-reconnect open
      peer.on('open', () => {
        this._reconnectAttempts = 0;
        if (this._reconnectTimer) {
          clearTimeout(this._reconnectTimer);
          this._reconnectTimer = null;
        }

        if (!settled) {
          settled = true;
          clearTimeout(timer);

          this.hostState = createInitialState({
            roomCode,
            hostPlayer: {
              id: this.playerId,
              name: cleanName,
              sessionToken: this.sessionToken,
            },
          });
          this.peerIdByPlayerId.set(this.playerId, hostPeerId);

          this._attachResumeReconnect();
          this._acquireWakeLock();
          this.emit('status', {
            status: 'connected',
            reconnected: false,
            message: `Hosting room ${roomCode}`,
            roomCode,
            isHost: true,
          });
          this._emitHostView();
          this._loadCommunityBankOnHost();
          resolve({ roomCode, playerId: this.playerId });
          return;
        }

        this.emit('status', {
          status: 'connected',
          reconnected: true,
          message: `Hosting room ${roomCode}`,
          roomCode,
          isHost: true,
        });
      });

      peer.on('connection', (conn) => this._handleIncomingClient(conn));

      // [Step 4 — WebRTC Voice] Forward incoming WebRTC audio calls to voiceControls
      peer.on('call', (call) => this.emit('incoming-call', { call }));

      peer.on('error', (err) => {
        const errType = err?.type || 'unknown';
        const msg =
          errType === 'unavailable-id'
            ? 'Room code collision — please try creating again.'
            : `[${errType}] ${err?.message || 'PeerJS host error.'}`;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(msg));
        } else {
          // [Step 7] On transient signaling drops after room open, retry cleanly
          const transientTypes = new Set([
            'network',
            'server-error',
            'socket-error',
            'socket-closed',
            'unavailable-id',
          ]);
          if (transientTypes.has(errType)) {
            this._scheduleSignalingReconnect(true);
          } else {
            this.emit('error', { message: msg });
          }
        }
      });

      /* [Previous Step 2 code — replaced in Step 6 with automatic signaling reconnect]
      peer.on('disconnected', () => {
        this.emit('status', {
          status: 'disconnected',
          message: 'Lost connection to PeerJS signaling server.',
          roomCode: this.roomCode,
          isHost: true,
        });
      });
      */

      // [Step 6 — Mobile Signaling Resilience] Auto-reconnect if mobile browser suspends signaling WebSocket
      peer.on('disconnected', () => {
        this._scheduleSignalingReconnect(true);
      });
    });

    return { roomCode, playerId: this.playerId };
  }

  /**
   * Joins an existing room by 5-character code.
   * @param {string} roomCode
   * @param {string} playerName
   * @returns {Promise<{ roomCode: string, playerId: string }>}
   */
  async joinRoom(roomCode, playerName) {
    this._requirePeerClass();
    this.disconnect();
    if (!this._customPeerOptions) {
      this.peerOptions = buildDefaultPeerOptions(this.serverIceServers);
    }

    const cleanCode = String(roomCode ?? '').trim().toUpperCase();
    const cleanName = String(playerName ?? '').trim();

    if (!cleanCode || cleanCode.length < 4) {
      throw new Error('Please enter a valid room code.');
    }
    if (!cleanName) {
      throw new Error('Please enter your name before joining.');
    }

    this.isHost = false;
    this.roomCode = cleanCode;
    const targetPeerId = roomCodeToPeerId(cleanCode);

    this.emit('status', {
      status: 'connecting',
      message: `Joining room ${cleanCode}...`,
      roomCode: cleanCode,
      isHost: false,
    });

    await new Promise((resolve, reject) => {
      const peer = new this.PeerClass(undefined, this.peerOptions);
      this.peer = peer;
      this._manualDisconnect = false;
      this._reconnectAttempts = 0;
      let settled = false;

      let lastIceState = 'new';
      let gotPeerOpen = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.disconnect();
          const detail = !gotPeerOpen
            ? 'Could not reach PeerJS signaling server.'
            : lastIceState === 'checking' || lastIceState === 'failed' || lastIceState === 'new'
            ? `P2P blocked between networks (ICE: ${lastIceState}). Try the same Wi-Fi, or add a TURN relay under Network Settings.`
            : `Host did not respond (ICE: ${lastIceState}).`;
          reject(new Error(`Could not reach room ${cleanCode}. ${detail}`));
        }
      }, 22000);

      let joinRetries = 0;
      const maxJoinRetries = 4;

      const attemptConnectToHost = () => {
        if (settled || this._manualDisconnect || peer.destroyed) return;
        const conn = peer.connect(targetPeerId, { reliable: true });
        this.hostConn = conn;

        if (conn.peerConnection) {
          lastIceState = conn.peerConnection.iceConnectionState || lastIceState;
          conn.peerConnection.addEventListener('iceconnectionstatechange', () => {
            lastIceState = conn.peerConnection.iceConnectionState;
            if (!settled && (lastIceState === 'checking' || lastIceState === 'connected')) {
              this.emit('status', {
                status: 'connecting',
                message: `Connecting P2P (${lastIceState})...`,
                roomCode: cleanCode,
                isHost: false,
              });
            }
          });
        }

        conn.on('open', () => {
          if (this.hostConn !== conn) return;
          conn.send({
            type: 'HELLO',
            playerId: this.playerId,
            playerName: cleanName,
            sessionToken: this.sessionToken,
          });
        });

        conn.on('data', (packet) => {
          if (this.hostConn !== conn) return;
          if (!packet || typeof packet.type !== 'string') return;

          if (packet.type === 'WELCOME') {
            this.playerId = packet.playerId;
            try {
              sessionStorage.setItem(PLAYER_ID_KEY, packet.playerId);
            } catch {
              // ignore storage errors
            }
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this._acquireWakeLock();
              this.emit('status', {
                status: 'connected',
                reconnected: false,
                message: `Joined room ${cleanCode}`,
                roomCode: cleanCode,
                isHost: false,
              });
              resolve({ roomCode: cleanCode, playerId: this.playerId });
            }
            return;
          }

          if (packet.type === 'JOIN_REJECTED') {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this.disconnect();
              reject(new Error(packet.error || 'Join rejected by host.'));
            }
            return;
          }

          if (packet.type === 'STATE_SYNC') {
            this.emit('state', packet.view);
            return;
          }

          if (packet.type === 'CHAT_MESSAGE') {
            this.emit('chat', packet.message);
            return;
          }

          if (packet.type === 'ACTION_ERROR') {
            this.emit('error', { message: packet.error });
            return;
          }

          // [Step 4 — WebRTC Voice] Receive updated list of voice-enabled peers
          if (packet.type === 'VOICE_ROSTER') {
            this.voiceRoster = Array.isArray(packet.peers) ? packet.peers : [];
            this.emit('voice-roster', this.voiceRoster);
            return;
          }

          if (packet.type === 'VOICE_SIGNAL') {
            this.emit('voice-signal', {
              fromId: packet.fromId,
              signal: packet.signal,
            });
          }
        });

        conn.on('close', () => {
          if (this.hostConn !== conn) return;
          if (!settled) {
            // If host closed/was temporarily unavailable while backgrounded, retry handled by peer-unavailable/timer
            return;
          } else {
            this.emit('status', {
              status: 'disconnected',
              hostDisconnected: true,
              message: 'Host disconnected — room ended.',
              roomCode: cleanCode,
              isHost: false,
            });
          }
        });

        conn.on('error', (err) => {
          if (this.hostConn !== conn) return;
          const msg = err?.message || 'DataChannel connection error.';
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(msg));
          } else {
            this.emit('error', { message: msg });
          }
        });
      };

      peer.on('open', () => {
        gotPeerOpen = true;
        const wasReconnect = Boolean(this.hostConn);
        this._reconnectAttempts = 0;
        if (wasReconnect) {
          this.emit('status', {
            status: 'connected',
            reconnected: true,
            message: `Joined room ${cleanCode}`,
            roomCode: cleanCode,
            isHost: false,
          });
          return;
        }
        // [Step 4 — WebRTC Voice] Listen for incoming PeerJS audio calls on clients too
        peer.on('call', (call) => this.emit('incoming-call', { call }));
        this._attachResumeReconnect();
        attemptConnectToHost();
      });

      peer.on('error', (err) => {
        const errType = err?.type || 'unknown';
        // [Step 7] Retry briefly if host phone just switched apps while sharing link
        if (!settled && errType === 'peer-unavailable' && joinRetries < maxJoinRetries) {
          joinRetries += 1;
          this.emit('status', {
            status: 'connecting',
            message: `Waiting for room ${cleanCode} (${joinRetries}/${maxJoinRetries})...`,
            roomCode: cleanCode,
            isHost: false,
          });
          setTimeout(attemptConnectToHost, 1800);
          return;
        }

        const msg =
          errType === 'peer-unavailable'
            ? `Room "${cleanCode}" was not found. Make sure the Host tab stays open on their screen.`
            : `[${errType}] ${err?.message || 'PeerJS client error.'}`;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.disconnect();
          reject(new Error(msg));
        } else {
          this.emit('error', { message: msg });
        }
      });

      // [Step 6 — Mobile Signaling Resilience] Keep client signaling alive too
      peer.on('disconnected', () => {
        this._scheduleSignalingReconnect(false);
      });
    });

    return { roomCode: cleanCode, playerId: this.playerId };
  }

  /**
   * Host handler for incoming client DataChannels.
   * @private
   */
  _handleIncomingClient(conn) {
    conn.on('data', (packet) => {
      if (!packet || typeof packet.type !== 'string') return;

      if (packet.type === 'HELLO') {
        const requestedId = String(packet.playerId ?? '').trim() || randomToken('p');
        const sessionToken = packet.sessionToken ?? null;
        const playerName = String(packet.playerName ?? '').trim();

        const res = applyAction(this.hostState, requestedId, {
          type: 'JOIN_PLAYER',
          payload: {
            player: {
              id: requestedId,
              name: playerName,
              sessionToken,
            },
          },
        });

        if (!res.ok) {
          conn.send({ type: 'JOIN_REJECTED', error: res.error });
          setTimeout(() => conn.close(), 150);
          return;
        }

        this.hostState = res.nextState;
        // Resolve existing player id if matched via sessionToken reconnect
        const joinedPlayer = this.hostState.players.find(
          (p) =>
            p.id === requestedId ||
            (sessionToken && p.sessionToken && p.sessionToken === sessionToken)
        );
        const resolvedId = joinedPlayer.id;

        this.connectionsByPlayerId.set(resolvedId, conn);
        this.playerIdByPeerId.set(conn.peer, resolvedId);
        this.peerIdByPlayerId.set(resolvedId, conn.peer);
        this._hadClientsInRoom = true;

        conn.send({
          type: 'WELCOME',
          playerId: resolvedId,
          roomCode: this.roomCode,
        });

        this._broadcastState();
        // [Step 4 — WebRTC Voice] Send current voice roster to newly joined peer
        conn.send({ type: 'VOICE_ROSTER', peers: this._buildVoiceRoster() });
        return;
      }

      const actorId = this.playerIdByPeerId.get(conn.peer);
      if (!actorId) return;

      if (packet.type === 'ACTION') {
        const res = applyAction(this.hostState, actorId, packet.action);
        if (!res.ok) {
          conn.send({ type: 'ACTION_ERROR', error: res.error });
          return;
        }
        const prevPhase = this.hostState.phase;
        this.hostState = res.nextState;
        this._broadcastState();
        if (
          prevPhase !== PHASES.GAME_OVER &&
          this.hostState.phase === PHASES.GAME_OVER &&
          this.hostState.settings?.saveCustomPairsOnEnd
        ) {
          this.saveRoomCustomPairs({ manual: false });
        }
        return;
      }

      if (packet.type === 'CHAT') {
        this._relayChat(actorId, packet.text);
        return;
      }

      // [Step 4 — WebRTC Voice] Update voice roster when a client joins/leaves voice
      if (packet.type === 'VOICE_STATUS') {
        this._updateHostVoiceRoster(actorId, Boolean(packet.joined));
        return;
      }

      // [Upgrade 1 — Native WebRTC Signaling over DataChannel] Relay offer/answer/ICE to target peer
      if (packet.type === 'VOICE_SIGNAL') {
        this._relayVoiceSignal(actorId, packet.targetId, packet.signal);
      }
    });

    conn.on('close', () => {
      const playerId = this.playerIdByPeerId.get(conn.peer);
      if (!playerId) return;

      this.playerIdByPeerId.delete(conn.peer);
      // Ignore stale connection close if player already reconnected on a newer socket
      if (this.connectionsByPlayerId.get(playerId) !== conn) {
        return;
      }
      this.connectionsByPlayerId.delete(playerId);
      // [Step 4 — WebRTC Voice] Remove disconnected peer from voice roster
      if (this.voiceJoinedPlayerIds.delete(playerId)) {
        this._broadcastVoiceRoster();
      }

      if (this.hostState) {
        const res = applyAction(this.hostState, this.playerId, {
          type: 'SET_PLAYER_CONNECTED',
          payload: { playerId, connected: false },
        });
        if (res.ok) {
          this.hostState = res.nextState;
          this._broadcastState();
        }
        if (
          this._hadClientsInRoom &&
          this.connectionsByPlayerId.size === 0 &&
          this.hostState.settings?.saveCustomPairsOnEnd
        ) {
          this.saveRoomCustomPairs({ manual: false });
        }
      }
    });
  }

  _emitHostView() {
    if (!this.hostState) return;
    this.emit('state', getViewForPlayer(this.hostState, this.playerId));
  }

  _broadcastState() {
    if (!this.hostState) return;
    this._emitHostView();

    for (const [playerId, conn] of this.connectionsByPlayerId.entries()) {
      if (conn.open) {
        conn.send({
          type: 'STATE_SYNC',
          view: getViewForPlayer(this.hostState, playerId),
        });
      }
    }
  }

  _relayChat(senderId, rawText) {
    if (!this.hostState) return;
    const text = String(rawText ?? '').trim().slice(0, 300);
    if (!text) return;

    const sender = this.hostState.players.find((p) => p.id === senderId);
    if (!sender) return;

    const message = {
      id: randomToken('msg'),
      senderId,
      senderName: sender.name,
      text,
      timestamp: Date.now(),
    };

    this.emit('chat', message);
    for (const conn of this.connectionsByPlayerId.values()) {
      if (conn.open) {
        conn.send({ type: 'CHAT_MESSAGE', message });
      }
    }
  }

  /**
   * Sends a game intent to the Host (or applies locally if we are the Host).
   * @param {{ type: string, payload?: object }} action
   */
  dispatch(action) {
    if (this.isHost) {
      if (!this.hostState) return;
      if (action?.type === 'SAVE_CUSTOM_PAIRS_TO_SERVER') {
        this.saveRoomCustomPairs({ manual: true });
        return;
      }
      const res = applyAction(this.hostState, this.playerId, action);
      if (!res.ok) {
        this.emit('error', { message: res.error });
        return;
      }
      const prevPhase = this.hostState.phase;
      this.hostState = res.nextState;
      this._broadcastState();
      if (
        prevPhase !== PHASES.GAME_OVER &&
        this.hostState.phase === PHASES.GAME_OVER &&
        this.hostState.settings?.saveCustomPairsOnEnd
      ) {
        this.saveRoomCustomPairs({ manual: false });
      }
      return;
    }

    if (!this.hostConn || !this.hostConn.open) {
      this.emit('error', { message: 'Not connected to room host.' });
      return;
    }
    this.hostConn.send({ type: 'ACTION', action });
  }

  /**
   * Sends a discussion chat message across the room.
   * @param {string} text
   */
  sendChat(text) {
    if (this.isHost) {
      this._relayChat(this.playerId, text);
      return;
    }
    if (!this.hostConn || !this.hostConn.open) {
      this.emit('error', { message: 'Not connected to room host.' });
      return;
    }
    this.hostConn.send({ type: 'CHAT', text });
  }

  /** Exposes underlying PeerJS instance for Step 4 WebRTC voice calls. */
  getPeerInstance() {
    return this.peer;
  }

  /* [Previous Step 2 code — expanded in Step 4 with full voice roster signaling]
  getRemotePeerIds() {
    if (this.isHost) {
      return Array.from(this.peerIdByPlayerId.entries())
        .filter(([pid]) => pid !== this.playerId)
        .map(([, peerId]) => peerId);
    }
    return this.roomCode ? [roomCodeToPeerId(this.roomCode)] : [];
  }
  */

  // [Step 4 — WebRTC Voice] Host builds & broadcasts voice-enabled peer roster
  _buildVoiceRoster() {
    if (!this.hostState) return [];
    const roster = [];
    for (const playerId of this.voiceJoinedPlayerIds) {
      const peerId = this.peerIdByPlayerId.get(playerId);
      const player = this.hostState.players.find((p) => p.id === playerId);
      if (peerId && player) {
        roster.push({ playerId, peerId, name: player.name });
      }
    }
    return roster;
  }

  _broadcastVoiceRoster() {
    const peers = this._buildVoiceRoster();
    this.voiceRoster = peers;
    this.emit('voice-roster', peers);
    for (const conn of this.connectionsByPlayerId.values()) {
      if (conn.open) {
        conn.send({ type: 'VOICE_ROSTER', peers });
      }
    }
  }

  _updateHostVoiceRoster(playerId, joined) {
    if (joined) {
      this.voiceJoinedPlayerIds.add(playerId);
    } else {
      this.voiceJoinedPlayerIds.delete(playerId);
    }
    this._broadcastVoiceRoster();
  }

  /**
   * [Step 4 — WebRTC Voice] Announces whether this player joined or left voice chat.
   * @param {boolean} joined
   */
  setVoiceJoined(joined) {
    if (this.isHost) {
      this._updateHostVoiceRoster(this.playerId, Boolean(joined));
      return;
    }
    if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ type: 'VOICE_STATUS', joined: Boolean(joined) });
    }
  }

  /** [Step 4 — WebRTC Voice] Returns currently voice-enabled peers [{ playerId, peerId, name }]. */
  getVoicePeers() {
    return [...this.voiceRoster];
  }

  /** Returns merged ICE servers (default STUN + server ICE + browser saved TURN). */
  getIceServers() {
    const servers = this.peerOptions?.config?.iceServers;
    return Array.isArray(servers) ? [...servers] : [];
  }

  /** Updates backend API URL dynamically from Network Settings. */
  setBackendUrl(url) {
    this.backendUrl = normalizeBackendUrl(url);
    if (this.isHost && this.hostState) {
      this._loadCommunityBankOnHost();
    }
  }

  _relayVoiceSignal(fromId, targetId, signal) {
    if (!targetId || !signal) return;
    if (targetId === this.playerId) {
      this.emit('voice-signal', { fromId, signal });
      return;
    }
    const targetConn = this.connectionsByPlayerId.get(targetId);
    if (targetConn && targetConn.open) {
      targetConn.send({ type: 'VOICE_SIGNAL', fromId, signal });
    }
  }

  /** Relays a WebRTC signaling message (offer/answer/candidate) to another player. */
  sendVoiceSignal(targetId, signal) {
    if (this.isHost) {
      this._relayVoiceSignal(this.playerId, targetId, signal);
      return;
    }
    if (this.hostConn && this.hostConn.open) {
      this.hostConn.send({ type: 'VOICE_SIGNAL', targetId, signal });
    }
  }

  async _loadCommunityBankOnHost() {
    if (!this.isHost || !this.hostState || !this.backendUrl) return;
    const res = await fetchCommunityPairs(this.backendUrl, this.fetchFn);
    if (!res.ok || !this.hostState) return;
    const applied = applyAction(this.hostState, this.playerId, {
      type: 'SET_COMMUNITY_PAIRS',
      payload: { pairs: res.pairs, count: res.count },
    });
    if (applied.ok) {
      this.hostState = applied.nextState;
      this._broadcastState();
    }
  }

  /**
   * Persists unsaved room custom pairs to the configured backend (or test hook).
   */
  async saveRoomCustomPairs({ manual = false, keepalive = false } = {}) {
    if (!this.isHost || !this.hostState) return { ok: false };
    const unsaved = (this.hostState.customPairs || []).filter((p) => !p.savedToServer);
    if (unsaved.length === 0) {
      if (manual) {
        this.emit('notice', { message: 'All room custom pairs are already saved.' });
      }
      return { ok: true, count: this.hostState.communityWordCount || 0, addedCount: 0 };
    }
    if (this._savingCustomPairs) return { ok: false };
    this._savingCustomPairs = true;

    try {
      let result;
      if (this.onPersistCustomPairs) {
        result = await this.onPersistCustomPairs(unsaved, {
          roomCode: this.roomCode,
          keepalive,
        });
      } else {
        result = await saveCommunityPairs(this.backendUrl, unsaved, {
          fetchFn: this.fetchFn,
          keepalive,
        });
      }

      if (!result?.ok) {
        if (manual) {
          this.emit('error', {
            message: result?.error || 'Failed to save custom words to server.',
          });
        }
        return result || { ok: false };
      }

      if (this.hostState) {
        const applied = applyAction(this.hostState, this.playerId, {
          type: 'MARK_CUSTOM_PAIRS_SAVED',
          payload: {
            pairIds: unsaved.map((p) => p.id),
            communityWordCount: result.count,
            communityPairs: result.pairs,
          },
        });
        if (applied.ok) {
          this.hostState = applied.nextState;
          this._broadcastState();
        }
      }

      if (manual) {
        this.emit('notice', {
          message: `Saved ${unsaved.length} custom pair(s) to server bank!`,
        });
      }
      return result;
    } finally {
      this._savingCustomPairs = false;
    }
  }

  /** Returns known peer IDs for other players. */
  getRemotePeerIds() {
    if (this.isHost) {
      return Array.from(this.peerIdByPlayerId.entries())
        .filter(([pid]) => pid !== this.playerId)
        .map(([, peerId]) => peerId);
    }
    return this.roomCode ? [roomCodeToPeerId(this.roomCode)] : [];
  }

  async _acquireWakeLock() {
    try {
      if (typeof navigator !== 'undefined' && navigator.wakeLock?.request && !this._wakeLock) {
        this._wakeLock = await navigator.wakeLock.request('screen');
        this._wakeLock.addEventListener?.('release', () => {
          this._wakeLock = null;
        });
      }
    } catch {
      // Wake lock not supported or battery saver active
    }
  }

  _releaseWakeLock() {
    try {
      this._wakeLock?.release?.();
    } catch {
      // ignore
    }
    this._wakeLock = null;
  }

  /**
   * [Step 7] Re-creates a destroyed Host Peer under the same room code while keeping hostState intact.
   * @private
   */
  _recreateHostPeer() {
    if (this._manualDisconnect || !this.isHost || !this.roomCode || !this.hostState) return;
    const hostPeerId = roomCodeToPeerId(this.roomCode);
    const peer = new this.PeerClass(hostPeerId, this.peerOptions);
    this.peer = peer;

    peer.on('open', () => {
      this._reconnectAttempts = 0;
      this.emit('status', {
        status: 'connected',
        reconnected: true,
        message: `Hosting room ${this.roomCode}`,
        roomCode: this.roomCode,
        isHost: true,
      });
    });
    peer.on('connection', (conn) => this._handleIncomingClient(conn));
    peer.on('call', (call) => this.emit('incoming-call', { call }));
    peer.on('disconnected', () => this._scheduleSignalingReconnect(true));
    peer.on('error', (err) => {
      if (
        ['network', 'server-error', 'socket-error', 'socket-closed', 'unavailable-id'].includes(
          err?.type
        )
      ) {
        this._scheduleSignalingReconnect(true);
      }
    });
  }

  /** [Step 7] Manual reconnect trigger from UI status pill. */
  reconnectNow() {
    if (this._manualDisconnect || !this.roomCode) return;
    this._reconnectAttempts = 0;
    if (!this.peer || this.peer.destroyed) {
      if (this.isHost) this._recreateHostPeer();
      return;
    }
    if (this.peer.disconnected && typeof this.peer.reconnect === 'function') {
      this.emit('status', {
        status: 'reconnecting',
        message: 'Reconnecting...',
        roomCode: this.roomCode,
        isHost: this.isHost,
      });
      try {
        this.peer.reconnect();
      } catch {
        if (this.isHost) this._recreateHostPeer();
      }
    }
  }

  /**
   * [Step 6 & Step 7 — Mobile Signaling Resilience]
   * Automatically reconnects the PeerJS signaling WebSocket when mobile browsers
   * suspend background tabs or drop idle sockets, preserving the same room code.
   * @private
   */
  _scheduleSignalingReconnect(isHost) {
    if (this._manualDisconnect || !this.roomCode) return;

    if (this._reconnectAttempts >= 6) {
      this.emit('status', {
        status: 'disconnected',
        message: 'Connection lost — tap Reconnect',
        roomCode: this.roomCode,
        isHost,
      });
      return;
    }

    this.emit('status', {
      status: 'reconnecting',
      message: 'Reconnecting...',
      roomCode: this.roomCode,
      isHost,
    });

    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    const delayMs = Math.min(8000, 1000 * 2 ** this._reconnectAttempts);
    this._reconnectAttempts += 1;

    this._reconnectTimer = setTimeout(() => {
      if (this._manualDisconnect) return;
      if (!this.peer || this.peer.destroyed) {
        if (isHost) this._recreateHostPeer();
        return;
      }
      if (this.peer.disconnected && typeof this.peer.reconnect === 'function') {
        try {
          this.peer.reconnect();
        } catch {
          this._scheduleSignalingReconnect(isHost);
        }
      }
    }, delayMs);
  }

  /** @private */
  _attachResumeReconnect() {
    this._detachResumeReconnect();
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    this._boundResumeHandler = () => {
      if (document.visibilityState === 'hidden') return;
      if (this._manualDisconnect) return;
      this._acquireWakeLock();
      if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
        this.reconnectNow();
      } else if ((!this.peer || this.peer.destroyed) && this.isHost && this.hostState) {
        this._recreateHostPeer();
      }
    };

    document.addEventListener('visibilitychange', this._boundResumeHandler);
    window.addEventListener('online', this._boundResumeHandler);
  }

  /** @private */
  _detachResumeReconnect() {
    if (!this._boundResumeHandler || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this._boundResumeHandler);
    window.removeEventListener('online', this._boundResumeHandler);
    this._boundResumeHandler = null;
  }

  disconnect() {
    if (
      this.isHost &&
      this.hostState?.settings?.saveCustomPairsOnEnd &&
      (this.hostState.customPairs || []).some((p) => !p.savedToServer)
    ) {
      this.saveRoomCustomPairs({ manual: false, keepalive: true });
    }

    // [Step 6] Mark manual disconnect so auto-reconnect stops cleanly
    this._manualDisconnect = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._detachResumeReconnect();
    this._releaseWakeLock();
    this._hadClientsInRoom = false;

    for (const conn of this.connectionsByPlayerId.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connectionsByPlayerId.clear();
    this.playerIdByPeerId.clear();
    this.peerIdByPlayerId.clear();
    this.voiceJoinedPlayerIds.clear();
    this.voiceRoster = [];

    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // ignore
      }
      this.hostConn = null;
    }

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }

    this.hostState = null;
    this.isHost = false;
    this.roomCode = null;
  }
}
