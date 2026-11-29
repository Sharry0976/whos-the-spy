/**
 * [Step 4 — Built-in WebRTC Voice & Polish]
 * Optional WebRTC microphone voice controls using PeerJS MediaConnections
 * and Web Audio API AnalyserNode speaking meters.
 *
 * Designed as a persistent controller mounted in #voice-bar-slot so audio
 * streams stay alive across GAME_STATE re-renders.
 */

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

export function createVoiceController({ adapter, onNotify, getUserMedia }) {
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

  let containerEl = null;
  let joined = false;
  let muted = false;
  let pttEnabled = false;
  let pttHeld = false;

  let localStream = null;
  let audioCtx = null;
  let meterTimer = null;

  /** @type {Map<string, { call: object, audioEl: HTMLAudioElement, analyser?: AnalyserNode }>} */
  const callsByPeerId = new Map();
  /** @type {Map<string, { analyser: AnalyserNode, data: Uint8Array }>} */
  const analysersByPeerId = new Map();
  let localAnalyser = null;

  /** @type {Array<{ playerId: string, peerId: string, name: string }>} */
  let roster = [];
  const speakingPeerIds = new Set();

  function getMyPeerId() {
    return adapter.getPeerInstance?.()?.id || null;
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
      const myPeerId = getMyPeerId();
      const prevSpeaking = Array.from(speakingPeerIds).sort().join(',');
      speakingPeerIds.clear();

      let localLevel = 0;
      if (joined && localAnalyser && (!muted || pttHeld)) {
        localLevel = measureRms(localAnalyser);
        if (localLevel > 0.035 && myPeerId) {
          speakingPeerIds.add(myPeerId);
        }
      }

      for (const [peerId, entry] of analysersByPeerId.entries()) {
        if (measureRms(entry) > 0.035) {
          speakingPeerIds.add(peerId);
        }
      }

      const meterFill = containerEl?.querySelector('#voice-mic-meter-fill');
      if (meterFill) {
        const pct = Math.min(100, Math.round(localLevel * 450));
        meterFill.style.width = `${pct}%`;
      }

      const nextSpeaking = Array.from(speakingPeerIds).sort().join(',');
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
    speakingPeerIds.clear();
  }

  function attachCallHandlers(call, remotePeerId) {
    if (!call || callsByPeerId.has(remotePeerId)) return;

    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.hidden = true;
    document.body.appendChild(audioEl);

    const record = { call, audioEl };
    callsByPeerId.set(remotePeerId, record);

    call.on('stream', (remoteStream) => {
      audioEl.srcObject = remoteStream;
      audioEl.play?.().catch(() => {});
      const entry = createAnalyserForStream(remoteStream);
      if (entry) {
        analysersByPeerId.set(remotePeerId, entry);
      }
    });

    const cleanup = () => {
      analysersByPeerId.delete(remotePeerId);
      speakingPeerIds.delete(remotePeerId);
      audioEl.srcObject = null;
      audioEl.remove();
      if (callsByPeerId.get(remotePeerId) === record) {
        callsByPeerId.delete(remotePeerId);
      }
      renderPeerBadges();
    };

    call.on('close', cleanup);
    call.on('error', cleanup);
  }

  function syncMeshCalls() {
    if (!joined || !localStream) return;
    const peer = adapter.getPeerInstance?.();
    const myPeerId = peer?.id;
    if (!peer || !myPeerId) return;

    const activeRemoteIds = new Set(
      roster.map((r) => r.peerId).filter((pid) => pid && pid !== myPeerId)
    );

    // Close calls to peers who left voice
    for (const [remotePeerId, entry] of callsByPeerId.entries()) {
      if (!activeRemoteIds.has(remotePeerId)) {
        try {
          entry.call.close();
        } catch {
          // ignore
        }
        entry.audioEl.remove();
        callsByPeerId.delete(remotePeerId);
        analysersByPeerId.delete(remotePeerId);
      }
    }

    // Deterministic tie-breaker: only the lexicographically smaller peerId initiates call
    for (const remotePeerId of activeRemoteIds) {
      if (!callsByPeerId.has(remotePeerId) && myPeerId < remotePeerId) {
        try {
          const call = peer.call(remotePeerId, localStream);
          if (call) attachCallHandlers(call, remotePeerId);
        } catch {
          // ignore transient call failure
        }
      }
    }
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
        const isSpeaking = speakingPeerIds.has(p.peerId);
        return `
          <span class="voice-peer-pill ${isSpeaking ? 'is-speaking' : ''}">
            <span class="voice-dot"></span>
            ${escapeHtml(p.name)}
          </span>
        `;
      })
      .join('');
  }

  function renderBar() {
    if (!containerEl) return;

    // [Step 9 — Phase 2 WebSocket Mode] WebRTC peer mesh is only active in PeerJS P2P mode
    if (typeof adapter.getPeerInstance !== 'function') {
      containerEl.innerHTML = `
        <div class="card voice-bar">
          <div class="voice-bar-left">
            <span class="badge badge-accent">Dedicated Server Mode</span>
            <span class="muted small">Using WebSocket room sync — use Live Room Chat or Discord for voice.</span>
          </div>
        </div>
      `;
      return;
    }

    const effectiveMuted = pttEnabled ? !pttHeld : muted;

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
      localStream = await requestMic({ audio: true });
      joined = true;
      muted = false;
      pttHeld = false;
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
    stopSpeakingMeter();

    for (const entry of callsByPeerId.values()) {
      try {
        entry.call.close();
      } catch {
        // ignore
      }
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    callsByPeerId.clear();
    analysersByPeerId.clear();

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
    renderPeerBadges();
  };

  const onIncomingCall = ({ call }) => {
    if (!joined || !localStream || !call) return;
    try {
      call.answer(localStream);
      attachCallHandlers(call, call.peer);
    } catch {
      // ignore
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

  let unsubRoster = adapter.on?.('voice-roster', onVoiceRoster);
  let unsubCall = adapter.on?.('incoming-call', onIncomingCall);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  return {
    mount(container) {
      if (containerEl === container) return;
      containerEl = container;
      roster = adapter.getVoicePeers?.() || roster;
      renderBar();
    },
    // [Step 9] Allow switching between PeerJSAdapter and WebSocketAdapter dynamically
    setAdapter(nextAdapter) {
      if (adapter === nextAdapter) return;
      leaveVoice({ notifyAdapter: false });
      unsubRoster?.();
      unsubCall?.();
      adapter = nextAdapter;
      unsubRoster = adapter.on?.('voice-roster', onVoiceRoster);
      unsubCall = adapter.on?.('incoming-call', onIncomingCall);
      if (containerEl) renderBar();
    },
    joinVoice,
    leaveVoice,
    getState() {
      return { joined, muted, pttEnabled, pttHeld, activeCallCount: callsByPeerId.size };
    },
    destroy() {
      leaveVoice({ notifyAdapter: false });
      unsubRoster?.();
      unsubCall?.();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      if (containerEl) {
        containerEl.innerHTML = '';
        containerEl = null;
      }
    },
  };
}
