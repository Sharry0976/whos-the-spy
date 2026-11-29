/**
 * [Step 2 — Network Adapter & PeerJS Lobby]
 * Transport-agnostic NetworkAdapter contract & tiny event emitter.
 *
 * The UI only talks to this interface. Swapping Phase 1 (PeerJS WebRTC)
 * for Phase 2 (Node.js WebSocket) only changes which adapter is instantiated
 * in src/main.js.
 */

export class NetworkAdapter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this._listeners = new Map();
  }

  /**
   * Subscribe to adapter events: 'state', 'chat', 'status', 'error', 'voice'.
   * @param {string} event
   * @param {Function} handler
   * @returns {Function} Unsubscribe function
   */
  on(event, handler) {
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  /**
   * Unsubscribe from an adapter event.
   * @param {string} event
   * @param {Function} handler
   */
  off(event, handler) {
    const set = this._listeners.get(event);
    if (set) set.delete(handler);
  }

  /**
   * Emit an event to all registered listeners.
   * @protected
   * @param {string} event
   * @param {*} payload
   */
  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const handler of set) {
      handler(payload);
    }
  }

  /** @returns {Promise<{ roomCode: string, playerId: string }>} */
  async createRoom(_playerName) {
    throw new Error('createRoom() must be implemented by subclass');
  }

  /** @returns {Promise<{ roomCode: string, playerId: string }>} */
  async joinRoom(_roomCode, _playerName) {
    throw new Error('joinRoom() must be implemented by subclass');
  }

  /** @param {{ type: string, payload?: object }} _action */
  dispatch(_action) {
    throw new Error('dispatch() must be implemented by subclass');
  }

  /** @param {string} _text */
  sendChat(_text) {
    throw new Error('sendChat() must be implemented by subclass');
  }

  disconnect() {
    throw new Error('disconnect() must be implemented by subclass');
  }
}
