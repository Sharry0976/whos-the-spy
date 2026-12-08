/**
 * Automated verification suite for the Pure Game Engine (src/engine/).
 * Can be run in any browser via tests/engine.test.html (or any ES module runner).
 */

import {
  BUILTIN_WORD_PAIRS,
  pickWordPair,
  validateWordPair,
} from '../src/engine/wordBank.js';
import {
  PHASES,
  ROLES,
  WINNERS,
  CLUE_MODES,
  assignRolesAndTurnOrder,
  validateRoleDistribution,
} from '../src/engine/stateMachine.js';
import { getViewForPlayer } from '../src/engine/projections.js';
import { createInitialState, applyAction } from '../src/engine/gameEngine.js';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message || 'Expected equality'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

/** Deterministic PRNG helper for repeatable tests */
function makeSeqRng(values) {
  let idx = 0;
  return () => {
    const val = values[idx % values.length];
    idx += 1;
    return val;
  };
}

function createLobbyWithPlayers(names, settings = {}) {
  let state = createInitialState({
    roomCode: 'TEST1',
    hostPlayer: { id: 'p1', name: names[0], sessionToken: 'tok-1' },
    settings,
  });
  for (let i = 1; i < names.length; i++) {
    const res = applyAction(state, `p${i + 1}`, {
      type: 'JOIN_PLAYER',
      payload: {
        player: {
          id: `p${i + 1}`,
          name: names[i],
          sessionToken: `tok-${i + 1}`,
        },
      },
    });
    assert(res.ok, res.error);
    state = res.nextState;
  }
  return state;
}

export function runAllEngineTests() {
  const tests = [];
  const test = (name, fn) => tests.push({ name, fn });

  test('WordBank: anti-repeat history cycles all pairs before repeating', () => {
    const foodPairs = BUILTIN_WORD_PAIRS.filter((p) => p.category === 'Food');
    let used = [];
    const seen = new Set();

    for (let i = 0; i < foodPairs.length; i++) {
      const res = pickWordPair('Food', used, [], { rng: () => 0 });
      assert(res.ok, res.error);
      assert(!seen.has(res.pair.id), `Repeated pair early: ${res.pair.id}`);
      seen.add(res.pair.id);
      used = res.nextUsedPairIds;
    }
    assertEqual(seen.size, foodPairs.length, 'Should exhaust all Food pairs');

    // Next pick resets Food history and picks again cleanly
    const wrapRes = pickWordPair('Food', used, [], { rng: () => 0 });
    assert(wrapRes.ok, wrapRes.error);
    assert(seen.has(wrapRes.pair.id), 'Wrapped pick should be from Food');
  });

  test('WordBank: custom pair validation and non-submitter preference', () => {
    assert(!validateWordPair('', 'Tea').ok, 'Empty wordA rejected');
    assert(!validateWordPair('Coffee', 'coffee').ok, 'Identical words rejected');
    assert(validateWordPair('  Espresso ', ' Latte ').ok, 'Valid pair accepted');

    const customPairs = [
      { id: 'c1', category: 'Custom', wordA: 'Alpha', wordB: 'Beta', submittedBy: 'p1' },
      { id: 'c2', category: 'Custom', wordA: 'Gamma', wordB: 'Delta', submittedBy: 'p99' },
    ];
    const picked = pickWordPair('custom', [], customPairs, {
      rng: () => 0,
      activePlayerIds: ['p1', 'p2', 'p3'],
      preferNonSubmitter: true,
    });
    assert(picked.ok, picked.error);
    assertEqual(picked.pair.id, 'c2', 'Should prefer pair not submitted by active player');
  });

  test('RoleDistribution: enforces min players, 3-player Mr. White ban, and Civilian majority', () => {
    assert(!validateRoleDistribution(2, 1, false).ok, '2 players disallowed');
    assert(!validateRoleDistribution(3, 1, true).ok, 'Mr. White disallowed at 3 players');
    assert(!validateRoleDistribution(4, 1, true).ok, '2 Civ vs 2 non-Civ disallowed');
    assert(validateRoleDistribution(4, 1, false).ok, '3 Civ vs 1 Spy allowed');
    assert(validateRoleDistribution(5, 1, true).ok, '3 Civ vs 1 Spy + 1 Mr. White allowed');
  });

  test('TurnOrder: Round 1 protects Mr. White from going first', () => {
    const players = ['p1', 'p2', 'p3', 'p4', 'p5'];
    const pair = { id: 'x', category: 'Food', wordA: 'Coffee', wordB: 'Tea' };
    // Even across many RNG seeds, turnOrder[0] must never be MR_WHITE
    for (let s = 0; s < 25; s++) {
      const rng = makeSeqRng([s / 25, 0.1, 0.9, 0.3, 0.7, 0.0]);
      const dealt = assignRolesAndTurnOrder(
        players,
        { spyCount: 1, mrWhiteEnabled: true },
        pair,
        rng
      );
      const firstRole = dealt.rolesByPlayerId[dealt.turnOrder[0]];
      assert(
        firstRole !== ROLES.MR_WHITE,
        `Round 1 first player was MR_WHITE on iteration ${s}`
      );
    }
  });

  test('Projections: hides secrets during game and reveals only on GAME_OVER', () => {
    let state = createLobbyWithPlayers(['Alice', 'Bob', 'Cara', 'Dan'], {
      spyCount: 1,
      mrWhiteEnabled: false,
      category: 'Food',
    });

    const addCustom = applyAction(state, 'p2', {
      type: 'ADD_CUSTOM_PAIR',
      payload: { wordA: 'Mango', wordB: 'Papaya' },
    });
    assert(addCustom.ok, addCustom.error);
    state = addCustom.nextState;

    // p1 should NOT see p2's custom pair in projection
    const p1LobbyView = getViewForPlayer(state, 'p1');
    assertEqual(p1LobbyView.publicState.customWordCount, 1);
    assertEqual(p1LobbyView.privateState.myCustomPairs.length, 0);
    assertEqual(getViewForPlayer(state, 'p2').privateState.myCustomPairs.length, 1);

    const started = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 });
    assert(started.ok, started.error);
    state = started.nextState;

    const p2View = getViewForPlayer(state, 'p2');
    assert(!('secretAssignments' in p2View.publicState), 'Must not expose secretAssignments');
    assert(typeof p2View.privateState.word === 'string' && p2View.privateState.word.length > 0);
    assertEqual(p2View.privateState.revealedRoles, null);
  });

  test('Full Game: Clue anti-leak guard, voting, elimination, and Civilians win', () => {
    let state = createLobbyWithPlayers(['Alice', 'Bob', 'Cara', 'Dan'], {
      spyCount: 1,
      mrWhiteEnabled: false,
      clueMode: CLUE_MODES.TEXT,
      category: 'Food',
    });

    // Immutability check
    const beforeSnapshot = JSON.stringify(state);
    const startRes = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 });
    assert(startRes.ok, startRes.error);
    assertEqual(JSON.stringify(state), beforeSnapshot, 'applyAction must not mutate input state');
    state = startRes.nextState;
    assertEqual(state.phase, PHASES.DEAL_WORDS);

    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      const readyRes = applyAction(state, pid, { type: 'PLAYER_READY' });
      assert(readyRes.ok, readyRes.error);
      state = readyRes.nextState;
    }
    assertEqual(state.phase, PHASES.CLUES);

    // Anti-leak guard on first turn player
    const firstTurnId = state.turnOrder[0];
    const firstWord = state.secretAssignments.wordsByPlayerId[firstTurnId];
    const leakRes = applyAction(state, firstTurnId, {
      type: 'SUBMIT_CLUE',
      payload: { text: `I like ${firstWord.toLowerCase()} daily` },
    });
    assert(!leakRes.ok, 'Exact secret word in clue should be rejected');

    // Submit valid clues in turn order
    for (let i = 0; i < 4; i++) {
      const activeId = state.turnOrder[state.currentTurnIndex];
      const clueRes = applyAction(state, activeId, {
        type: 'SUBMIT_CLUE',
        payload: { text: `Subtle clue ${i + 1}` },
      });
      assert(clueRes.ok, clueRes.error);
      state = clueRes.nextState;
    }
    assertEqual(state.phase, PHASES.DISCUSSION_VOTE);

    // Find who the Spy is and vote them out
    const spyId = Object.entries(state.secretAssignments.rolesByPlayerId).find(
      ([, role]) => role === ROLES.SPY
    )[0];
    const nonSpyId = Object.entries(state.secretAssignments.rolesByPlayerId).find(
      ([, role]) => role === ROLES.CIVILIAN
    )[0];

    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      const targetId = pid === spyId ? nonSpyId : spyId;
      const voteRes = applyAction(state, pid, {
        type: 'CAST_VOTE',
        payload: { targetId },
      });
      assert(voteRes.ok, voteRes.error);
      state = voteRes.nextState;
    }

    assertEqual(state.phase, PHASES.ELIMINATION_RESULT);
    assertEqual(state.lastEliminated.playerId, spyId);
    assertEqual(state.lastEliminated.role, ROLES.SPY);

    const contRes = applyAction(state, 'p1', { type: 'CONTINUE_ROUND' });
    assert(contRes.ok, contRes.error);
    state = contRes.nextState;

    assertEqual(state.phase, PHASES.GAME_OVER);
    assertEqual(state.winner, WINNERS.CIVILIANS);
    assert(getViewForPlayer(state, 'p2').privateState.revealedRoles !== null);
  });

  test('Voting: Tie triggers TIE_REVOTE and double-tie skips elimination', () => {
    let state = createLobbyWithPlayers(['A', 'B', 'C', 'D']);
    state = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;
    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      state = applyAction(state, pid, { type: 'PLAYER_READY' }).nextState;
    }
    for (let i = 0; i < 4; i++) {
      const activeId = state.turnOrder[state.currentTurnIndex];
      state = applyAction(state, activeId, {
        type: 'SUBMIT_CLUE',
        payload: { text: `Clue ${i}` },
      }).nextState;
    }

    // 2 votes for p1, 2 votes for p2
    state = applyAction(state, 'p1', { type: 'CAST_VOTE', payload: { targetId: 'p2' } }).nextState;
    state = applyAction(state, 'p2', { type: 'CAST_VOTE', payload: { targetId: 'p1' } }).nextState;
    state = applyAction(state, 'p3', { type: 'CAST_VOTE', payload: { targetId: 'p1' } }).nextState;
    state = applyAction(state, 'p4', { type: 'CAST_VOTE', payload: { targetId: 'p2' } }).nextState;

    assertEqual(state.phase, PHASES.TIE_REVOTE);
    assertEqual(state.tieCandidates.length, 2);

    // Voting for non-tied candidate p3 should fail
    const badRevote = applyAction(state, 'p1', {
      type: 'CAST_VOTE',
      payload: { targetId: 'p3' },
    });
    assert(!badRevote.ok, 'Must vote among tied candidates');

    // Second tie 2-2
    state = applyAction(state, 'p1', { type: 'CAST_VOTE', payload: { targetId: 'p2' } }).nextState;
    state = applyAction(state, 'p2', { type: 'CAST_VOTE', payload: { targetId: 'p1' } }).nextState;
    state = applyAction(state, 'p3', { type: 'CAST_VOTE', payload: { targetId: 'p1' } }).nextState;
    state = applyAction(state, 'p4', { type: 'CAST_VOTE', payload: { targetId: 'p2' } }).nextState;

    assertEqual(state.phase, PHASES.CLUES, 'Double tie advances to next clue round');
    assertEqual(state.round, 2);
    assert(state.lastEliminated.noElimination === true);
  });

  test('Mr. White: eliminated Mr. White wins with normalized exact guess', () => {
    let state = createLobbyWithPlayers(['A', 'B', 'C', 'D', 'E'], {
      spyCount: 1,
      mrWhiteEnabled: true,
    });
    state = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0.25 }).nextState;
    for (const pid of ['p1', 'p2', 'p3', 'p4', 'p5']) {
      state = applyAction(state, pid, { type: 'PLAYER_READY' }).nextState;
    }
    for (let i = 0; i < 5; i++) {
      const activeId = state.turnOrder[state.currentTurnIndex];
      state = applyAction(state, activeId, {
        type: 'SUBMIT_CLUE',
        payload: { text: `Word ${i}` },
      }).nextState;
    }

    const mrWhiteId = Object.entries(state.secretAssignments.rolesByPlayerId).find(
      ([, role]) => role === ROLES.MR_WHITE
    )[0];
    const civId = Object.entries(state.secretAssignments.rolesByPlayerId).find(
      ([, role]) => role === ROLES.CIVILIAN
    )[0];

    for (const pid of ['p1', 'p2', 'p3', 'p4', 'p5']) {
      const targetId = pid === mrWhiteId ? civId : mrWhiteId;
      state = applyAction(state, pid, {
        type: 'CAST_VOTE',
        payload: { targetId },
      }).nextState;
    }

    assertEqual(state.phase, PHASES.ELIMINATION_RESULT);
    state = applyAction(state, 'p1', { type: 'CONTINUE_ROUND' }).nextState;
    assertEqual(state.phase, PHASES.MR_WHITE_GUESS);

    const civWord = state.secretAssignments.civilianWord;
    const guessRes = applyAction(state, mrWhiteId, {
      type: 'SUBMIT_MR_WHITE_GUESS',
      payload: { guess: `  ${civWord.toUpperCase()}  ` },
    });
    assert(guessRes.ok, guessRes.error);
    state = guessRes.nextState;

    assertEqual(state.phase, PHASES.GAME_OVER);
    assertEqual(state.winner, WINNERS.MR_WHITE);
  });

  test('Edge Case: 1 Civilian vs 1 Mr. White triggers final showdown', () => {
    let state = createLobbyWithPlayers(['A', 'B', 'C', 'D', 'E'], {
      spyCount: 1,
      mrWhiteEnabled: true,
    });
    state = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0.25 }).nextState;
    for (const pid of ['p1', 'p2', 'p3', 'p4', 'p5']) {
      state = applyAction(state, pid, { type: 'PLAYER_READY' }).nextState;
    }

    // Remove the Spy and 2 Civilians so only 1 Civilian and 1 Mr. White remain
    const roles = state.secretAssignments.rolesByPlayerId;
    const spyId = Object.keys(roles).find((id) => roles[id] === ROLES.SPY);
    const civIds = Object.keys(roles).filter((id) => roles[id] === ROLES.CIVILIAN);
    const mrWhiteId = Object.keys(roles).find((id) => roles[id] === ROLES.MR_WHITE);

    // Simulate Round 1 vote eliminating 1 Civilian via state, then Host removes Spy + 1 Civilian?
    // Better: use host REMOVE_PLAYER for 2 players? Wait: host is p1, might be spy or civ!
    // Instead, test direct elimination sequence by voting out Spy, then Civ1, then Civ2!
    const voteOut = (s, targetId) => {
      const alive = s.players.filter((p) => p.isAlive).map((p) => p.id);
      const fallback = alive.find((id) => id !== targetId);
      let cur = s;
      for (const pid of alive) {
        cur = applyAction(cur, pid, {
          type: 'CAST_VOTE',
          payload: { targetId: pid === targetId ? fallback : targetId },
        }).nextState;
      }
      return applyAction(cur, 'p1', { type: 'CONTINUE_ROUND' }, { rng: () => 0 }).nextState;
    };

    const finishClues = (s) => {
      let cur = s;
      while (cur.phase === PHASES.CLUES) {
        const activeId = cur.turnOrder[cur.currentTurnIndex];
        cur = applyAction(cur, activeId, {
          type: 'SUBMIT_CLUE',
          payload: { text: 'Generic clue' },
        }).nextState;
      }
      return cur;
    };

    state = finishClues(state);
    state = voteOut(state, spyId);
    state = finishClues(state);
    state = voteOut(state, civIds[0]);
    state = finishClues(state);
    state = voteOut(state, civIds[1]);

    // Now 1 Civilian + 1 Mr. White remain -> MR_WHITE_GUESS showdown
    assertEqual(state.phase, PHASES.MR_WHITE_GUESS);
    assertEqual(state.mrWhiteGuessPlayerId, mrWhiteId);
    assertEqual(state.mrWhiteShowdown, true);

    // Wrong guess -> Civilians win!
    state = applyAction(state, mrWhiteId, {
      type: 'SUBMIT_MR_WHITE_GUESS',
      payload: { guess: 'DefinitelyWrongWord' },
    }).nextState;

    assertEqual(state.phase, PHASES.GAME_OVER);
    assertEqual(state.winner, WINNERS.CIVILIANS);

    // Play Again returns everyone to LOBBY while keeping usedPairIds
    const usedBefore = state.usedPairIds.length;
    state = applyAction(state, 'p1', { type: 'PLAY_AGAIN' }).nextState;
    assertEqual(state.phase, PHASES.LOBBY);
    assertEqual(state.usedPairIds.length, usedBefore);
  });

  // [Step 5 — Spoken Clue Text Capture] Verify transcript saving & anti-leak guard in CLUES only
  test('Spoken Clue: saves transcript for discussion and blocks secret word leaks', () => {
    let state = createLobbyWithPlayers(['A', 'B', 'C'], {
      clueMode: CLUE_MODES.VOICE,
      category: 'Food',
    });
    state = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;
    for (const pid of ['p1', 'p2', 'p3']) {
      state = applyAction(state, pid, { type: 'PLAYER_READY' }).nextState;
    }

    const activeId = state.turnOrder[0];
    const secretWord = state.secretAssignments.wordsByPlayerId[activeId];

    // Reject spoken transcript containing exact secret word
    const leakRes = applyAction(state, activeId, {
      type: 'END_SPOKEN_TURN',
      payload: { transcript: `Definitely ${secretWord}` },
    });
    assert(!leakRes.ok, 'Spoken transcript with secret word should be rejected');

    // Accept valid spoken transcript and verify it appears in Clue Log
    const okRes = applyAction(state, activeId, {
      type: 'END_SPOKEN_TURN',
      payload: { transcript: 'Served warm in a mug' },
    });
    assert(okRes.ok, okRes.error);
    state = okRes.nextState;
    assertEqual(state.clues[0].text, 'Served warm in a mug');
    assertEqual(state.clues[0].isSpoken, true);

    // Finish remaining spoken turns -> enters DISCUSSION_VOTE where transcript stays visible
    for (let i = 1; i < 3; i++) {
      const nextId = state.turnOrder[state.currentTurnIndex];
      state = applyAction(state, nextId, {
        type: 'END_SPOKEN_TURN',
        payload: { transcript: `Spoken ${i}` },
      }).nextState;
    }
    assertEqual(state.phase, PHASES.DISCUSSION_VOTE);
    const rejectedLate = applyAction(state, 'p1', {
      type: 'END_SPOKEN_TURN',
      payload: { transcript: 'During discussion' },
    });
    assert(!rejectedLate.ok, 'Spoken clue capture cannot execute during DISCUSSION_VOTE');
  });

  // [Upgrades 2, 3, 4] Spy Knows Role mode, Expanded 102-pair deck, and Server Community Words
  test('WordBank: expanded 102 built-in tight pairs and 50/50 orientation flip', () => {
    assertEqual(BUILTIN_WORD_PAIRS.length, 102, 'Expected 60 + 42 = 102 built-in word pairs');
    const cats = new Set(BUILTIN_WORD_PAIRS.map((p) => p.category));
    assertEqual(cats.size, 6, 'All 6 built-in categories present');
    for (const c of cats) {
      assertEqual(
        BUILTIN_WORD_PAIRS.filter((p) => p.category === c).length,
        17,
        `Category ${c} should have 17 pairs (10 + 7)`
      );
    }

    const joinedText = BUILTIN_WORD_PAIRS.map((p) => `${p.wordA}/${p.wordB}`).join('|');
    for (const pairStr of ['Espresso/Americano', 'Biryani/Pulao', 'Turtle/Tortoise', 'Router/Modem', 'Trailer/Teaser']) {
      assert(joinedText.includes(pairStr), `Missing expanded pair ${pairStr}`);
    }

    const samplePair = BUILTIN_WORD_PAIRS[0];
    const rLow = assignRolesAndTurnOrder(
      ['p1', 'p2', 'p3'],
      { spyCount: 1, mrWhiteEnabled: false },
      samplePair,
      () => 0.1
    );
    const rHigh = assignRolesAndTurnOrder(
      ['p1', 'p2', 'p3'],
      { spyCount: 1, mrWhiteEnabled: false },
      samplePair,
      () => 0.9
    );
    const spyIdLow = Object.entries(rLow.rolesByPlayerId).find(([, r]) => r === ROLES.SPY)[0];
    const spyIdHigh = Object.entries(rHigh.rolesByPlayerId).find(([, r]) => r === ROLES.SPY)[0];
    const civIdLow = Object.entries(rLow.rolesByPlayerId).find(([, r]) => r === ROLES.CIVILIAN)[0];
    assert(rLow.wordsByPlayerId[spyIdLow] !== rHigh.wordsByPlayerId[spyIdHigh], '50/50 orientation flip must alternate Spy word');
    assert(rLow.wordsByPlayerId[civIdLow], 'Civilian word assigned');
  });

  test('SpyKnowsRole: off hides role, on exposes isSpy ONLY to Spies', () => {
    let stateOff = createLobbyWithPlayers(['A', 'B', 'C', 'D'], { spyKnowsRole: false });
    stateOff = applyAction(stateOff, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;
    const spyIdOff = Object.entries(stateOff.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.SPY)[0];
    const civIdOff = Object.entries(stateOff.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.CIVILIAN)[0];
    assertEqual(getViewForPlayer(stateOff, spyIdOff).privateState.isSpy, false, 'Classic mode never leaks spy role');
    assertEqual(getViewForPlayer(stateOff, civIdOff).privateState.isSpy, false);

    // Non-host cannot toggle spyKnowsRole
    let stateOn = createLobbyWithPlayers(['A', 'B', 'C', 'D']);
    const nonHostTry = applyAction(stateOn, 'p2', { type: 'UPDATE_SETTINGS', payload: { spyKnowsRole: true } });
    assert(!nonHostTry.ok, 'Non-host cannot toggle spyKnowsRole');

    stateOn = applyAction(stateOn, 'p1', { type: 'UPDATE_SETTINGS', payload: { spyKnowsRole: true } }).nextState;
    stateOn = applyAction(stateOn, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).nextState;
    const spyIdOn = Object.entries(stateOn.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.SPY)[0];
    const civIdOn = Object.entries(stateOn.secretAssignments.rolesByPlayerId).find(([, r]) => r === ROLES.CIVILIAN)[0];
    assertEqual(getViewForPlayer(stateOn, spyIdOn).privateState.isSpy, true, 'Spy sees isSpy=true when mode enabled');
    assertEqual(getViewForPlayer(stateOn, civIdOn).privateState.isSpy, false, 'Civilian stays completely oblivious');
  });

  test('CommunityWords: spoiler-free count, category filters, and saveCustomPairsOnEnd', () => {
    let state = createLobbyWithPlayers(['A', 'B', 'C'], { category: 'community', saveCustomPairsOnEnd: true });
    assertEqual(state.settings.saveCustomPairsOnEnd, true);

    // Fails when community bank empty
    const emptyStart = applyAction(state, 'p1', { type: 'START_GAME' });
    assert(!emptyStart.ok, 'Empty community deck should block START_GAME');

    // Load community pairs onto server/host state
    state = applyAction(state, 'p1', {
      type: 'SET_COMMUNITY_PAIRS',
      payload: {
        pairs: [{ id: 'srv-1', wordA: 'Eclipse', wordB: 'Solstice', source: 'community' }],
      },
    }).nextState;

    const p2View = getViewForPlayer(state, 'p2');
    assertEqual(p2View.publicState.communityWordCount, 1, 'Clients see count only');
    assert(!('communityPairs' in p2View.publicState), 'Clients must NEVER receive saved community words list');
    assert(!('communityPairs' in p2View.privateState), 'Private view must not expose community words');

    const okStart = applyAction(state, 'p1', { type: 'START_GAME' }, { rng: () => 0 });
    assert(okStart.ok, okStart.error);
    const words = Object.values(okStart.nextState.secretAssignments.wordsByPlayerId);
    assert(words.includes('Eclipse') && words.includes('Solstice'), 'Picks word pair from community deck');

    // Switch to all-community succeeds
    let mixState = applyAction(state, 'p1', {
      type: 'UPDATE_SETTINGS',
      payload: { category: 'all-community' },
    }).nextState;
    assert(applyAction(mixState, 'p1', { type: 'START_GAME' }, { rng: () => 0 }).ok, 'all-community works cleanly');
  });

  const results = [];
  for (const t of tests) {
    try {
      t.fn();
      results.push({ name: t.name, passed: true });
    } catch (err) {
      results.push({ name: t.name, passed: false, error: err.message });
    }
  }
  return results;
}
