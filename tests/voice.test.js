/**
 * [Step 4 — Built-in WebRTC Voice & Polish]
 * Tests for voiceControls.js and PeerJSAdapter voice roster signaling
 * using mocked MediaStream and Peer instances.
 */

import { PeerJSAdapter } from '../src/network/peerjsAdapter.js';
import { createVoiceController } from '../src/ui/voiceControls.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function createFakeStream() {
  const track = { enabled: true, stopped: false, stop() { this.stopped = true; } };
  return {
    track,
    getAudioTracks() { return [track]; },
    getTracks() { return [track]; },
  };
}

function createMockPeerWithCalls() {
  const registry = new Map();
  let seq = 1;

  class MockDataConn {
    constructor(remotePeerId) {
      this.peer = remotePeerId;
      this.open = false;
      this._h = new Map();
      this._partner = null;
    }
    on(e, fn) {
      if (!this._h.has(e)) this._h.set(e, []);
      this._h.get(e).push(fn);
    }
    _emit(e, d) {
      for (const fn of this._h.get(e) || []) fn(d);
    }
    send(d) {
      const cloned = JSON.parse(JSON.stringify(d));
      setTimeout(() => this._partner?._emit('data', cloned), 0);
    }
    close() {
      this.open = false;
      this._emit('close');
    }
  }

  class MockMediaConn {
    constructor(remotePeerId) {
      this.peer = remotePeerId;
      this._h = new Map();
      this.answered = false;
    }
    on(e, fn) {
      if (!this._h.has(e)) this._h.set(e, []);
      this._h.get(e).push(fn);
    }
    answer() {
      this.answered = true;
    }
    close() {
      for (const fn of this._h.get('close') || []) fn();
    }
  }

  return class MockPeer {
    constructor(id) {
      this.id = id || `peer-${seq++}`;
      this._h = new Map();
      this.callsInitiated = [];
      registry.set(this.id, this);
      setTimeout(() => this._emit('open', this.id), 0);
    }
    on(e, fn) {
      if (!this._h.has(e)) this._h.set(e, []);
      this._h.get(e).push(fn);
    }
    _emit(e, d) {
      for (const fn of this._h.get(e) || []) fn(d);
    }
    connect(targetId) {
      const cConn = new MockDataConn(targetId);
      const target = registry.get(targetId);
      const hConn = new MockDataConn(this.id);
      cConn._partner = hConn;
      hConn._partner = cConn;
      setTimeout(() => {
        target._emit('connection', hConn);
        cConn.open = true;
        hConn.open = true;
        hConn._emit('open');
        cConn._emit('open');
      }, 0);
      return cConn;
    }
    call(targetId) {
      this.callsInitiated.push(targetId);
      return new MockMediaConn(targetId);
    }
    destroy() {
      registry.delete(this.id);
    }
  };
}

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

export async function runAllVoiceTests() {
  const results = [];
  async function runTest(name, fn) {
    try {
      await fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  }

  await runTest('VoiceControls: Join, Mute, Push-to-Talk, and Leave mic cleanup', async () => {
    const MockPeer = createMockPeerWithCalls();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    await host.createRoom('Alex');

    const fakeStream = createFakeStream();
    const slot = document.getElementById('sandbox-voice');
    const vc = createVoiceController({
      adapter: host,
      getUserMedia: async () => fakeStream,
    });
    vc.mount(slot);

    await vc.joinVoice();
    await wait(25);
    assert(vc.getState().joined === true, 'Should be joined');
    assert(fakeStream.track.enabled === true, 'Mic track should start live');
    assert(host.getVoicePeers().length === 1, 'Host should appear in voice roster');

    // Mute toggle
    slot.querySelector('#btn-voice-mute').click();
    assert(vc.getState().muted === true && fakeStream.track.enabled === false, 'Mute disables track');

    // Enable Push-to-Talk and hold talk button
    const pttChk = slot.querySelector('#chk-voice-ptt');
    pttChk.checked = true;
    pttChk.dispatchEvent(new Event('change'));
    assert(vc.getState().pttEnabled === true && fakeStream.track.enabled === false, 'PTT starts muted');

    const holdBtn = slot.querySelector('#btn-hold-ptt');
    holdBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(fakeStream.track.enabled === true, 'Holding PTT unmutes track');
    holdBtn.dispatchEvent(new PointerEvent('pointerup'));
    assert(fakeStream.track.enabled === false, 'Releasing PTT mutes track');

    // Leave voice stops mic tracks
    vc.leaveVoice();
    await wait(25);
    assert(fakeStream.track.stopped === true, 'Leave voice must stop mic track');
    assert(host.getVoicePeers().length === 0, 'Voice roster clears on leave');
    vc.destroy();
    host.disconnect();
  });

  await runTest('VoiceControls: Roster updates initiate WebRTC call via tie-breaker', async () => {
    const MockPeer = createMockPeerWithCalls();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    const client = new PeerJSAdapter({ PeerClass: MockPeer });
    client.playerId = 'p-c1';
    client.sessionToken = 'tok-c1';

    const { roomCode } = await host.createRoom('Alex');
    await client.joinRoom(roomCode, 'Bob');
    await wait(30);

    const slot = document.getElementById('sandbox-voice-2');
    const clientVc = createVoiceController({
      adapter: client,
      getUserMedia: async () => createFakeStream(),
    });
    clientVc.mount(slot);
    await clientVc.joinVoice();
    await wait(30);

    // Host joins voice -> roster includes both; deterministic tie-breaker initiates from smaller peerId
    host.setVoiceJoined(true);
    await wait(30);

    const roster = client.getVoicePeers();
    assert(roster.length === 2, 'Roster should contain both host and client');
    const hostPeerId = host.getPeerInstance().id;
    const clientPeerId = client.getPeerInstance().id;
    if (clientPeerId < hostPeerId) {
      assert(
        client.getPeerInstance().callsInitiated.includes(hostPeerId),
        'Smaller peerId should initiate call'
      );
    }

    clientVc.destroy();
    client.disconnect();
    host.disconnect();
  });

  return results;
}
