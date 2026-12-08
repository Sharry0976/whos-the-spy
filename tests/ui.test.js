/**
 * [Step 3 — Core Gameplay UI & Webchat]
 * Browser DOM integration tests for gameView.js, chatPanel.js, and modalView.js.
 */

import { createInitialState, applyAction } from '../src/engine/gameEngine.js';
import { getViewForPlayer } from '../src/engine/projections.js';
import { ROLES, PHASES } from '../src/engine/stateMachine.js';
import { renderHomeScreen, renderLobbyScreen } from '../src/ui/lobbyView.js';
import { renderGameScreen } from '../src/ui/gameView.js';
import { createChatPanel } from '../src/ui/chatPanel.js';
import { showRulesModal, closeModal } from '../src/ui/modalView.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

export function runAllUiTests() {
  const results = [];
  const test = (name, fn) => {
    try {
      fn();
      results.push({ name, passed: true });
    } catch (err) {
      results.push({ name, passed: false, error: err.message });
    }
  };

  const gameContainer = document.getElementById('sandbox-game');
  const chatContainer = document.getElementById('sandbox-chat');
  const modalContainer = document.getElementById('sandbox-modal');

  let state = createInitialState({
    roomCode: 'UI999',
    hostPlayer: { id: 'p1', name: 'Alex' },
    settings: { category: 'Food', spyCount: 1, mrWhiteEnabled: false, clueMode: 'both' },
  });
  state = applyAction(state, 'p2', { type: 'JOIN_PLAYER', payload: { player: { id: 'p2', name: 'Bob' } } }).nextState;
  state = applyAction(state, 'p3', { type: 'JOIN_PLAYER', payload: { player: { id: 'p3', name: 'Cara' } } }).nextState;
  state = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;

  test('GameView: DEAL_WORDS renders Press & Hold card and Ready button', () => {
    const view = getViewForPlayer(state, 'p1');
    let dispatched = null;
    renderGameScreen(gameContainer, {
      ...view,
      onDispatch: (a) => (dispatched = a),
    });

    const peekBtn = gameContainer.querySelector('#btn-deal-peek');
    const peekLabel = gameContainer.querySelector('#deal-peek-label');
    assert(peekBtn && peekLabel, 'Deal peek card missing');
    peekBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(peekLabel.textContent === view.privateState.word, 'Pointerdown should reveal secret word');
    peekBtn.dispatchEvent(new PointerEvent('pointerup'));
    assert(peekLabel.textContent.includes('Hold'), 'Pointerup should hide word');

    gameContainer.querySelector('#btn-player-ready').click();
    assert(dispatched?.type === 'PLAYER_READY', 'Ready button dispatches PLAYER_READY');
  });

  test('GameView: CLUES renders Turn Banner and blocks secret word leak in UI', () => {
    for (const pid of ['p1', 'p2', 'p3']) {
      state = applyAction(state, pid, { type: 'PLAYER_READY' }).nextState;
    }
    const activeId = state.turnOrder[0];
    const view = getViewForPlayer(state, activeId);
    renderGameScreen(gameContainer, { ...view, onDispatch: () => {} });

    const input = gameContainer.querySelector('#input-clue-text');
    const warn = gameContainer.querySelector('#clue-leak-warning');
    const submitBtn = gameContainer.querySelector('#btn-submit-clue');
    assert(input && warn && submitBtn, 'Clue controls missing');

    input.value = `My word is ${view.privateState.word}`;
    input.dispatchEvent(new Event('input'));
    assert(!warn.hidden && submitBtn.disabled, 'Leak warning should show and disable submit');
  });

  test('ChatPanel: preserves typed draft when new messages arrive', () => {
    let sentText = null;
    const chat = createChatPanel({ onSendChat: (t) => (sentText = t) });
    chat.mount(chatContainer, 'p1');

    const input = chatContainer.querySelector('#input-chat-text');
    input.value = 'Draft message';
    chat.addMessage({ id: 'm1', senderId: 'p2', senderName: 'Bob', text: 'Hi!', timestamp: Date.now() });

    assert(chatContainer.querySelector('#input-chat-text').value === 'Draft message', 'Draft lost on message');
    assert(chatContainer.textContent.includes('Bob') && chatContainer.textContent.includes('Hi!'));

    chatContainer.querySelector('#form-chat-send').dispatchEvent(new Event('submit', { cancelable: true }));
    assert(sentText === 'Draft message', 'Chat submit callback failed');
  });

  test('ModalView: Rules modal opens and closes cleanly', () => {
    showRulesModal(modalContainer);
    assert(!modalContainer.hidden && modalContainer.textContent.includes('Civilians'));
    closeModal(modalContainer);
    assert(modalContainer.hidden);
  });

  // [Step 5 — Spoken Clue Text Capture] Spoken transcript UI shows only in CLUES and persists into DISCUSSION_VOTE Clue Log
  test('GameView: Spoken clue transcript captures during CLUES and displays during DISCUSSION_VOTE', () => {
    const activeId = state.turnOrder[state.currentTurnIndex];
    const view = getViewForPlayer(state, activeId);
    let dispatched = null;
    renderGameScreen(gameContainer, {
      ...view,
      onDispatch: (a) => (dispatched = a),
    });

    const spokenInput = gameContainer.querySelector('#input-spoken-transcript');
    const finishBtn = gameContainer.querySelector('#btn-finish-spoken');
    assert(spokenInput && finishBtn, 'Spoken clue capture UI missing during CLUES');

    spokenInput.value = 'Hot morning beverage';
    finishBtn.click();
    assert(
      dispatched?.type === 'END_SPOKEN_TURN' &&
        dispatched?.payload?.transcript === 'Hot morning beverage',
      'Finish Spoken Turn should dispatch transcript'
    );

    // Advance all turns to DISCUSSION_VOTE
    let cur = state;
    while (cur.phase === 'CLUES') {
      const pid = cur.turnOrder[cur.currentTurnIndex];
      cur = applyAction(cur, pid, {
        type: 'END_SPOKEN_TURN',
        payload: { transcript: 'Hot morning beverage' },
      }).nextState;
    }

    const discView = getViewForPlayer(cur, 'p1');
    renderGameScreen(gameContainer, { ...discView, onDispatch: () => {} });
    assert(
      !gameContainer.querySelector('#input-spoken-transcript'),
      'Spoken clue capture input must NOT appear during DISCUSSION_VOTE'
    );
    assert(
      gameContainer.textContent.includes('Hot morning beverage') &&
        gameContainer.textContent.includes('Spoken'),
      'Discussion Clue Log should display saved spoken clue text'
    );
  });

  test('GameView: SpyKnowsRole shows Spy reveal only to Spies while Civilians stay oblivious', () => {
    let spyState = createInitialState({
      roomCode: 'SPY99',
      hostPlayer: { id: 'p1', name: 'Alex' },
      settings: { category: 'Food', spyCount: 1, mrWhiteEnabled: false, spyKnowsRole: true },
    });
    spyState = applyAction(spyState, 'p2', { type: 'JOIN_PLAYER', payload: { player: { id: 'p2', name: 'Bob' } } }).nextState;
    spyState = applyAction(spyState, 'p3', { type: 'JOIN_PLAYER', payload: { player: { id: 'p3', name: 'Cara' } } }).nextState;
    spyState = applyAction(spyState, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;

    const spyId = Object.entries(spyState.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.SPY)[0];
    const civId = Object.entries(spyState.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.CIVILIAN)[0];

    // Spy sees badge + Spy reveal with amber .is-spy-revealed
    const spyView = getViewForPlayer(spyState, spyId);
    renderGameScreen(gameContainer, { ...spyView, onDispatch: () => {} });
    assert(gameContainer.textContent.includes('Spy Knows Role'), 'Spy Knows Role badge should appear');
    const spyPeekBtn = gameContainer.querySelector('#btn-deal-peek');
    const spyPeekLbl = gameContainer.querySelector('#deal-peek-label');
    spyPeekBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(spyPeekBtn.classList.contains('is-spy-revealed'), 'Spy card gets amber is-spy-revealed while held');
    assert(spyPeekLbl.textContent === `You are a Spy — ${spyView.privateState.word}`, 'Spy sees Spy label + word');
    spyPeekBtn.dispatchEvent(new PointerEvent('pointerup'));
    assert(!spyPeekBtn.classList.contains('is-spy-revealed'), 'Amber highlight clears on pointerup');

    // Civilian stays completely oblivious (word only, no is-spy-revealed, no Civilian/Spy text)
    const civView = getViewForPlayer(spyState, civId);
    renderGameScreen(gameContainer, { ...civView, onDispatch: () => {} });
    const civPeekBtn = gameContainer.querySelector('#btn-deal-peek');
    const civPeekLbl = gameContainer.querySelector('#deal-peek-label');
    civPeekBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(!civPeekBtn.classList.contains('is-spy-revealed'), 'Civilian must NOT get is-spy-revealed');
    assert(civPeekLbl.textContent === civView.privateState.word, 'Civilian sees word only');

    // Quick peek during CLUES also distinguishes Spy vs Civilian
    for (const pid of ['p1', 'p2', 'p3']) {
      spyState = applyAction(spyState, pid, { type: 'PLAYER_READY' }).nextState;
    }
    const clueSpyView = getViewForPlayer(spyState, spyId);
    renderGameScreen(gameContainer, { ...clueSpyView, onDispatch: () => {} });
    const qpBtn = gameContainer.querySelector('#btn-quick-peek');
    const qpLbl = gameContainer.querySelector('#quick-peek-label');
    qpBtn.dispatchEvent(new PointerEvent('pointerdown'));
    assert(qpBtn.classList.contains('is-spy-revealed'), 'Quick peek gets amber is-spy-revealed for Spy');
    assert(qpLbl.textContent === `You are a Spy — ${clueSpyView.privateState.word}`);
  });

  test('LobbyView & GameView: server word bank settings, save buttons, and Home backend URL', () => {
    // Home screen has TURN + Backend URL inputs
    let backendSet = null;
    renderHomeScreen(gameContainer, {
      onCreate: () => {},
      onJoin: () => {},
      onBackendChange: (url) => (backendSet = url),
    });
    assert(gameContainer.querySelector('#input-turn-url'), 'TURN input preserved');
    const backendInput = gameContainer.querySelector('#input-backend-url');
    assert(backendInput, 'Backend server URL input present');
    backendInput.value = 'https://spy-bank.example.com/';
    gameContainer.querySelector('#btn-save-backend').click();
    assert(backendSet === 'https://spy-bank.example.com', 'onBackendChange receives normalized URL');
    localStorage.removeItem('wspy_backend_url');

    // Lobby renders new checkboxes, community categories, and Save to Server button
    let lobbyState = createInitialState({
      roomCode: 'SRV01',
      hostPlayer: { id: 'p1', name: 'Alex' },
    });
    lobbyState = applyAction(lobbyState, 'p1', {
      type: 'ADD_CUSTOM_PAIR',
      payload: { wordA: 'Alpha', wordB: 'Beta' },
    }).nextState;
    lobbyState = applyAction(lobbyState, 'p1', {
      type: 'SET_COMMUNITY_PAIRS',
      payload: { pairs: [{ id: 'c1', wordA: 'One', wordB: 'Two' }] },
    }).nextState;

    const actions = [];
    const hostView = getViewForPlayer(lobbyState, 'p1');
    renderLobbyScreen(gameContainer, {
      ...hostView,
      onDispatch: (a) => actions.push(a),
      onLeave: () => {},
    });

    const catText = Array.from(gameContainer.querySelectorAll('#set-category option')).map((o) => o.value);
    assert(catText.includes('community') && catText.includes('all-community'), 'Community categories present');

    const spyChk = gameContainer.querySelector('#set-spy-knows-role');
    spyChk.checked = true;
    spyChk.dispatchEvent(new Event('change'));
    const saveEndChk = gameContainer.querySelector('#set-save-custom-end');
    saveEndChk.checked = true;
    saveEndChk.dispatchEvent(new Event('change'));
    gameContainer.querySelector('#btn-save-custom-server').click();

    assert(actions.some((a) => a.type === 'UPDATE_SETTINGS' && a.payload.spyKnowsRole === true));
    assert(actions.some((a) => a.type === 'UPDATE_SETTINGS' && a.payload.saveCustomPairsOnEnd === true));
    assert(actions.some((a) => a.type === 'SAVE_CUSTOM_PAIRS_TO_SERVER'));

    // GAME_OVER Save Custom Words to Server button
    const overState = { ...lobbyState, phase: PHASES.GAME_OVER, winner: 'CIVILIANS', winReason: 'Done', secretAssignments: { wordA: 'A', wordB: 'B', roles: {} } };
    const overActions = [];
    renderGameScreen(gameContainer, {
      ...getViewForPlayer(overState, 'p1'),
      onDispatch: (a) => overActions.push(a),
    });
    gameContainer.querySelector('#btn-gameover-save-server').click();
    assert(overActions.some((a) => a.type === 'SAVE_CUSTOM_PAIRS_TO_SERVER'), 'GAME_OVER button dispatches save');
  });

  return results;
}
