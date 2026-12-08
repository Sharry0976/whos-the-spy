/**
 * [Step 3 — Core Gameplay UI & Webchat]
 * Declarative phase router for active gameplay:
 * - DEAL_WORDS (Press-and-Hold Secret Card + Ready check)
 * - CLUES (Turn banner, Text input with exact-word anti-leak guard, Spoken turn / Host skip)
 * - DISCUSSION_VOTE & TIE_REVOTE (Secret ballots + vote completion progress)
 * - ELIMINATION_RESULT (Public role reveal + vote counts + Host Continue)
 * - MR_WHITE_GUESS (Final guess prompt / waiting banner)
 * - GAME_OVER (True roles, Civilian vs. Spy words, clue recap, Play Again)
 */

import { PHASES, ROLES, WINNERS, CLUE_MODES, clueContainsSecretWord } from '../engine/stateMachine.js';

// [Step 5 — Spoken Clue Text Capture] Active SpeechRecognition controller (CLUES turn only)
let activeRecognition = null;

function stopActiveSpeechCapture() {
  if (activeRecognition) {
    try {
      activeRecognition.stop();
    } catch {
      // ignore
    }
    activeRecognition = null;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatRoleLabel(role) {
  if (role === ROLES.CIVILIAN) return 'Civilian';
  if (role === ROLES.SPY) return 'Spy';
  if (role === ROLES.MR_WHITE) return 'Mr. White';
  return String(role || 'Unknown');
}

function formatPhaseBadge(phase) {
  const labels = {
    [PHASES.DEAL_WORDS]: 'Secret Word Reveal',
    [PHASES.CLUES]: 'Clue Turns',
    [PHASES.DISCUSSION_VOTE]: 'Discussion & Vote',
    [PHASES.TIE_REVOTE]: 'Tie Revote',
    [PHASES.ELIMINATION_RESULT]: 'Elimination Result',
    [PHASES.MR_WHITE_GUESS]: 'Mr. White Final Guess',
    [PHASES.GAME_OVER]: 'Game Over',
  };
  return labels[phase] || phase;
}

function bindHoldToReveal(
  buttonEl,
  labelEl,
  { isSpectator, isMrWhite, isSpy = false, word, defaultPrompt }
) {
  if (!buttonEl || !labelEl) return;

  const secretText = isSpectator
    ? 'Spectating this round'
    : isMrWhite
    ? 'You are Mr. White — Bluff!'
    : isSpy
    ? `You are a Spy — ${word || '—'}`
    : word || '—';

  const reveal = (e) => {
    e.preventDefault();
    buttonEl.classList.add('is-revealed');
    if (isSpy && !isSpectator && !isMrWhite) {
      buttonEl.classList.add('is-spy-revealed');
    }
    labelEl.textContent = secretText;
  };
  const hide = () => {
    buttonEl.classList.remove('is-revealed', 'is-spy-revealed');
    labelEl.textContent = defaultPrompt;
  };

  buttonEl.addEventListener('pointerdown', reveal);
  buttonEl.addEventListener('pointerup', hide);
  buttonEl.addEventListener('pointerleave', hide);
  buttonEl.addEventListener('pointercancel', hide);
}

function renderClueHistoryHtml(clues, playersById) {
  if (!clues || clues.length === 0) {
    return '<p class="muted small">No clues submitted yet.</p>';
  }

  const byRound = new Map();
  for (const clue of clues) {
    if (!byRound.has(clue.round)) byRound.set(clue.round, []);
    byRound.get(clue.round).push(clue);
  }

  return Array.from(byRound.entries())
    .map(([roundNum, items]) => {
      return `
        <div class="clue-round-group">
          <div class="clue-round-title">Round ${roundNum}</div>
          <ul class="clue-list">
            ${items
              .map((c) => {
                const name = playersById.get(c.playerId)?.name || 'Player';
                /* [Previous Step 3 code — updated in Step 5 to badge spoken clues cleanly]
                return `
                  <li class="clue-item ${c.isSpoken ? 'is-spoken' : ''}">
                    <strong>${escapeHtml(name)}:</strong>
                    <span>${escapeHtml(c.text)}</span>
                  </li>
                `;
                */
                // [Step 5 — Spoken Clue Text Capture] Highlight spoken clues saved as text for discussion
                const hasSpokenTranscript =
                  c.isSpoken &&
                  c.text !== '(Spoken clue)' &&
                  c.text !== '(Turn skipped by host)';
                return `
                  <li class="clue-item ${c.isSpoken && !hasSpokenTranscript ? 'is-spoken' : ''}">
                    <strong>${escapeHtml(name)}:</strong>
                    ${c.isSpoken ? '<span class="badge badge-spoken">Spoken</span>' : ''}
                    <span>${escapeHtml(c.text)}</span>
                  </li>
                `;
              })
              .join('')}
          </ul>
        </div>
      `;
    })
    .join('');
}

/**
 * Renders the main gameplay card column (left column alongside persistent Chat Panel).
 */
export function renderGameScreen(
  container,
  { publicState, privateState, onDispatch, onLeave, onShowRules }
) {
  // [Step 5 — Spoken Clue Text Capture] Ensure speech-to-text NEVER stays active outside your CLUES turn
  const activeCluePlayerId =
    publicState.phase === PHASES.CLUES
      ? publicState.turnOrder[publicState.currentTurnIndex]
      : null;
  if (activeCluePlayerId !== privateState.playerId) {
    stopActiveSpeechCapture();
  }

  const playersById = new Map(publicState.players.map((p) => [p.id, p]));
  const me = playersById.get(privateState.playerId);
  const isHost = Boolean(me?.isHost);
  const isSpectator = Boolean(me?.isSpectator);
  const isAlive = Boolean(me?.isAlive && !isSpectator);
  const alivePlayers = publicState.players.filter((p) => p.isAlive && !p.isSpectator);

  const showQuickPeek =
    publicState.phase !== PHASES.DEAL_WORDS && publicState.phase !== PHASES.GAME_OVER;

  // Header bar + players strip
  const headerHtml = `
    <div class="card game-topbar">
      <div class="game-meta">
        <span class="badge badge-accent">Room ${escapeHtml(publicState.roomCode)}</span>
        <span class="badge">Round ${publicState.round}</span>
        <span class="badge">${escapeHtml(formatPhaseBadge(publicState.phase))}</span>
        <span class="badge">${alivePlayers.length} Alive</span>
        ${publicState.settings?.spyKnowsRole ? '<span class="badge badge-warn">Spy Knows Role</span>' : ''}
        ${isSpectator ? '<span class="badge badge-warn">Spectating</span>' : ''}
      </div>
      <div class="game-top-actions">
        ${
          showQuickPeek
            ? `<button type="button" class="btn btn-secondary btn-xs hold-peek-btn" id="btn-quick-peek">
                 <span id="quick-peek-label">Hold to Peek Word</span>
               </button>`
            : ''
        }
        <button type="button" class="btn btn-ghost btn-xs" id="btn-game-rules">Rules</button>
        <button type="button" class="btn btn-danger-ghost btn-xs" id="btn-game-leave">Leave</button>
      </div>
    </div>
  `;

  const activeTurnId =
    publicState.phase === PHASES.CLUES
      ? publicState.turnOrder[publicState.currentTurnIndex]
      : null;

  const playersStripHtml = `
    <div class="card">
      <div class="card-head">
        <h3>Players</h3>
        <span class="muted small">Mode: ${escapeHtml(publicState.settings.clueMode)}</span>
      </div>
      <div class="players-strip">
        ${publicState.players
          .map((p) => {
            const isMe = p.id === privateState.playerId;
            const isTurn = p.id === activeTurnId;
            const hasVoted = publicState.voteProgress.votedPlayerIds.includes(p.id);
            const classes = [
              'player-chip',
              !p.isAlive && !p.isSpectator ? 'is-eliminated' : '',
              p.isSpectator ? 'is-spectator' : '',
              isTurn ? 'is-active-turn' : '',
              !p.connected ? 'is-offline' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return `
              <div class="${classes}">
                <span class="status-dot ${p.connected ? 'dot-online' : 'dot-offline'}"></span>
                <span>${escapeHtml(p.name)}${isMe ? ' (You)' : ''}</span>
                ${isTurn ? '<span class="badge badge-accent">Turn</span>' : ''}
                ${
                  publicState.phase === PHASES.DEAL_WORDS && !p.isSpectator
                    ? `<span class="badge ${p.ready ? 'badge-ok' : ''}">${
                        p.ready ? 'Ready' : 'Peeking'
                      }</span>`
                    : ''
                }
                ${
                  (publicState.phase === PHASES.DISCUSSION_VOTE ||
                    publicState.phase === PHASES.TIE_REVOTE) &&
                  hasVoted
                    ? '<span class="badge badge-ok">Voted</span>'
                    : ''
                }
                ${!p.isAlive && !p.isSpectator ? '<span class="badge">Out</span>' : ''}
                ${p.isSpectator ? '<span class="badge badge-warn">Spectator</span>' : ''}
                ${
                  isHost && !p.isHost
                    ? `<button type="button" class="chip-remove" title="Remove player" data-remove-player="${escapeHtml(
                        p.id
                      )}">&times;</button>`
                    : ''
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;

  // Phase-specific main card
  let phaseHtml = '';

  if (publicState.phase === PHASES.DEAL_WORDS) {
    const activeCount = publicState.players.filter((p) => !p.isSpectator).length;
    const readyCount = publicState.players.filter((p) => !p.isSpectator && p.ready).length;

    phaseHtml = `
      <div class="card phase-card">
        <h2>Inspect Your Secret Word</h2>
        <p class="muted">
          Press and hold the card below to peek privately—make sure nobody is looking at your screen!
        </p>

        <button type="button" class="secret-reveal-card" id="btn-deal-peek">
          <span class="secret-reveal-eyebrow">SECRET CARD</span>
          <strong class="secret-reveal-value" id="deal-peek-label">Press &amp; Hold to Reveal</strong>
        </button>

        <div class="deal-footer">
          <span class="muted">${readyCount} / ${activeCount} players ready</span>
          ${
            !isSpectator
              ? `<button type="button" class="btn btn-primary" id="btn-player-ready" ${
                  me?.ready ? 'disabled' : ''
                }>${me?.ready ? 'Waiting for Others...' : "I'm Ready"}</button>`
              : ''
          }
        </div>
      </div>
    `;
  } else if (publicState.phase === PHASES.CLUES) {
    const currentPlayer = playersById.get(activeTurnId);
    const isMyTurn = activeTurnId === privateState.playerId;
    const clueMode = publicState.settings.clueMode;
    const allowText = clueMode === CLUE_MODES.TEXT || clueMode === CLUE_MODES.BOTH;
    const allowVoice = clueMode === CLUE_MODES.VOICE || clueMode === CLUE_MODES.BOTH;

    phaseHtml = `
      <div class="card phase-card">
        <div class="turn-banner ${isMyTurn ? 'is-my-turn' : ''}">
          <div>
            <span class="small muted">ROUND ${publicState.round} • CLUE TURN</span>
            <h2>${
              isMyTurn
                ? "It's YOUR turn to give a clue!"
                : `Waiting for ${escapeHtml(currentPlayer?.name || 'Player')}'s clue...`
            }</h2>
          </div>
          ${
            isHost && !isMyTurn
              ? `<button type="button" class="btn btn-danger-ghost btn-sm" id="btn-force-skip">Force Skip</button>`
              : ''
          }
        </div>

        <div class="turn-order-row">
          ${publicState.turnOrder
            .map((pid, idx) => {
              const name = playersById.get(pid)?.name || 'Player';
              const statusClass =
                idx < publicState.currentTurnIndex
                  ? 'is-done'
                  : idx === publicState.currentTurnIndex
                  ? 'is-current'
                  : '';
              return `<span class="turn-pill ${statusClass}">${idx + 1}. ${escapeHtml(name)}</span>`;
            })
            .join('')}
        </div>

        ${
          isMyTurn
            ? `<div class="my-turn-controls">
                ${
                  allowText
                    ? `<form id="form-submit-clue" class="clue-form">
                        <input
                          id="input-clue-text"
                          type="text"
                          maxlength="140"
                          placeholder="${
                            privateState.isMrWhite
                              ? 'Bluff a plausible clue...'
                              : 'Give a subtle clue without saying your word...'
                          }"
                          autocomplete="off"
                          required
                        />
                        <button type="submit" class="btn btn-primary" id="btn-submit-clue">Submit Clue</button>
                      </form>
                      <div id="clue-leak-warning" class="text-warn small" hidden>
                        Warning: Clue cannot contain your secret word!
                      </div>`
                    : ''
                }
                ${
                  allowVoice
                    ? /* [Previous Step 3 code — replaced in Step 5 with spoken clue text capture box]
                      `<button type="button" class="btn btn-secondary" id="btn-finish-spoken">
                        Finish Spoken Turn
                      </button>`
                      */
                      // [Step 5 — Spoken Clue Text Capture] Transcribe/log spoken clue during CLUES only
                      `<div class="spoken-clue-box">
                        <div class="spoken-clue-head">
                          <span class="small muted">Spoken Clue Capture (saved as text for Discussion)</span>
                          <button type="button" class="btn btn-ghost btn-xs" id="btn-speech-capture">
                            Record Speech-to-Text
                          </button>
                        </div>
                        <div class="clue-form">
                          <input
                            id="input-spoken-transcript"
                            type="text"
                            maxlength="140"
                            placeholder="Speak via mic or type what you said..."
                            autocomplete="off"
                          />
                          <button type="button" class="btn btn-secondary" id="btn-finish-spoken">
                            Finish Spoken Turn
                          </button>
                        </div>
                        <div id="spoken-leak-warning" class="text-warn small" hidden>
                          Warning: Spoken clue cannot contain your secret word!
                        </div>
                      </div>`
                    : ''
                }
              </div>`
            : ''
        }

        <div class="clue-history-box">
          <h3>Clue Log</h3>
          ${renderClueHistoryHtml(publicState.clues, playersById)}
        </div>
      </div>
    `;
  } else if (
    publicState.phase === PHASES.DISCUSSION_VOTE ||
    publicState.phase === PHASES.TIE_REVOTE
  ) {
    const isRevote = publicState.phase === PHASES.TIE_REVOTE;
    const eligibleTargets = isRevote
      ? publicState.tieCandidates
      : alivePlayers.map((p) => p.id);
    const alreadyVoted = Boolean(privateState.myVoteTargetId);
    const votedTargetName = privateState.myVoteTargetId
      ? playersById.get(privateState.myVoteTargetId)?.name
      : null;

    phaseHtml = `
      <div class="card phase-card">
        <div class="card-head">
          <h2>${isRevote ? 'Tie Revote!' : 'Discussion & Secret Vote'}</h2>
          <span class="badge badge-accent">${publicState.voteProgress.votedPlayerIds.length} / ${
      publicState.voteProgress.requiredCount
    } voted</span>
        </div>
        <p class="muted">
          ${
            isRevote
              ? 'Votes were tied! Vote again among the tied candidates only. Another tie skips elimination.'
              : 'Discuss the clues in chat or voice, then cast your secret ballot.'
          }
        </p>

        ${
          alreadyVoted
            ? `<div class="voted-banner">You voted for <strong>${escapeHtml(
                votedTargetName
              )}</strong>. Waiting for remaining players...</div>`
            : !isAlive
            ? '<div class="voted-banner">You are not voting this round.</div>'
            : ''
        }

        <div class="vote-grid">
          ${eligibleTargets
            .map((targetId) => {
              const target = playersById.get(targetId);
              if (!target) return '';
              const isSelf = targetId === privateState.playerId;
              const disabled =
                !isAlive ||
                alreadyVoted ||
                (isSelf && !publicState.settings.allowSelfVote);
              const isSelected = privateState.myVoteTargetId === targetId;

              return `
                <button
                  type="button"
                  class="vote-btn ${isSelected ? 'is-selected' : ''}"
                  data-vote-target="${escapeHtml(targetId)}"
                  ${disabled ? 'disabled' : ''}
                >
                  <span>${escapeHtml(target.name)}${isSelf ? ' (You)' : ''}</span>
                  <span class="small muted">${
                    isSelected ? 'Your Vote' : disabled ? '—' : 'Vote Out'
                  }</span>
                </button>
              `;
            })
            .join('')}
        </div>

        <div class="clue-history-box">
          <h3>Clue Log</h3>
          ${renderClueHistoryHtml(publicState.clues, playersById)}
        </div>
      </div>
    `;
  } else if (publicState.phase === PHASES.ELIMINATION_RESULT) {
    const elim = publicState.lastEliminated;
    const voteRows = Object.entries(elim?.voteCounts || {})
      .sort((a, b) => b[1] - a[1])
      .map(([pid, count]) => {
        const name = playersById.get(pid)?.name || 'Player';
        return `<li><span>${escapeHtml(name)}</span><strong>${count} vote(s)</strong></li>`;
      })
      .join('');

    phaseHtml = `
      <div class="card phase-card">
        <h2>Elimination Result</h2>
        <div class="elimination-banner">
          <div class="elim-name">${escapeHtml(elim?.name || 'Player')} was voted out!</div>
          <div class="elim-role">Role Revealed: <strong>${escapeHtml(
            formatRoleLabel(elim?.role)
          )}</strong></div>
          <p class="muted small">Secret words remain hidden until Game Over.</p>
        </div>

        ${voteRows ? `<ul class="vote-tally-list">${voteRows}</ul>` : ''}

        ${
          isHost
            ? `<button type="button" class="btn btn-primary btn-full" id="btn-continue-round">Continue</button>`
            : '<p class="muted small">Waiting for Host to continue...</p>'
        }
      </div>
    `;
  } else if (publicState.phase === PHASES.MR_WHITE_GUESS) {
    const guessingPlayer = playersById.get(publicState.mrWhiteGuessPlayerId);
    const isMyGuess = publicState.mrWhiteGuessPlayerId === privateState.playerId;

    phaseHtml = `
      <div class="card phase-card">
        <h2>Mr. White's Final Guess!</h2>
        ${
          isMyGuess
            ? `<p class="muted">
                 Guess the Civilians' exact word to steal a solo victory!
               </p>
               <form id="form-mr-white-guess" class="clue-form">
                 <input
                   id="input-mr-white-guess"
                   type="text"
                   maxlength="40"
                   placeholder="Enter Civilian word..."
                   autocomplete="off"
                   required
                 />
                 <button type="submit" class="btn btn-primary">Submit Guess</button>
               </form>`
            : `<p class="muted">
                 Waiting for <strong>${escapeHtml(
                   guessingPlayer?.name || 'Mr. White'
                 )}</strong> to guess the Civilians' secret word...
               </p>`
        }
      </div>
    `;
  } else if (publicState.phase === PHASES.GAME_OVER) {
    const rev = privateState.revealedRoles;
    const winnerTitle =
      publicState.winner === WINNERS.CIVILIANS
        ? 'Civilians Win!'
        : publicState.winner === WINNERS.SPIES
        ? 'Spies Win!'
        : publicState.winner === WINNERS.MR_WHITE
        ? 'Mr. White Wins!'
        : 'Game Ended';

    phaseHtml = `
      <div class="card phase-card">
        <div class="winner-banner">
          <span class="badge badge-accent">GAME OVER</span>
          <h2>${escapeHtml(winnerTitle)}</h2>
          <p class="muted">${escapeHtml(publicState.winReason || '')}</p>
        </div>

        ${
          rev
            ? `<div class="words-reveal-grid">
                <div class="panel">
                  <span class="small muted">CIVILIAN WORD</span>
                  <div class="reveal-word">${escapeHtml(rev.civilianWord)}</div>
                </div>
                <div class="panel">
                  <span class="small muted">SPY WORD</span>
                  <div class="reveal-word">${escapeHtml(rev.spyWord)}</div>
                </div>
              </div>`
            : ''
        }

        <h3>True Roles</h3>
        <ul class="player-list">
          ${publicState.players
            .map((p) => {
              const role = rev?.rolesByPlayerId?.[p.id];
              return `
                <li class="player-item">
                  <span>${escapeHtml(p.name)}</span>
                  <span class="badge ${
                    role === ROLES.SPY || role === ROLES.MR_WHITE ? 'badge-warn' : 'badge-accent'
                  }">${escapeHtml(p.isSpectator ? 'Spectator' : formatRoleLabel(role))}</span>
                </li>
              `;
            })
            .join('')}
        </ul>

        <div class="clue-history-box">
          <h3>Full Clue Log</h3>
          ${renderClueHistoryHtml(publicState.clues, playersById)}
        </div>

        ${
          isHost
            ? `<div style="display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px;">
                <button type="button" class="btn btn-primary" style="flex: 1;" id="btn-play-again">Play Again (Return to Lobby)</button>
                ${
                  publicState.customWordCount > 0
                    ? '<button type="button" class="btn btn-secondary" id="btn-gameover-save-server">Save Custom Words to Server</button>'
                    : ''
                }
              </div>`
            : '<p class="muted small">Waiting for Host to return to Lobby...</p>'
        }
      </div>
    `;
  }

  container.innerHTML = `
    <div class="game-column">
      ${headerHtml}
      ${playersStripHtml}
      ${phaseHtml}
    </div>
  `;

  // Bind common header actions
  container.querySelector('#btn-game-rules').addEventListener('click', () => onShowRules?.());
  container.querySelector('#btn-game-leave').addEventListener('click', () => onLeave?.());

  if (showQuickPeek) {
    bindHoldToReveal(
      container.querySelector('#btn-quick-peek'),
      container.querySelector('#quick-peek-label'),
      {
        isSpectator,
        isMrWhite: privateState.isMrWhite,
        isSpy: privateState.isSpy,
        word: privateState.word,
        defaultPrompt: 'Hold to Peek Word',
      }
    );
  }

  container.querySelectorAll('[data-remove-player]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onDispatch({
        type: 'REMOVE_PLAYER',
        payload: { targetId: btn.dataset.removePlayer },
      });
    });
  });

  // Bind phase-specific handlers
  if (publicState.phase === PHASES.DEAL_WORDS) {
    bindHoldToReveal(
      container.querySelector('#btn-deal-peek'),
      container.querySelector('#deal-peek-label'),
      {
        isSpectator,
        isMrWhite: privateState.isMrWhite,
        isSpy: privateState.isSpy,
        word: privateState.word,
        defaultPrompt: 'Press & Hold to Reveal',
      }
    );
    const readyBtn = container.querySelector('#btn-player-ready');
    readyBtn?.addEventListener('click', () => onDispatch({ type: 'PLAYER_READY' }));
  }

  if (publicState.phase === PHASES.CLUES) {
    const clueInput = container.querySelector('#input-clue-text');
    const warnEl = container.querySelector('#clue-leak-warning');
    const submitBtn = container.querySelector('#btn-submit-clue');

    if (clueInput && warnEl && submitBtn) {
      clueInput.addEventListener('input', () => {
        const leaks = clueContainsSecretWord(clueInput.value, privateState.word);
        warnEl.hidden = !leaks;
        submitBtn.disabled = leaks;
      });
    }

    container.querySelector('#form-submit-clue')?.addEventListener('submit', (e) => {
      e.preventDefault();
      onDispatch({
        type: 'SUBMIT_CLUE',
        payload: { text: clueInput.value },
      });
    });

    /* [Previous Step 3 code — expanded in Step 5 to send spoken transcript & stop capture]
    container.querySelector('#btn-finish-spoken')?.addEventListener('click', () => {
      onDispatch({ type: 'END_SPOKEN_TURN' });
    });
    */

    // [Step 5 — Spoken Clue Text Capture] Speech-to-text & anti-leak validation for spoken turns
    const spokenInput = container.querySelector('#input-spoken-transcript');
    const spokenWarn = container.querySelector('#spoken-leak-warning');
    const finishSpokenBtn = container.querySelector('#btn-finish-spoken');
    const speechBtn = container.querySelector('#btn-speech-capture');

    const updateSpokenLeakState = () => {
      if (!spokenInput || !spokenWarn || !finishSpokenBtn) return;
      const leaks = clueContainsSecretWord(spokenInput.value, privateState.word);
      spokenWarn.hidden = !leaks;
      finishSpokenBtn.disabled = leaks;
    };

    spokenInput?.addEventListener('input', updateSpokenLeakState);

    if (speechBtn && spokenInput) {
      const SpeechRec = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
      if (!SpeechRec) {
        speechBtn.disabled = true;
        speechBtn.textContent = 'Speech-to-text unavailable';
      } else {
        speechBtn.addEventListener('click', () => {
          if (activeRecognition) {
            stopActiveSpeechCapture();
            speechBtn.textContent = 'Record Speech-to-Text';
            speechBtn.classList.remove('is-recording');
            return;
          }

          const rec = new SpeechRec();
          rec.lang = 'en-US';
          rec.interimResults = true;
          rec.continuous = true;
          activeRecognition = rec;
          speechBtn.textContent = 'Listening... (Stop)';
          speechBtn.classList.add('is-recording');

          rec.onresult = (event) => {
            let combined = '';
            for (let i = 0; i < event.results.length; i++) {
              combined += event.results[i][0].transcript + ' ';
            }
            spokenInput.value = combined.trim().slice(0, 140);
            updateSpokenLeakState();
          };
          rec.onerror = () => {
            stopActiveSpeechCapture();
            speechBtn.textContent = 'Record Speech-to-Text';
            speechBtn.classList.remove('is-recording');
          };
          rec.onend = () => {
            if (activeRecognition === rec) {
              activeRecognition = null;
            }
            speechBtn.textContent = 'Record Speech-to-Text';
            speechBtn.classList.remove('is-recording');
          };
          rec.start();
        });
      }
    }

    finishSpokenBtn?.addEventListener('click', () => {
      stopActiveSpeechCapture();
      onDispatch({
        type: 'END_SPOKEN_TURN',
        payload: { transcript: spokenInput ? spokenInput.value : '' },
      });
    });

    container.querySelector('#btn-force-skip')?.addEventListener('click', () => {
      onDispatch({ type: 'END_SPOKEN_TURN' });
    });
  }

  if (
    publicState.phase === PHASES.DISCUSSION_VOTE ||
    publicState.phase === PHASES.TIE_REVOTE
  ) {
    container.querySelectorAll('[data-vote-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onDispatch({
          type: 'CAST_VOTE',
          payload: { targetId: btn.dataset.voteTarget },
        });
      });
    });
  }

  if (publicState.phase === PHASES.ELIMINATION_RESULT) {
    container.querySelector('#btn-continue-round')?.addEventListener('click', () => {
      onDispatch({ type: 'CONTINUE_ROUND' });
    });
  }

  if (publicState.phase === PHASES.MR_WHITE_GUESS) {
    container.querySelector('#form-mr-white-guess')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const guess = container.querySelector('#input-mr-white-guess').value;
      onDispatch({ type: 'SUBMIT_MR_WHITE_GUESS', payload: { guess } });
    });
  }

  if (publicState.phase === PHASES.GAME_OVER) {
    container.querySelector('#btn-play-again')?.addEventListener('click', () => {
      onDispatch({ type: 'PLAY_AGAIN' });
    });
    container.querySelector('#btn-gameover-save-server')?.addEventListener('click', () => {
      onDispatch({ type: 'SAVE_CUSTOM_PAIRS_TO_SERVER' });
    });
  }
}
