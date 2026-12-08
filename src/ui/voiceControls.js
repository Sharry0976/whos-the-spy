/**
 * [Step 4 & Upgrade 1 — Reliable WebRTC Voice Controls]
 * Native RTCPeerConnection voice mesh signaled via adapter.sendVoiceSignal(),
 * with:
 * - Merged ICE servers (default STUN + server ICE + browser localStorage TURN)
 * - Per-peer serialized signaling queue & early ICE candidate buffering
 * - Polite / impolite offer collision rollback (myId < remoteId initiates)
 * - Automatic ICE restart (up to 2x) on disconnected (4s) / failed + Retry Audio
 * - Off-screen <audio> playback + NotAllowedError "Enable Audio" unlock button
 * - Reconnect sync (re-announces setVoiceJoined(true) on status.reconnected)
 */

import { loadSavedTurnConfig } from '../network/peerjsAdapter.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isTypingElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * Merges default STUN servers, optional server-provided ICE servers, and
 * browser localStorage TURN credentials without duplicating URLs.
 */
export function buildVoiceIceServers(adapter, serverIceServers = []) {
  const defaults = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const adapterIce =
    typeof adapter?.getIceServers === 'function' ? adapter.getIceServers() : [];
  const savedTurn = loadSavedTurnConfig();

  const merged = [];
  const seen = new Set();

  const addServer = (srv) => {
    if (!srv?.urls) return;
    const key = Array.isArray(srv.urls) ? srv.urls.join(',') : String(srv.urls);
    const fullKey = `${key}|${srv.username || ''}`;
    if (seen.has(fullKey)) return;
    seen.add(fullKey);
    merged.push({ ...srv });
  };

  for (const s of defaults) addServer(s);
  for (const s of adapterIce) addServer(s);
  for (const s of Array.isArray(serverIceServers) ? serverIceServers : []) addServer(s);
  if (savedTurn) {
    addServer({
      urls: savedTurn.urls,
      ...(savedTurn.username ? { username: savedTurn.username } : {}),
      ...(savedTurn.credential ? { credential: savedTurn.credential } : {}),
    });
  }

  return merged;
}

export function createVoiceController({
  adapter,
  onNotify,
  getUserMedia,
  PeerConnectionClass,
  serverIceServers = [],
  disconnectGraceMs = 4000,
}) {
  const requestMic =
    getUserMedia ||
    ((constraints) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        return Promise.reject(
          new Error('Microphone access requires HTTPS or localhost in this browser.')
        );
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    });

  const getRTCPC = () => PeerConnectionClass || globalThis.RTCPeerConnection;

  let containerEl = null;
  let joined = false;
  let muted = false;
  let pttEnabled = false;
  let pttHeld = false;
  let needsAudioUnlock = false;
  let turnHintShown = false;

  let localStream = null;
  let audioCtx = null;
  let meterTimer = null;

  /**
   * Per-remote-player WebRTC state.
   * @type {Map<string, {
   *   pc: RTCPeerConnection,
   *   audioEl: HTMLAudioElement,
   *   isPolite: boolean,
   *   makingOffer: boolean,
   *   ignoreOffer: boolean,
   *   remoteDescriptionSet: boolean,
   *   pendingCandidates: Array<object>,
   *   signalQueue: Promise<void>,
   *   iceRestartAttempts: number,
   *   disconnectTimer: any,
   *   failed: boolean
   * }>}
   */
  const peersByPlayerId = new Map();
  /** @type {Map<string, { analyser: AnalyserNode, data: Uint8Array }>} */
  const analysersByPlayerId = new Map();
  let localAnalyser = null;

  /** @type {Array<{ playerId: string, peerId?: string, name: string }>} */
  let roster = [];
  const speakingIds = new Set();

  function getMyPlayerId() {
    return adapter.playerId || null;
  }

  function applyTrackMuteState() {
    if (!localStream) return;
    const shouldTransmit = joined && (pttEnabled ? pttHeld : !muted);
    for (const track of localStream.getAudioTracks()) {
      track.enabled = shouldTransmit;
    }
  }

  function createAnalyserForStream(stream) {
    try {
      const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContextClass) return null;
      if (!audioCtx) {
        audioCtx = new AudioContextClass();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      return { analyser, data: new Uint8Array(analyser.frequencyBinCount) };
    } catch {
      return null;
    }
  }

  function measureRms(entry) {
    if (!entry) return 0;
    entry.analyser.getByteTimeDomainData(entry.data);
    let sum = 0;
    for (let i = 0; i < entry.data.length; i++) {
      const v = (entry.data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / entry.data.length);
  }

  function startSpeakingMeter() {
    stopSpeakingMeter();
    meterTimer = setInterval(() => {
      const myId = getMyPlayerId();
      const prevSpeaking = Array.from(speakingIds).sort().join(',');
      speakingIds.clear();

      let localLevel = 0;
      if (joined && localAnalyser && (pttEnabled ? pttHeld : !muted)) {
        localLevel = measureRms(localAnalyser);
        if (localLevel > 0.035 && myId) {
          speakingIds.add(myId);
        }
      }

      for (const [playerId, entry] of analysersByPlayerId.entries()) {
        if (measureRms(entry) > 0.035) {
          speakingIds.add(playerId);
        }
      }

      const meterFill = containerEl?.querySelector('#voice-mic-meter-fill');
      if (meterFill) {
        const pct = Math.min(100, Math.round(localLevel * 450));
        meterFill.style.width = `${pct}%`;
      }

      const nextSpeaking = Array.from(speakingIds).sort().join(',');
      if (prevSpeaking !== nextSpeaking) {
        renderPeerBadges();
      }
    }, 120);
  }

  function stopSpeakingMeter() {
    if (meterTimer) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
    speakingIds.clear();
  }

  function createOffscreenAudioElement() {
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.muted = false;
    audioEl.volume = 1;
    // Never use hidden=true / display:none so mobile WebKit does not suppress playback
    audioEl.style.position = 'fixed';
    audioEl.style.left = '-9999px';
    audioEl.style.width = '1px';
    audioEl.style.height = '1px';
    audioEl.style.opacity = '0';
    audioEl.style.pointerEvents = 'none';
    document.body.appendChild(audioEl);
    return audioEl;
  }

  function tryPlayAudioElement(audioEl) {
    const playPromise = audioEl.play?.();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        if (err?.name === 'NotAllowedError') {
          needsAudioUnlock = true;
          renderBar();
        }
      });
    }
  }

  async function unlockBlockedAudio() {
    try {
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch {
      // ignore
    }

    let stillBlocked = false;
    for (const entry of peersByPlayerId.values()) {
      try {
        const res = entry.audioEl.play?.();
        if (res && typeof res.then === 'function') {
          await res;
        }
      } catch (err) {
        if (err?.name === 'NotAllowedError') {
          stillBlocked = true;
        }
      }
    }

    needsAudioUnlock = stillBlocked;
    renderBar();
  }

  function cleanupPeer(remoteId) {
    const entry = peersByPlayerId.get(remoteId);
    if (!entry) return;
    if (entry.disconnectTimer) {
      clearTimeout(entry.disconnectTimer);
      entry.disconnectTimer = null;
    }
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
    entry.audioEl.srcObject = null;
    entry.audioEl.remove();
    peersByPlayerId.delete(remoteId);
    analysersByPlayerId.delete(remoteId);
    speakingIds.delete(remoteId);
  }

  async function flushPendingCandidates(entry) {
    if (!entry.remoteDescriptionSet || entry.pendingCandidates.length === 0) return;
    const queued = entry.pendingCandidates.splice(0, entry.pendingCandidates.length);
    for (const candidate of queued) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch {
        // ignore stale ICE candidate
      }
    }
  }

  async function triggerIceRestart(remoteId, entry) {
    if (!joined || peersByPlayerId.get(remoteId) !== entry) return;

    if (entry.iceRestartAttempts >= 2) {
      entry.failed = true;
      if (!turnHintShown) {
        turnHintShown = true;
        onNotify?.(
          'Voice audio failed between networks. A TURN relay may be needed in Network Settings.',
          true
        );
      }
      renderBar();
      return;
    }

    entry.iceRestartAttempts += 1;
    try {
      entry.pc.restartIce?.();
      entry.makingOffer = true;
      const offer = await entry.pc.createOffer({ iceRestart: true });
      await entry.pc.setLocalDescription(offer);
      adapter.sendVoiceSignal?.(remoteId, { sdp: entry.pc.localDescription });
    } catch {
      // ignore transient error; state listener will mark failed on next state if needed
    } finally {
      entry.makingOffer = false;
    }
  }

  function handleIceOrConnectionChange(remoteId, entry) {
    if (peersByPlayerId.get(remoteId) !== entry) return;
    const connState = entry.pc.connectionState;
    const iceState = entry.pc.iceConnectionState;

    if (
      connState === 'connected' ||
      iceState === 'connected' ||
      iceState === 'completed'
    ) {
      if (entry.disconnectTimer) {
        clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = null;
      }
      if (entry.failed) {
        entry.failed = false;
        renderBar();
      }
      return;
    }

    if (connState === 'failed' || iceState === 'failed') {
      if (entry.disconnectTimer) {
        clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = null;
      }
      triggerIceRestart(remoteId, entry);
      return;
    }

    if (connState === 'disconnected' || iceState === 'disconnected') {
      if (!entry.disconnectTimer) {
        entry.disconnectTimer = setTimeout(() => {
          entry.disconnectTimer = null;
          if (peersByPlayerId.get(remoteId) !== entry) return;
          const curConn = entry.pc.connectionState;
          const curIce = entry.pc.iceConnectionState;
          if (curConn === 'disconnected' || curIce === 'disconnected') {
            triggerIceRestart(remoteId, entry);
          }
        }, disconnectGraceMs);
      }
    }
  }

  function ensurePeerEntry(remoteId) {
    if (peersByPlayerId.has(remoteId)) {
      return peersByPlayerId.get(remoteId);
    }
    const RTCPC = getRTCPC();
    if (!RTCPC) return null;

    const myId = getMyPlayerId() || '';
    const pc = new RTCPC({ iceServers: buildVoiceIceServers(adapter, serverIceServers) });
    const audioEl = createOffscreenAudioElement();
    audioEl.dataset.voicePeer = remoteId;

    const entry = {
      pc,
      audioEl,
      isPolite: myId > remoteId,
      makingOffer: false,
      ignoreOffer: false,
      remoteDescriptionSet: false,
      pendingCandidates: [],
      signalQueue: Promise.resolve(),
      iceRestartAttempts: 0,
      disconnectTimer: null,
      failed: false,
    };
    peersByPlayerId.set(remoteId, entry);

    if (localStream) {
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        adapter.sendVoiceSignal?.(remoteId, { candidate: event.candidate });
      }
    };

    pc.ontrack = (event) => {
      const stream =
        event.streams?.[0] ||
        (typeof MediaStream !== 'undefined' && event.track
          ? new MediaStream([event.track])
          : null);
      if (!stream) return;
      audioEl.srcObject = stream;
      tryPlayAudioElement(audioEl);
      const analyserEntry = createAnalyserForStream(stream);
      if (analyserEntry) {
        analysersByPlayerId.set(remoteId, analyserEntry);
      }
    };

    pc.onconnectionstatechange = () => handleIceOrConnectionChange(remoteId, entry);
    pc.oniceconnectionstatechange = () => handleIceOrConnectionChange(remoteId, entry);

    return entry;
  }

  async function initiateOffer(remoteId) {
    const entry = ensurePeerEntry(remoteId);
    if (!entry) return;

    entry.signalQueue = entry.signalQueue.then(async () => {
      if (!joined || peersByPlayerId.get(remoteId) !== entry) return;
      try {
        entry.makingOffer = true;
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        adapter.sendVoiceSignal?.(remoteId, { sdp: entry.pc.localDescription });
      } catch {
        // ignore transient offer failure
      } finally {
        entry.makingOffer = false;
      }
    });
    await entry.signalQueue;
  }

  function syncMeshCalls() {
    if (!joined || !localStream) return;
    const myId = getMyPlayerId();
    if (!myId) return;

    const activeRemoteIds = new Set(
      roster.map((r) => r.playerId).filter((pid) => pid && pid !== myId)
    );

    for (const remoteId of Array.from(peersByPlayerId.keys())) {
      if (!activeRemoteIds.has(remoteId)) {
        cleanupPeer(remoteId);
      }
    }

    // Deterministic tie-breaker: myId < remoteId initiates the initial call
    for (const remoteId of activeRemoteIds) {
      if (!peersByPlayerId.has(remoteId) && myId < remoteId) {
        initiateOffer(remoteId);
      }
    }
  }

  function handleVoiceSignal({ fromId, signal }) {
    if (!joined || !localStream || !fromId || !signal) return Promise.resolve();
    const entry = ensurePeerEntry(fromId);
    if (!entry) return Promise.resolve();

    entry.signalQueue = entry.signalQueue.then(async () => {
      if (!joined || peersByPlayerId.get(fromId) !== entry) return;
      const pc = entry.pc;

      try {
        if (signal.sdp) {
          const isOffer = signal.sdp.type === 'offer';
          const offerCollision =
            isOffer && (entry.makingOffer || pc.signalingState !== 'stable');
          entry.ignoreOffer = !entry.isPolite && offerCollision;
          if (entry.ignoreOffer) {
            return;
          }

          if (offerCollision && entry.isPolite && pc.signalingState !== 'stable') {
            try {
              await pc.setLocalDescription({ type: 'rollback' });
            } catch {
              // ignore if browser handles implicit rollback in setRemoteDescription
            }
          }

          await pc.setRemoteDescription(signal.sdp);
          entry.remoteDescriptionSet = true;
          await flushPendingCandidates(entry);

          if (isOffer) {
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            adapter.sendVoiceSignal?.(fromId, { sdp: pc.localDescription });
          }
        } else if (signal.candidate) {
          if (entry.ignoreOffer) return;
          if (!entry.remoteDescriptionSet) {
            entry.pendingCandidates.push(signal.candidate);
          } else {
            await pc.addIceCandidate(signal.candidate);
          }
        }
      } catch {
        // keep queue healthy on transient signaling errors
      }
    });

    return entry.signalQueue;
  }

  function retryFailedAudio() {
    if (!joined || !localStream) return;
    for (const [remoteId, entry] of Array.from(peersByPlayerId.entries())) {
      if (entry.failed) {
        cleanupPeer(remoteId);
      }
    }
    syncMeshCalls();
    renderBar();
  }

  function renderPeerBadges() {
    const listEl = containerEl?.querySelector('#voice-peers-list');
    if (!listEl) return;

    if (roster.length === 0) {
      listEl.innerHTML = '<span class="muted small">No one in voice yet</span>';
      return;
    }

    listEl.innerHTML = roster
      .map((p) => {
        const entry = peersByPlayerId.get(p.playerId);
        const isFailed = Boolean(entry?.failed);
        const isSpeaking = !isFailed && speakingIds.has(p.playerId);
        return `
          <span class="voice-peer-pill ${isSpeaking ? 'is-speaking' : ''} ${
            isFailed ? 'is-failed' : ''
          }">
            <span class="voice-dot"></span>
            ${escapeHtml(p.name)}${isFailed ? ' (No Audio)' : ''}
          </span>
        `;
      })
      .join('');
  }

  function renderBar() {
    if (!containerEl) return;

    const effectiveMuted = pttEnabled ? !pttHeld : muted;
    const hasFailedPeer = Array.from(peersByPlayerId.values()).some((e) => e.failed);

    containerEl.innerHTML = `
      <div class="card voice-bar">
        <div class="voice-bar-left">
          <button type="button" class="btn btn-sm ${
            joined ? 'btn-danger-ghost' : 'btn-primary'
          }" id="btn-voice-toggle">
            ${joined ? 'Leave Voice' : 'Join Voice'}
          </button>

          ${
            joined
              ? `
                <button type="button" class="btn btn-sm ${
                  effectiveMuted ? 'btn-ghost' : 'btn-secondary'
                }" id="btn-voice-mute" ${pttEnabled ? 'disabled' : ''}>
                  ${effectiveMuted ? 'Mic Muted' : 'Mic Live'}
                </button>

                <label class="checkbox-row voice-ptt-toggle">
                  <input type="checkbox" id="chk-voice-ptt" ${pttEnabled ? 'checked' : ''} />
                  <span class="small">Push-to-Talk</span>
                </label>

                ${
                  pttEnabled
                    ? `<button type="button" class="btn btn-sm btn-secondary hold-ptt-btn ${
                        pttHeld ? 'is-talking' : ''
                      }" id="btn-hold-ptt">Hold Space / Hold to Talk</button>`
                    : ''
                }

                ${
                  needsAudioUnlock
                    ? `<button type="button" class="btn btn-sm btn-primary" id="btn-voice-unlock-audio">Enable Audio</button>`
                    : ''
                }

                ${
                  hasFailedPeer
                    ? `<button type="button" class="btn btn-sm btn-secondary" id="btn-voice-retry">Retry Audio</button>`
                    : ''
                }

                <div class="voice-meter" title="Microphone level">
                  <div id="voice-mic-meter-fill" class="voice-meter-fill"></div>
                </div>
              `
              : '<span class="muted small">Optional mic chat (or use room text chat)</span>'
          }
        </div>

        <div id="voice-peers-list" class="voice-peers-list"></div>
      </div>
    `;

    containerEl.querySelector('#btn-voice-toggle').addEventListener('click', () => {
      if (joined) leaveVoice();
      else joinVoice();
    });

    containerEl.querySelector('#btn-voice-mute')?.addEventListener('click', () => {
      muted = !muted;
      applyTrackMuteState();
      renderBar();
    });

    containerEl.querySelector('#chk-voice-ptt')?.addEventListener('change', (e) => {
      pttEnabled = e.target.checked;
      pttHeld = false;
      applyTrackMuteState();
      renderBar();
    });

    containerEl.querySelector('#btn-voice-unlock-audio')?.addEventListener('click', () => {
      unlockBlockedAudio();
    });

    containerEl.querySelector('#btn-voice-retry')?.addEventListener('click', () => {
      retryFailedAudio();
    });

    const pttBtn = containerEl.querySelector('#btn-hold-ptt');
    if (pttBtn) {
      const startTalk = (e) => {
        e.preventDefault();
        pttHeld = true;
        applyTrackMuteState();
        pttBtn.classList.add('is-talking');
      };
      const stopTalk = () => {
        pttHeld = false;
        applyTrackMuteState();
        pttBtn.classList.remove('is-talking');
      };
      pttBtn.addEventListener('pointerdown', startTalk);
      pttBtn.addEventListener('pointerup', stopTalk);
      pttBtn.addEventListener('pointerleave', stopTalk);
      pttBtn.addEventListener('pointercancel', stopTalk);
    }

    renderPeerBadges();
  }

  async function joinVoice() {
    if (joined) return;
    try {
      localStream = await requestMic({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      joined = true;
      muted = false;
      pttHeld = false;
      needsAudioUnlock = false;
      turnHintShown = false;
      applyTrackMuteState();

      localAnalyser = createAnalyserForStream(localStream);
      startSpeakingMeter();

      adapter.setVoiceJoined?.(true);
      roster = adapter.getVoicePeers?.() || roster;
      syncMeshCalls();
      renderBar();
    } catch (err) {
      onNotify?.(
        err?.message || 'Microphone access denied. You can still play using text chat!',
        true
      );
    }
  }

  function leaveVoice({ notifyAdapter = true } = {}) {
    if (!joined && !localStream) return;
    joined = false;
    pttHeld = false;
    needsAudioUnlock = false;
    stopSpeakingMeter();

    for (const remoteId of Array.from(peersByPlayerId.keys())) {
      cleanupPeer(remoteId);
    }
    analysersByPlayerId.clear();

    if (localStream) {
      for (const track of localStream.getTracks()) {
        track.stop();
      }
      localStream = null;
    }
    localAnalyser = null;

    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }

    if (notifyAdapter) {
      adapter.setVoiceJoined?.(false);
    }
    renderBar();
  }

  const onVoiceRoster = (nextRoster) => {
    roster = Array.isArray(nextRoster) ? nextRoster : [];
    syncMeshCalls();
    renderBar();
  };

  const onAdapterStatus = (info) => {
    if (info?.status === 'connected' && info?.reconnected && joined) {
      adapter.setVoiceJoined?.(true);
      syncMeshCalls();
    }
  };

  const onKeyDown = (e) => {
    if (!joined || !pttEnabled || e.code !== 'Space' || e.repeat) return;
    if (isTypingElement(document.activeElement)) return;
    e.preventDefault();
    pttHeld = true;
    applyTrackMuteState();
    containerEl?.querySelector('#btn-hold-ptt')?.classList.add('is-talking');
  };

  const onKeyUp = (e) => {
    if (!joined || !pttEnabled || e.code !== 'Space') return;
    if (isTypingElement(document.activeElement)) return;
    e.preventDefault();
    pttHeld = false;
    applyTrackMuteState();
    containerEl?.querySelector('#btn-hold-ptt')?.classList.remove('is-talking');
  };

  const unsubRoster = adapter.on?.('voice-roster', onVoiceRoster);
  const unsubSignal = adapter.on?.('voice-signal', handleVoiceSignal);
  const unsubStatus = adapter.on?.('status', onAdapterStatus);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  return {
    mount(container) {
      if (containerEl === container) return;
      containerEl = container;
      roster = adapter.getVoicePeers?.() || roster;
      renderBar();
    },
    joinVoice,
    leaveVoice,
    handleVoiceSignal,
    unlockBlockedAudio,
    retryFailedAudio,
    getState() {
      return {
        joined,
        muted,
        pttEnabled,
        pttHeld,
        needsAudioUnlock,
        activeCallCount: peersByPlayerId.size,
        peers: peersByPlayerId,
      };
    },
    destroy() {
      leaveVoice({ notifyAdapter: false });
      unsubRoster?.();
      unsubSignal?.();
      unsubStatus?.();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
    },
  };
}
