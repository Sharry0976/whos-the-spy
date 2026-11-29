/**
 * [Step 9 — Phase 2 Node.js + WebSocket Server]
 * Production WebSocket NetworkAdapter connecting thin browser clients to server/server.js.
 * Implements the exact same NetworkAdapter contract as PeerJSAdapter.
 */

/* [Previous Step 2 code — replaced in Step 9 with full WebSocket implementation]
import { NetworkAdapter } from './adapter.js';

export class WebSocketAdapter extends NetworkAdapter {
  constructor(serverUrl = '') {
    super();
    this.serverUrl = serverUrl;
    this.socket = null;
  }
  async createRoom(_playerName) {
    throw new Error('WebSocketAdapter is a Phase 2 stub. Use PeerJSAdapter for Phase 1 GitHub Pages hosting.');
  }
  async joinRoom(_roomCode, _playerName) {
    throw new Error('WebSocketAdapter is a Phase 2 stub. Use PeerJSAdapter for Phase 1 GitHub Pages hosting.');
  }
  dispatch(_action) {
    throw new Error('WebSocketAdapter.dispatch() not connected (Phase 2 stub).');
  }
  sendChat(_text) {
    throw new Error('WebSocketAdapter.sendChat() not connected (Phase 2 stub).');
  }
  disconnect() {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }
}
*/

import { NetworkAdapter } from './adapter.js';

const WS_URL_STORAGE_KEY = 'wspy_ws_server_url';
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
  return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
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
    return { sessionToken: randomToken('tok'), playerId: randomToken('p') };
  }
}

export function normalizeWsUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('https://')) return 'wss://' + trimmed.slice(8);
  if (trimmed.startsWith('http://')) return 'ws://' + trimmed.slice(7);
  if (!trimmed.startsWith('ws://') && !trimmed.startsWith('wss://')) {
    return `wss://${trimmed}`;
  }
  return trimmed;
}

export function loadSavedWsUrl() {
  try {
    return localStorage.getItem(WS_URL_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveWsUrl(url) {
  try {
    const clean = normalizeWsUrl(url);
    if (!clean) localStorage.removeItem(WS_URL_STORAGE_KEY);
    else localStorage.setItem(WS_URL_STORAGE_KEY, clean);
  } catch {
    // ignore
  }
}

export class WebSocketAdapter extends NetworkAdapter {
  /**
   * @param {object} [options={}]
   * @param {string} [options.serverUrl]
   * @param {Function} [options.WebSocketClass]
   */
  constructor(options = {}) {
    super();
    this.serverUrl = normalizeWsUrl(options.serverUrl || loadSavedWsUrl());
    this.WebSocketClass = options.WebSocketClass || globalThis.WebSocket;

    const identity = getOrCreateSessionIdentity();
    this.sessionToken = identity.sessionToken;
    this.playerId = identity.playerId;

    this.socket = null;
    this.roomCode = null;
    this.playerName = null;
    this.isHost = false;

    this._manualDisconnect = false;
    this._reconnectTimer = null;
    this._reconnectAttempts = 0;
  }

  setServerUrl(url) {
    this.serverUrl = normalizeWsUrl(url);
  }

  _requireSocketSupport() {
    if (!this.WebSocketClass) {
      throw new Error('WebSocket is not supported in this browser.');
    }
    if (!this.serverUrl) {
      throw new Error('Please enter a WebSocket Server URL in Network Settings first.');
    }
  }

  async _connectAndSend(handshakePacket, statusText, { resetAttempts = true } = {}) {
    this._requireSocketSupport();
    this.disconnect({ sendLeave: false });
    this._manualDisconnect = false;
    if (resetAttempts) {
      this._reconnectAttempts = 0;
    }

    this.emit('status', {
      status: 'connecting',
      message: statusText,
      roomCode: this.roomCode,
      isHost: this.isHost,
    });

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new this.WebSocketClass(this.serverUrl);
      this.socket = ws;

      const timer = setTimeout(() => {
        if (!settled && this.socket === ws) {
          settled = true;
          this.disconnect({ sendLeave: false });
          reject(new Error(`Timed out connecting to server (${this.serverUrl}).`));
        }
      }, 15000);

      ws.addEventListener('open', () => {
        if (this.socket !== ws) return;
        this._reconnectAttempts = 0;
        ws.send(JSON.stringify(handshakePacket));
      });

      ws.addEventListener('message', (event) => {
        if (this.socket !== ws) return;
        let packet;
        try {
          packet = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!packet || typeof packet.type !== 'string') return;

        if (packet.type === 'WELCOME') {
          this.roomCode = packet.roomCode;
          this.playerId = packet.playerId;
          try {
            sessionStorage.setItem(PLAYER_ID_KEY, packet.playerId);
          } catch {
            // ignore
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this.emit('status', {
              status: 'connected',
              message: `Connected to room ${this.roomCode}`,
              roomCode: this.roomCode,
              isHost: this.isHost,
            });
            resolve({ roomCode: this.roomCode, playerId: this.playerId });
          } else {
            this.emit('status', {
              status: 'connected',
              message: `Reconnected to room ${this.roomCode}`,
              roomCode: this.roomCode,
              isHost: this.isHost,
            });
          }
          return;
        }

        if (packet.type === 'JOIN_REJECTED') {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this.disconnect({ sendLeave: false });
            reject(new Error(packet.error || 'Rejected by server.'));
          }
          return;
        }

        if (packet.type === 'STATE_SYNC') {
          const me = packet.view?.publicState?.players?.find(
            (p) => p.id === this.playerId
          );
          if (me) this.isHost = Boolean(me.isHost);
          this.emit('state', packet.view);
          return;
        }

        if (packet.type === 'CHAT_MESSAGE') {
          this.emit('chat', packet.message);
          return;
        }

        if (packet.type === 'ACTION_ERROR') {
          this.emit('error', { message: packet.error });
        }
      });

      ws.addEventListener('error', () => {
        if (this.socket !== ws) return;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Could not connect to server at ${this.serverUrl}.`));
        }
      });

      ws.addEventListener('close', () => {
        if (this.socket !== ws) return;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Connection closed by server (${this.serverUrl}).`));
          return;
        }
        if (!this._manualDisconnect && this.roomCode) {
          this._scheduleReconnect();
        }
      });
    });
  }

  _scheduleReconnect() {
    if (this._manualDisconnect || !this.roomCode || !this.playerName) return;
    if (this._reconnectAttempts >= 6) {
      this.emit('status', {
        status: 'disconnected',
        message: 'Disconnected (Tap to retry)',
        roomCode: this.roomCode,
        isHost: this.isHost,
      });
      return;
    }

    this.emit('status', {
      status: 'reconnecting',
      message: 'Reconnecting to server...',
      roomCode: this.roomCode,
      isHost: this.isHost,
    });

    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    const delayMs = Math.min(8000, 1000 * 2 ** this._reconnectAttempts);
    this._reconnectAttempts += 1;

    this._reconnectTimer = setTimeout(() => {
      if (this._manualDisconnect || !this.roomCode) return;
      this._connectAndSend(
        {
          type: 'JOIN_ROOM',
          roomCode: this.roomCode,
          playerName: this.playerName,
          playerId: this.playerId,
          sessionToken: this.sessionToken,
        },
        'Reconnecting...',
        { resetAttempts: false }
      ).catch(() => {
        this._scheduleReconnect();
      });
    }, delayMs);
  }

  reconnectNow() {
    if (this._manualDisconnect || !this.roomCode || !this.playerName) return;
    this._reconnectAttempts = 0;
    this._connectAndSend(
      {
        type: 'JOIN_ROOM',
        roomCode: this.roomCode,
        playerName: this.playerName,
        playerId: this.playerId,
        sessionToken: this.sessionToken,
      },
      'Reconnecting...'
    ).catch(() => {
      this._scheduleReconnect();
    });
  }

  async createRoom(playerName) {
    const cleanName = String(playerName ?? '').trim();
    if (!cleanName) throw new Error('Please enter your name before creating a room.');
    this.isHost = true;
    this.playerName = cleanName;
    this.roomCode = null;
    return this._connectAndSend(
      {
        type: 'CREATE_ROOM',
        playerName: cleanName,
        playerId: this.playerId,
        sessionToken: this.sessionToken,
      },
      'Creating room on server...'
    );
  }

  async joinRoom(roomCode, playerName) {
    const cleanCode = String(roomCode ?? '').trim().toUpperCase();
    const cleanName = String(playerName ?? '').trim();
    if (!cleanCode || cleanCode.length < 4) throw new Error('Please enter a valid room code.');
    if (!cleanName) throw new Error('Please enter your name before joining.');
    this.isHost = false;
    this.roomCode = cleanCode;
    this.playerName = cleanName;
    return this._connectAndSend(
      {
        type: 'JOIN_ROOM',
        roomCode: cleanCode,
        playerName: cleanName,
        playerId: this.playerId,
        sessionToken: this.sessionToken,
      },
      `Joining room ${cleanCode}...`
    );
  }

  dispatch(action) {
    if (!this.socket || this.socket.readyState !== 1) {
      this.emit('error', { message: 'Not connected to game server.' });
      return;
    }
    this.socket.send(JSON.stringify({ type: 'ACTION', action }));
  }

  sendChat(text) {
    if (!this.socket || this.socket.readyState !== 1) {
      this.emit('error', { message: 'Not connected to game server.' });
      return;
    }
    this.socket.send(JSON.stringify({ type: 'CHAT', text }));
  }

  disconnect({ sendLeave = true } = {}) {
    this._manualDisconnect = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.socket) {
      if (sendLeave && this.socket.readyState === 1 && this.roomCode) {
        try {
          this.socket.send(JSON.stringify({ type: 'LEAVE_ROOM' }));
        } catch {
          // ignore
        }
      }
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    if (sendLeave) {
      this.roomCode = null;
      this.isHost = false;
    }
  }
}
