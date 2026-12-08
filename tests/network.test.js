/**
 * [Step 2 — Network Adapter & PeerJS Lobby]
 * Automated protocol tests for PeerJSAdapter using an in-memory mock Peer broker.
 * Verifies Host/Client room creation, join handshake, per-player secret isolation,
 * action dispatch/error routing, chat relay, and host disconnect detection.
 */

import { PeerJSAdapter } from '../src/network/peerjsAdapter.js';

function assert(condition, message) {
  if (!condition) throw new Error(message || 'Assertion failed');
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message || 'Mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

/** Minimal in-memory PeerJS simulator connecting two PeerJSAdapter instances */
function createMockPeerClass() {
  const registry = new Map();
  let seq = 1;

  class MockConn {
    constructor(remotePeerId) {
      this.peer = remotePeerId;
      this.open = false;
      this._handlers = new Map();
      this._partner = null;
    }
    on(evt, fn) {
      if (!this._handlers.has(evt)) this._handlers.set(evt, []);
      this._handlers.get(evt).push(fn);
    }
    _emit(evt, data) {
      for (const fn of this._handlers.get(evt) || []) fn(data);
    }
    send(data) {
      const cloned = JSON.parse(JSON.stringify(data));
      setTimeout(() => this._partner?._emit('data', cloned), 0);
    }
    close() {
      if (!this.open) return;
      this.open = false;
      this._emit('close');
      if (this._partner && this._partner.open) {
        this._partner.open = false;
        this._partner._emit('close');
      }
    }
  }

  return class MockPeer {
    constructor(id) {
      this.id = id || `mock-client-${seq++}`;
      this._handlers = new Map();
      this.disconnected = false;
      this.destroyed = false;
      this.reconnectCalls = 0;
      if (registry.has(this.id)) {
        setTimeout(() => this._emit('error', { type: 'unavailable-id', message: 'ID taken' }), 0);
        return;
      }
      registry.set(this.id, this);
      setTimeout(() => this._emit('open', this.id), 0);
    }
    reconnect() {
      this.reconnectCalls += 1;
      this.disconnected = false;
      setTimeout(() => this._emit('open', this.id), 0);
    }
    on(evt, fn) {
      if (!this._handlers.has(evt)) this._handlers.set(evt, []);
      this._handlers.get(evt).push(fn);
    }
    _emit(evt, data) {
      for (const fn of this._handlers.get(evt) || []) fn(data);
    }
    connect(targetId) {
      const clientConn = new MockConn(targetId);
      const targetPeer = registry.get(targetId);
      if (!targetPeer) {
        setTimeout(
          () => this._emit('error', { type: 'peer-unavailable', message: 'Not found' }),
          0
        );
        return clientConn;
      }
      const hostConn = new MockConn(this.id);
      clientConn._partner = hostConn;
      hostConn._partner = clientConn;

      setTimeout(() => {
        targetPeer._emit('connection', hostConn);
        hostConn.open = true;
        clientConn.open = true;
        hostConn._emit('open');
        clientConn._emit('open');
      }, 0);
      return clientConn;
    }
    destroy() {
      this.destroyed = true;
      registry.delete(this.id);
    }
  };
}

const wait = (ms = 25) => new Promise((r) => setTimeout(r, ms));

export async function runAllNetworkTests() {
  const results = [];

  async function runTest(name, fn) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  }

  await runTest('PeerJSAdapter: Host creates room, 2 clients join, state syncs', async () => {
    const MockPeer = createMockPeerClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    const c1 = new PeerJSAdapter({ PeerClass: MockPeer });
    const c2 = new PeerJSAdapter({ PeerClass: MockPeer });
    // Ensure distinct identities in same browser tab test
    c1.playerId = 'p-client-1';
    c1.sessionToken = 'tok-c1';
    c2.playerId = 'p-client-2';
    c2.sessionToken = 'tok-c2';

    let hostView = null;
    let c1View = null;
    let c2View = null;
    host.on('state', (v) => (hostView = v));
    c1.on('state', (v) => (c1View = v));
    c2.on('state', (v) => (c2View = v));

    const { roomCode } = await host.createRoom('Alex');
    assertEqual(roomCode.length, 5, 'Room code length');
    await c1.joinRoom(roomCode, 'Bob');
    await c2.joinRoom(roomCode, 'Cara');
    await wait(30);

    assertEqual(hostView.publicState.players.length, 3, 'Host sees 3 players');
    assertEqual(c1View.publicState.players.length, 3, 'Client 1 sees 3 players');
    assertEqual(c2View.publicState.players.length, 3, 'Client 2 sees 3 players');

    // Client 1 adds custom word pair -> Client 2 must NOT see the words
    c1.dispatch({ type: 'ADD_CUSTOM_PAIR', payload: { wordA: 'Mango', wordB: 'Papaya' } });
    await wait(30);

    assertEqual(c2View.publicState.customWordCount, 1, 'Public count updated');
    assertEqual(c1View.privateState.myCustomPairs.length, 1, 'Submitter sees own pair');
    assertEqual(c2View.privateState.myCustomPairs.length, 0, 'Other player cannot see pair');

    // Non-host trying START_GAME receives ACTION_ERROR
    let c1Error = null;
    c1.on('error', (e) => (c1Error = e.message));
    c1.dispatch({ type: 'START_GAME' });
    await wait(30);
    assert(c1Error && c1Error.includes('host'), 'Non-host START_GAME rejected');

    // Chat relay works across all peers
    const c2Chats = [];
    c2.on('chat', (m) => c2Chats.push(m));
    c1.sendChat('Hello lobby!');
    await wait(30);
    assertEqual(c2Chats.length, 1);
    assertEqual(c2Chats[0].senderName, 'Bob');
    assertEqual(c2Chats[0].text, 'Hello lobby!');

    // Host starts game -> everyone gets private word without seeing others' words
    host.dispatch({ type: 'START_GAME' });
    await wait(30);
    assertEqual(c1View.publicState.phase, 'DEAL_WORDS');
    assert(typeof c1View.privateState.word === 'string');
    assert(!('secretAssignments' in c1View.publicState));

    // Host disconnect notifies clients
    let c1HostDropped = false;
    c1.on('status', (s) => {
      if (s.hostDisconnected) c1HostDropped = true;
    });
    host.disconnect();
    await wait(30);
    assert(c1HostDropped, 'Client detects host disconnect');
  });

  // [Step 6 — Mobile Signaling Resilience] Verify PeerJS host auto-reconnects after idle/background drop
  await runTest('PeerJSAdapter: Host auto-reconnects when signaling drops', async () => {
    const MockPeer = createMockPeerClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    const statuses = [];
    host.on('status', (s) => statuses.push(s.status));

    await host.createRoom('Alex');
    const peer = host.getPeerInstance();
    peer.disconnected = true;
    peer._emit('disconnected');

    await wait(1150);
    assert(peer.reconnectCalls === 1, 'Host should automatically call peer.reconnect()');
    assert(statuses.includes('reconnecting'), 'Should emit reconnecting status');
    assertEqual(statuses[statuses.length - 1], 'connected', 'Should return to connected status');
    host.disconnect();
  });

  // [Step 7 — Mobile Wake Lock & Hardened Join] Client retries peer-unavailable if Host is waking up
  await runTest('PeerJSAdapter: Client retries peer-unavailable while Host recovers', async () => {
    const MockPeer = createMockPeerClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    const client = new PeerJSAdapter({ PeerClass: MockPeer });
    client.playerId = 'p-retry-1';
    client.sessionToken = 'tok-retry-1';

    const { roomCode } = await host.createRoom('Alex');
    const hostPeer = host.getPeerInstance();
    // Simulate host temporarily destroyed while backgrounded, then recovering 900ms later
    hostPeer.destroy();

    setTimeout(() => {
      host.reconnectNow();
    }, 900);

    const joined = await client.joinRoom(roomCode, 'Sam');
    assertEqual(joined.roomCode, roomCode);
    client.disconnect();
    host.disconnect();
  });

  await runTest('PeerJSAdapter: Community bank spoiler-free sync & saveCustomPairsOnEnd lifecycle', async () => {
    const MockPeer = createMockPeerClass();
    const serverStore = [{ wordA: 'Espresso', wordB: 'Americano' }];
    const fetchCalls = [];
    const mockFetch = async (url, init = {}) => {
      fetchCalls.push({ url, method: init.method || 'GET', keepalive: Boolean(init.keepalive), body: init.body });
      if ((init.method || 'GET') === 'POST') {
        const parsed = JSON.parse(init.body);
        const before = serverStore.length;
        for (const p of parsed.pairs) {
          if (!serverStore.some((s) => s.wordA === p.wordA && s.wordB === p.wordB)) {
            serverStore.push(p);
          }
        }
        return {
          ok: true,
          json: async () => ({ count: serverStore.length, addedCount: serverStore.length - before, pairs: serverStore }),
        };
      }
      return {
        ok: true,
        json: async () => ({ count: serverStore.length, pairs: serverStore }),
      };
    };

    const host = new PeerJSAdapter({
      PeerClass: MockPeer,
      backendUrl: 'https://bank.example.test',
      fetchFn: mockFetch,
    });
    const c1 = new PeerJSAdapter({ PeerClass: MockPeer });
    c1.playerId = 'p-c1';
    c1.sessionToken = 'tok-c1';

    let hostView = null;
    let c1View = null;
    host.on('state', (v) => (hostView = v));
    c1.on('state', (v) => (c1View = v));

    const { roomCode } = await host.createRoom('Alex');
    await wait(30);
    await c1.joinRoom(roomCode, 'Bob');
    await wait(30);

    // Client sees communityWordCount without raw saved words
    assertEqual(hostView.publicState.communityWordCount, 1, 'Host loaded server count');
    assertEqual(c1View.publicState.communityWordCount, 1, 'Client sees server count');
    assert(!('communityPairs' in c1View.publicState), 'Server saved pairs remain hidden from client');

    // Enable saveCustomPairsOnEnd & add custom pair
    host.dispatch({ type: 'UPDATE_SETTINGS', payload: { saveCustomPairsOnEnd: true } });
    c1.dispatch({ type: 'ADD_CUSTOM_PAIR', payload: { wordA: 'Mango', wordB: 'Papaya' } });
    await wait(40);

    // Manual SAVE_CUSTOM_PAIRS_TO_SERVER saves Mango/Papaya
    host.dispatch({ type: 'SAVE_CUSTOM_PAIRS_TO_SERVER' });
    await wait(40);
    assertEqual(serverStore.length, 2, 'Manual save persisted Mango/Papaya');

    // Add another unsaved pair and simulate client disconnecting (last remote client leaves)
    c1.dispatch({ type: 'ADD_CUSTOM_PAIR', payload: { wordA: 'Lychee', wordB: 'Rambutan' } });
    await wait(40);
    c1.disconnect();
    await wait(60);
    assertEqual(serverStore.length, 3, 'All-clients-disconnected auto-saved Lychee/Rambutan');

    // Add one more unsaved pair and simulate Host disconnecting (calls keepalive save)
    host.dispatch({ type: 'ADD_CUSTOM_PAIR', payload: { wordA: 'Kiwi', wordB: 'Fig' } });
    await wait(40);
    host.disconnect();
    await wait(40);
    assertEqual(serverStore.length, 4, 'Host disconnect auto-saved Kiwi/Fig');
    assert(fetchCalls.some((c) => c.method === 'POST' && c.keepalive === true), 'Host disconnect uses keepalive fetch');
  });

  await runTest('PeerJSAdapter: Reconnect emits status.reconnected = true', async () => {
    const MockPeer = createMockPeerClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    const events = [];
    host.on('status', (s) => events.push(s));

    await host.createRoom('Alex');
    const peer = host.getPeerInstance();
    peer.disconnected = true;
    peer._emit('disconnected');

    await wait(1150);
    const reconn = events.filter((e) => e.status === 'connected').pop();
    assert(reconn?.reconnected === true, 'Reconnected signaling should emit reconnected: true');
    host.disconnect();
  });

  return results;
}
