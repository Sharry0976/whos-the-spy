/**
 * [Step 2 — Network Adapter & PeerJS Lobby]
 * Phase 2 WebSocket client stub.
 *
 * Implements the same NetworkAdapter contract as PeerJSAdapter so migrating
 * to a dedicated Node.js + WebSocket server later only requires implementing
 * the WebSocket transport here and swapping one line in src/main.js.
 */

import { NetworkAdapter } from './adapter.js';

export class WebSocketAdapter extends NetworkAdapter {
  /**
   * @param {string} serverUrl - e.g. 'wss://your-server.example.com'
   */
  constructor(serverUrl = '') {
    super();
    this.serverUrl = serverUrl;
    this.socket = null;
  }

  async createRoom(_playerName) {
    throw new Error(
      'WebSocketAdapter is a Phase 2 stub. Use PeerJSAdapter for Phase 1 GitHub Pages hosting.'
    );
  }

  async joinRoom(_roomCode, _playerName) {
    throw new Error(
      'WebSocketAdapter is a Phase 2 stub. Use PeerJSAdapter for Phase 1 GitHub Pages hosting.'
    );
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
