/**
 * [Step 4 & Upgrade 1 — Reliable WebRTC Voice Tests]
 * Tests for voiceControls.js (native RTCPeerConnection + PeerJSAdapter relay):
 * - Mic constraints (echoCancellation, noiseSuppression, autoGainControl)
 * - Deterministic offer tie-breaker & early ICE candidate buffering
 * - Polite / impolite offer collision rollback
 * - ICE restart (2 attempts) + failed state "(No Audio)" + #btn-voice-retry + TURN hint
 * - Autoplay NotAllowedError capture -> #btn-voice-unlock-audio + off-screen <audio>
 * - Reconnect re-sync of setVoiceJoined(true)
 * - Browser localStorage TURN + server ICE merging via buildVoiceIceServers
 */

import { PeerJSAdapter, saveTurnConfig } from '../src/network/peerjsAdapter.js';
import { createVoiceController, buildVoiceIceServers } from '../src/ui/voiceControls.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function createFakeStream() {
  if (typeof MediaStream === 'function') {
    const ms = new MediaStream();
    const fakeTrack = { enabled: true, stopped: false, stop() { this.stopped = true; } };
    ms._fakeTrack = fakeTrack;
    ms.getAudioTracks = () => [fakeTrack];
    ms.getTracks = () => [fakeTrack];
    return ms;
  }
  const fakeTrack = { enabled: true, stopped: false, stop() { this.stopped = true; } };
  return {
    _fakeTrack: fakeTrack,
    getAudioTracks() { return [fakeTrack]; },
    getTracks() { return [fakeTrack]; },
  };
}

function createMockRTCPeerConnectionClass() {
  const instances = [];

  class MockRTCPeerConnection {
    constructor(config) {
      this.config = config;
      this.iceConnectionState = 'new';
      this.connectionState = 'new';
      this.signalingState = 'stable';
      this.localDescription = null;
      this.remoteDescription = null;
      this.onicecandidate = null;
      this.ontrack = null;
      this.oniceconnectionstatechange = null;
      this.onconnectionstatechange = null;
      this.onnegotiationneeded = null;
      this.tracksAdded = [];
      this.offerCalls = [];
      this.iceRestartCalls = 0;
      this.addedCandidates = [];
      this.rollbacks = 0;
      this.closed = false;
      instances.push(this);
    }

    addTrack(track) {
      this.tracksAdded.push(track);
    }

    async createOffer(opts = {}) {
      this.offerCalls.push(opts);
      return { type: 'offer', sdp: `mock-offer-${this.offerCalls.length}` };
    }

    async createAnswer() {
      return { type: 'answer', sdp: 'mock-answer' };
    }

    async setLocalDescription(desc) {
      if (desc?.type === 'rollback') {
        this.rollbacks += 1;
        this.signalingState = 'stable';
        return;
      }
      this.localDescription = desc;
      this.signalingState = desc?.type === 'offer' ? 'have-local-offer' : 'stable';
    }

    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      this.signalingState = desc?.type === 'offer' ? 'have-remote-offer' : 'stable';
    }

    async addIceCandidate(candidate) {
      if (!this.remoteDescription) {
        throw new Error('Cannot add ICE candidate before remoteDescription is set');
      }
      this.addedCandidates.push(candidate);
    }

    restartIce() {
      this.iceRestartCalls += 1;
    }

    close() {
      this.closed = true;
      this.connectionState = 'closed';
    }
  }

  MockRTCPeerConnection.instances = instances;
  return MockRTCPeerConnection;
}

function createMockPeerClass() {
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

  return class MockPeer {
    constructor(id) {
      this.id = id || `peer-${seq++}`;
      this._h = new Map();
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
    destroy() {
      registry.delete(this.id);
    }
  };
}

const wait = (ms = 35) => new Promise((r) => setTimeout(r, ms));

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

  await runTest('VoiceControls: Join (with audio constraints), Mute, Push-to-Talk, and Leave cleanup', async () => {
    const MockPeer = createMockPeerClass();
    const MockRTCPC = createMockRTCPeerConnectionClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    await host.createRoom('Alex');

    let capturedConstraints = null;
    const fakeStream = createFakeStream();
    const slot = document.getElementById('sandbox-voice');
    const vc = createVoiceController({
      adapter: host,
      PeerConnectionClass: MockRTCPC,
      getUserMedia: async (constraints) => {
        capturedConstraints = constraints;
        return fakeStream;
      },
    });
    vc.mount(slot);

    await vc.joinVoice();
    await wait(25);
    assert(vc.getState().joined === true, 'Should be joined');
    assert(capturedConstraints?.audio?.echoCancellation === true, 'Requests echoCancellation');
    assert(capturedConstraints?.audio?.noiseSuppression === true, 'Requests noiseSuppression');
    assert(capturedConstraints?.audio?.autoGainControl === true, 'Requests autoGainControl');
    assert(fakeStream._fakeTrack.enabled === true, 'Mic track should start live');

    slot.querySelector('#btn-voice-mute').click();
    assert(vc.getState().muted === true && fakeStream._fakeTrack.enabled === false, 'Mute disables track');

    const pttChk = slot.querySelector('#chk-voice-ptt');
    pttChk.checked = true;
    pttChk.dispatchEvent(new Event('change'));
    assert(vc.getState().pttEnabled === true && fakeStream._fakeTrack.enabled === false, 'PTT starts muted');

    const holdBtn = slot.querySelector('#btn-hold-ptt');
    holdBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(fakeStream._fakeTrack.enabled === true, 'Holding PTT unmutes track');
    holdBtn.dispatchEvent(new PointerEvent('pointerup'));
    assert(fakeStream._fakeTrack.enabled === false, 'Releasing PTT mutes track');

    vc.leaveVoice();
    await wait(25);
    assert(fakeStream._fakeTrack.stopped === true, 'Leave voice stops mic track');
    assert(host.getVoicePeers().length === 0, 'Voice roster clears on leave');
    vc.destroy();
    host.disconnect();
  });

  await runTest('VoiceControls: Merged ICE config preserves browser TURN + server ICE', async () => {
    saveTurnConfig({ urls: 'turn:relay.example.test:3478', username: 'u1', credential: 'p1' });
    const fakeAdapter = {
      getIceServers: () => [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'turns:server.example.test:5349', username: 'srv' },
      ],
    };
    const merged = buildVoiceIceServers(fakeAdapter, [{ urls: 'stun:custom.stun.test:3478' }]);
    assert(merged.some((s) => s.urls === 'turn:relay.example.test:3478' && s.username === 'u1'), 'Includes localStorage TURN');
    assert(merged.some((s) => s.urls === 'turns:server.example.test:5349'), 'Includes adapter/server ICE');
    assert(merged.some((s) => s.urls === 'stun:custom.stun.test:3478'), 'Includes extra server ICE');
    saveTurnConfig(null);
  });

  await runTest('VoiceControls: Deterministic tie-breaker & early ICE candidate buffering', async () => {
    const MockPeer = createMockPeerClass();
    const MockRTCPC = createMockRTCPeerConnectionClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    host.playerId = 'p-a-host';
    const client = new PeerJSAdapter({ PeerClass: MockPeer });
    client.playerId = 'p-z-client';
    client.sessionToken = 'tok-zc';

    const { roomCode } = await host.createRoom('Alex');
    await client.joinRoom(roomCode, 'Bob');
    await wait(30);

    const slotHost = document.getElementById('sandbox-voice');
    const slotClient = document.getElementById('sandbox-voice-2');
    const hostVc = createVoiceController({
      adapter: host,
      PeerConnectionClass: MockRTCPC,
      getUserMedia: async () => createFakeStream(),
    });
    const clientVc = createVoiceController({
      adapter: client,
      PeerConnectionClass: MockRTCPC,
      getUserMedia: async () => createFakeStream(),
    });
    hostVc.mount(slotHost);
    clientVc.mount(slotClient);

    await hostVc.joinVoice();
    await clientVc.joinVoice();
    await wait(60);

    // Since 'p-a-host' < 'p-z-client', host should initiate offer and client receives it
    const hostPc = MockRTCPC.instances[0];
    const clientPc = MockRTCPC.instances[1];
    assert(hostPc && clientPc, 'Both PeerConnections created');
    assert(hostPc.offerCalls.length >= 1, 'Smaller playerId (host) initiates offer');
    assert(clientPc.remoteDescription?.type === 'offer', 'Larger playerId receives offer');
    assert(hostPc.remoteDescription?.type === 'answer', 'Host receives answer');

    // Test early ICE buffering when a smaller remoteId sends an ICE candidate BEFORE its offer
    client.emit('voice-roster', [
      { playerId: 'p-z-client', name: 'Bob' },
      { playerId: 'p-0-early', name: 'Cara' },
    ]);
    // Send ICE candidate BEFORE offer arrives at client for p-0-early
    client.emit('voice-signal', {
      fromId: 'p-0-early',
      signal: { candidate: { candidate: 'candidate:early-1', sdpMid: '0', sdpMLineIndex: 0 } },
    });
    await wait(20);
    const thirdPc = MockRTCPC.instances[MockRTCPC.instances.length - 1];
    assert(thirdPc.addedCandidates.length === 0, 'Early ICE candidate is buffered until remoteDescription is set');

    // Now deliver offer -> flushes buffered candidate safely without throwing
    client.emit('voice-signal', {
      fromId: 'p-0-early',
      signal: { sdp: { type: 'offer', sdp: 'v=early-offer' } },
    });
    await wait(40);
    assert(thirdPc.remoteDescription?.type === 'offer', 'Offer applied');
    assert(thirdPc.addedCandidates.length === 1, 'Buffered ICE candidate flushed after setRemoteDescription');

    hostVc.destroy();
    clientVc.destroy();
    client.disconnect();
    host.disconnect();
  });

  await runTest('VoiceControls: Polite / impolite offer collision rollback & reconnect sync', async () => {
    const MockPeer = createMockPeerClass();
    const MockRTCPC = createMockRTCPeerConnectionClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    host.playerId = 'p-z-polite';
    await host.createRoom('Alex');

    let voiceJoinedResends = 0;
    const origSetVoice = host.setVoiceJoined.bind(host);
    host.setVoiceJoined = (j) => {
      if (j) voiceJoinedResends += 1;
      return origSetVoice(j);
    };

    const vc = createVoiceController({
      adapter: host,
      PeerConnectionClass: MockRTCPC,
      getUserMedia: async () => createFakeStream(),
    });
    vc.mount(document.getElementById('sandbox-voice'));
    await vc.joinVoice();
    await wait(20);

    // Pair with smaller remoteId ('p-a-impolite' < 'p-z-polite', so local is polite)
    host.emit('voice-roster', [
      { playerId: 'p-z-polite', name: 'Alex' },
      { playerId: 'p-a-impolite', name: 'Dan' },
    ]);
    // Seed initial PeerConnection creation via an initial ICE/offer exchange, then simulate glare collision
    host.emit('voice-signal', {
      fromId: 'p-a-impolite',
      signal: { sdp: { type: 'offer', sdp: 'v=initial-offer' } },
    });
    await wait(25);
    const pc = MockRTCPC.instances[0];
    assert(pc, 'PeerConnection initialized for polite peer');
    pc.signalingState = 'have-local-offer'; // simulate glare collision!
    host.emit('voice-signal', {
      fromId: 'p-a-impolite',
      signal: { sdp: { type: 'offer', sdp: 'v=colliding-offer' } },
    });
    await wait(30);
    assert(pc.rollbacks === 1, 'Polite peer performs rollback on colliding offer');
    assert(pc.remoteDescription?.sdp === 'v=colliding-offer', 'Polite peer accepts impolite offer');

    // Reconnect re-announces setVoiceJoined(true)
    const before = voiceJoinedResends;
    host.emit('status', { status: 'connected', roomCode: host.roomCode, isHost: true, reconnected: true });
    assert(voiceJoinedResends === before + 1, 'Reconnect triggers setVoiceJoined(true) re-sync');

    vc.destroy();
    host.disconnect();
  });

  await runTest('VoiceControls: ICE restart/failure recovery + NotAllowedError Enable Audio unlock', async () => {
    const MockPeer = createMockPeerClass();
    const MockRTCPC = createMockRTCPeerConnectionClass();
    const host = new PeerJSAdapter({ PeerClass: MockPeer });
    host.playerId = 'p-a-host';
    await host.createRoom('Alex');

    const notices = [];
    const slot = document.getElementById('sandbox-voice-2');
    const vc = createVoiceController({
      adapter: host,
      PeerConnectionClass: MockRTCPC,
      disconnectGraceMs: 25,
      getUserMedia: async () => createFakeStream(),
      onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    });
    vc.mount(slot);
    await vc.joinVoice();
    await wait(20);

    host.emit('voice-roster', [
      { playerId: 'p-a-host', name: 'Alex' },
      { playerId: 'p-b-peer', name: 'Eve' },
    ]);
    await wait(20);
    const pc = MockRTCPC.instances[0];

    // 1) Stub audio play once to simulate NotAllowedError autoplay block
    const origPlay = HTMLMediaElement.prototype.play;
    let playAttempts = 0;
    HTMLMediaElement.prototype.play = function () {
      playAttempts += 1;
      if (playAttempts === 1) {
        return Promise.reject(Object.assign(new Error('NotAllowed'), { name: 'NotAllowedError' }));
      }
      return Promise.resolve();
    };

    try {
      const remoteStream = createFakeStream();
      pc.ontrack({ streams: [remoteStream] });
      await wait(30);

      const audioEl = document.body.querySelector('audio[data-voice-peer="p-b-peer"]');
      assert(audioEl && audioEl.hidden === false && audioEl.playsInline === true, 'Off-screen <audio> must not be hidden=true');
      const unlockBtn = slot.querySelector('#btn-voice-unlock-audio');
      assert(unlockBtn, 'Enable Audio button appears after NotAllowedError');
      unlockBtn.click();
      await wait(30);
      assert(!slot.querySelector('#btn-voice-unlock-audio'), 'Enable Audio clears once unlocked');
    } finally {
      HTMLMediaElement.prototype.play = origPlay;
    }

    // 2) ICE disconnected -> restart #1, failed -> restart #2, failed -> "(No Audio)" + #btn-voice-retry + TURN notice
    pc.iceConnectionState = 'disconnected';
    pc.oniceconnectionstatechange?.();
    await wait(45);
    assert(pc.iceRestartCalls === 1, 'First ICE restart after disconnect grace');

    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange?.();
    await wait(25);
    assert(pc.iceRestartCalls === 2, 'Second ICE restart on failed');

    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange?.();
    await wait(25);
    assert(slot.textContent.includes('(No Audio)'), 'Failed pill displays (No Audio)');
    assert(slot.querySelector('#btn-voice-retry'), 'Retry Audio button renders on failure');
    assert(notices.some((n) => n.msg.includes('TURN relay')), 'Notifies user about TURN relay');

    slot.querySelector('#btn-voice-retry').click();
    await wait(30);
    assert(!slot.textContent.includes('(No Audio)'), 'Retry Audio clears failed state and restarts connection');

    vc.destroy();
    host.disconnect();
  });

  return results;
}
