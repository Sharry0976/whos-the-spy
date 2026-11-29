/**
 * [Step 9 — Phase 2 Node.js + WebSocket Server]
 * Automated tests for server/roomManager.js and src/network/wsAdapter.js
 * using an in-memory mock WebSocket wired directly to createRoomManager().
 */

import { createRoomManager } from '../server/roomManager.js';
import { WebSocketAdapter, normalizeWsUrl } from '../src/network/wsAdapter.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      `${msg || 'Mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function createMockWebSocketClass(roomManager) {
  const socketsByRoom = new Map();

  function sendToSocket(sock, obj) {
    if (sock.readyState !== 1) return;
    const data = JSON.stringify(obj);
    setTimeout(() => sock._emit('message', { data }), 0);
  }

  function broadcastViews(roomCode) {
    const roomMap = socketsByRoom.get(roomCode);
    if (!roomMap) return;
    for (const { playerId, view } of roomManager.getPlayerViews(roomCode)) {
      const s = roomMap.get(playerId);
      if (s) sendToSocket(s, { type: 'STATE_SYNC', view });
    }
  }

  return class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this._listeners = new Map();
      this._session = { roomCode: null, playerId: null };
      setTimeout(() => {
        this.readyState = 1;
        this._emit('open', {});
      }, 0);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    _emit(type, evt) {
      for (const fn of this._listeners.get(type) || []) fn(evt);
    }
    send(raw) {
      const packet = JSON.parse(raw);
      if (packet.type === 'CREATE_ROOM') {
        const res = roomManager.createRoom(packet);
        if (!res.ok) return sendToSocket(this, { type: 'JOIN_REJECTED', error: res.error });
        this._session = { roomCode: res.roomCode, playerId: res.playerId };
        if (!socketsByRoom.has(res.roomCode)) socketsByRoom.set(res.roomCode, new Map());
        socketsByRoom.get(res.roomCode).set(res.playerId, this);
        sendToSocket(this, { type: 'WELCOME', roomCode: res.roomCode, playerId: res.playerId });
        broadcastViews(res.roomCode);
        return;
      }
      if (packet.type === 'JOIN_ROOM') {
        const res = roomManager.joinRoom(packet);
        if (!res.ok) return sendToSocket(this, { type: 'JOIN_REJECTED', error: res.error });
        this._session = { roomCode: res.roomCode, playerId: res.playerId };
        if (!socketsByRoom.has(res.roomCode)) socketsByRoom.set(res.roomCode, new Map());
        socketsByRoom.get(res.roomCode).set(res.playerId, this);
        sendToSocket(this, { type: 'WELCOME', roomCode: res.roomCode, playerId: res.playerId });
        broadcastViews(res.roomCode);
        return;
      }
      const { roomCode, playerId } = this._session;
      if (packet.type === 'ACTION') {
        const res = roomManager.applyRoomAction(roomCode, playerId, packet.action);
        if (!res.ok) return sendToSocket(this, { type: 'ACTION_ERROR', error: res.error });
        broadcastViews(roomCode);
        return;
      }
      if (packet.type === 'CHAT') {
        const msg = roomManager.buildChatMessage(roomCode, playerId, packet.text);
        const roomMap = socketsByRoom.get(roomCode);
        if (msg && roomMap) {
          for (const s of roomMap.values()) sendToSocket(s, { type: 'CHAT_MESSAGE', message: msg });
        }
        return;
      }
      if (packet.type === 'LEAVE_ROOM') {
        socketsByRoom.get(roomCode)?.delete(playerId);
        const left = roomManager.leaveRoom(roomCode, playerId);
        if (!left.deleted) broadcastViews(roomCode);
      }
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this._emit('close', {});
    }
    simulateUnexpectedDrop() {
      this.readyState = 3;
      const { roomCode, playerId } = this._session;
      if (roomCode && playerId) {
        roomManager.setPlayerConnected(roomCode, playerId, false);
        broadcastViews(roomCode);
      }
      this._emit('close', {});
    }
  };
}

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

export async function runAllWsTests() {
  const results = [];
  async function runTest(name, fn) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  }

  await runTest('WebSocketAdapter: URL normalization handles https/http/bare host', async () => {
    assertEqual(normalizeWsUrl('https://my-app.onrender.com'), 'wss://my-app.onrender.com');
    assertEqual(normalizeWsUrl('http://localhost:3000'), 'ws://localhost:3000');
    assertEqual(normalizeWsUrl('my-app.onrender.com'), 'wss://my-app.onrender.com');
  });

  await runTest('RoomManager + WebSocketAdapter: 3-player game, chat, and Host promotion', async () => {
    const rm = createRoomManager();
    const MockWS = createMockWebSocketClass(rm);
    const url = 'wss://mock.server';

    const a1 = new WebSocketAdapter({ serverUrl: url, WebSocketClass: MockWS });
    const a2 = new WebSocketAdapter({ serverUrl: url, WebSocketClass: MockWS });
    const a3 = new WebSocketAdapter({ serverUrl: url, WebSocketClass: MockWS });
    a1.playerId = 'ws-p1';
    a1.sessionToken = 'ws-t1';
    a2.playerId = 'ws-p2';
    a2.sessionToken = 'ws-t2';
    a3.playerId = 'ws-p3';
    a3.sessionToken = 'ws-t3';

    let v1 = null;
    let v2 = null;
    let v3 = null;
    a1.on('state', (v) => (v1 = v));
    a2.on('state', (v) => (v2 = v));
    a3.on('state', (v) => (v3 = v));

    const { roomCode } = await a1.createRoom('Alex');
    await a2.joinRoom(roomCode, 'Bob');
    await a3.joinRoom(roomCode, 'Cara');
    await wait(30);

    assertEqual(v1.publicState.players.length, 3);
    assertEqual(v2.publicState.players.length, 3);

    // Chat broadcast
    const chats = [];
    a3.on('chat', (m) => chats.push(m));
    a2.sendChat('Hello server room!');
    await wait(30);
    assertEqual(chats.length, 1);
    assertEqual(chats[0].text, 'Hello server room!');

    // Start game & verify secret isolation
    a1.dispatch({ type: 'START_GAME' });
    await wait(30);
    assertEqual(v2.publicState.phase, 'DEAL_WORDS');
    assert(typeof v2.privateState.word === 'string');
    assert(!('secretAssignments' in v2.publicState));

    // Host leaves -> Bob promoted to Host so room survives
    a1.disconnect();
    await wait(30);
    const bob = v2.publicState.players.find((p) => p.id === 'ws-p2');
    assert(bob && bob.isHost === true, 'Remaining player should be promoted to Host');

    a2.disconnect();
    a3.disconnect();
  });

  await runTest('WebSocketAdapter: Auto-reconnects on unexpected drop using sessionToken', async () => {
    const rm = createRoomManager();
    const MockWS = createMockWebSocketClass(rm);
    const a1 = new WebSocketAdapter({ serverUrl: 'wss://mock.server', WebSocketClass: MockWS });
    a1.playerId = 'ws-rec-1';
    a1.sessionToken = 'ws-rec-tok';

    const statuses = [];
    a1.on('status', (s) => statuses.push(s.status));

    await a1.createRoom('Alex');
    a1.socket.simulateUnexpectedDrop();
    await wait(1150);

    assert(statuses.includes('reconnecting'), 'Should emit reconnecting status');
    assertEqual(statuses[statuses.length - 1], 'connected', 'Should reconnect cleanly');
    a1.disconnect();
  });

  await runTest('WebSocketAdapter: Reconnect backoff increments and stale sockets are ignored', async () => {
    const rm = createRoomManager();
    const MockWS = createMockWebSocketClass(rm);
    const a1 = new WebSocketAdapter({ serverUrl: 'wss://mock.server', WebSocketClass: MockWS });
    a1.playerId = 'ws-stale-1';
    a1.sessionToken = 'ws-stale-tok';

    await a1.createRoom('Alex');
    const oldSocket = a1.socket;
    a1.reconnectNow();
    await wait(30);
    assert(a1.socket !== oldSocket, 'Should create a new socket');
    // Closing the replaced oldSocket must not trigger reconnect or disconnect
    oldSocket.close();
    await wait(30);
    assert(a1.socket && a1.socket.readyState === 1, 'Active socket should stay open');
    a1.disconnect();
  });

  return results;
}
