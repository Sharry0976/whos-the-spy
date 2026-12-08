/**
 * [Step 1 — Pure Game Engine: Central Reducer]
 * Pure deterministic Game Engine reducer.
 *
 * Exports:
 * - createInitialState({ roomCode, hostPlayer, settings })
 * - applyAction(state, actorId, action, options) -> { ok, nextState?, error? }
 *
 * Zero DOM or network dependencies. All game rules and permissions are enforced here.
 */

import {
  PHASES,
  ROLES,
  WINNERS,
  CLUE_MODES,
  MAX_PLAYERS,
  assignRolesAndTurnOrder,
  buildRoundTurnOrder,
  clueContainsSecretWord,
  evaluateWinCondition,
  normalizeGuess,
  tallyVotes,
  validateRoleDistribution,
} from './stateMachine.js';
import { pickWordPair, validateWordPair } from './wordBank.js';

export const DEFAULT_SETTINGS = Object.freeze({
  spyCount: 1,
  mrWhiteEnabled: false,
  spyKnowsRole: false,
  saveCustomPairsOnEnd: false,
  clueMode: CLUE_MODES.BOTH,
  category: 'all',
  allowSelfVote: false,
  preferNonSubmitterCustomPairs: true,
});

function ok(nextState) {
  return { ok: true, nextState };
}

function fail(error) {
  return { ok: false, error };
}

function findPlayer(state, playerId) {
  return state.players.find((p) => p.id === playerId) || null;
}

function getActivePlayers(state) {
  return state.players.filter((p) => !p.isSpectator);
}

function getAlivePlayers(state) {
  return state.players.filter((p) => p.isAlive && !p.isSpectator);
}

/**
 * Transitions from ELIMINATION_RESULT (or after a failed Mr. White guess)
 * into either MR_WHITE_GUESS, GAME_OVER, or the next CLUES round.
 */
function advanceAfterRoundResolution(state, rng) {
  const winEval = evaluateWinCondition(
    state.players,
    state.secretAssignments.rolesByPlayerId
  );

  if (winEval.gameOver) {
    return {
      ...state,
      phase: PHASES.GAME_OVER,
      winner: winEval.winner,
      winReason: winEval.winReason,
      mrWhiteGuessPlayerId: null,
      mrWhiteShowdown: false,
    };
  }

  if (winEval.triggerMrWhiteShowdown) {
    const aliveMrWhite = getAlivePlayers(state).find(
      (p) => state.secretAssignments.rolesByPlayerId[p.id] === ROLES.MR_WHITE
    );
    return {
      ...state,
      phase: PHASES.MR_WHITE_GUESS,
      mrWhiteGuessPlayerId: aliveMrWhite.id,
      mrWhiteShowdown: true,
    };
  }

  const aliveIds = getAlivePlayers(state).map((p) => p.id);
  return {
    ...state,
    phase: PHASES.CLUES,
    round: state.round + 1,
    turnOrder: buildRoundTurnOrder(aliveIds, rng),
    currentTurnIndex: 0,
    votesByVoterId: {},
    tieCandidates: [],
    mrWhiteGuessPlayerId: null,
    mrWhiteShowdown: false,
  };
}

/**
 * Resolves a completed ballot in DISCUSSION_VOTE or TIE_REVOTE.
 */
function resolveCompletedVote(state, votesByVoterId, eligibleTargetIds, rng) {
  const tally = tallyVotes(votesByVoterId, eligibleTargetIds);

  if (tally.isTie) {
    if (state.phase === PHASES.DISCUSSION_VOTE) {
      return {
        ...state,
        phase: PHASES.TIE_REVOTE,
        tieCandidates: tally.topCandidates,
        votesByVoterId: {},
      };
    }

    // Second tie in TIE_REVOTE -> no elimination, move to next clue round
    const aliveIds = getAlivePlayers(state).map((p) => p.id);
    return {
      ...state,
      phase: PHASES.CLUES,
      round: state.round + 1,
      turnOrder: buildRoundTurnOrder(aliveIds, rng),
      currentTurnIndex: 0,
      votesByVoterId: {},
      tieCandidates: [],
      lastEliminated: {
        playerId: null,
        name: null,
        role: null,
        round: state.round,
        wasTieBreak: true,
        noElimination: true,
        voteCounts: tally.counts,
      },
    };
  }

  const eliminatedId = tally.eliminatedId;
  const eliminatedPlayer = findPlayer(state, eliminatedId);
  const eliminatedRole = state.secretAssignments.rolesByPlayerId[eliminatedId];

  const nextPlayers = state.players.map((p) =>
    p.id === eliminatedId ? { ...p, isAlive: false } : p
  );

  return {
    ...state,
    phase: PHASES.ELIMINATION_RESULT,
    players: nextPlayers,
    votesByVoterId: {},
    tieCandidates: [],
    lastEliminated: {
      playerId: eliminatedId,
      name: eliminatedPlayer.name,
      role: eliminatedRole,
      round: state.round,
      wasTieBreak: state.phase === PHASES.TIE_REVOTE,
      noElimination: false,
      voteCounts: tally.counts,
    },
  };
}

/**
 * Creates the initial GameState for a newly hosted room.
 *
 * @param {object} params
 * @param {string} params.roomCode
 * @param {{ id: string, name: string, sessionToken?: string }} params.hostPlayer
 * @param {object} [params.settings]
 * @returns {object}
 */
export function createInitialState({ roomCode, hostPlayer, settings = {} }) {
  const cleanName = String(hostPlayer?.name ?? '').trim() || 'Host';
  return {
    roomCode: String(roomCode ?? '').toUpperCase(),
    phase: PHASES.LOBBY,
    round: 0,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: [
      {
        id: hostPlayer.id,
        name: cleanName,
        sessionToken: hostPlayer.sessionToken ?? null,
        isHost: true,
        isAlive: true,
        connected: true,
        ready: false,
        isSpectator: false,
      },
    ],
    customPairs: [],
    communityPairs: [],
    communityWordCount: 0,
    nextCustomPairSeq: 1,
    usedPairIds: [],
    secretAssignments: null,
    turnOrder: [],
    currentTurnIndex: 0,
    clues: [],
    votesByVoterId: {},
    tieCandidates: [],
    lastEliminated: null,
    mrWhiteGuessPlayerId: null,
    mrWhiteShowdown: false,
    winner: null,
    winReason: null,
  };
}

/**
 * Pure reducer validating and applying an action to GameState.
 * Never mutates the input state.
 *
 * @param {object} state
 * @param {string} actorId
 * @param {{ type: string, payload?: object }} action
 * @param {{ rng?: Function }} [options={}]
 * @returns {{ ok: boolean, nextState?: object, error?: string }}
 */
export function applyAction(state, actorId, action, options = {}) {
  const rng = options.rng || Math.random;
  if (!action || typeof action.type !== 'string') {
    return fail('Invalid action.');
  }

  const payload = action.payload || {};
  const actor = findPlayer(state, actorId);

  switch (action.type) {
    case 'JOIN_PLAYER': {
      const incoming = payload.player || {};
      const id = String(incoming.id ?? '').trim();
      const name = String(incoming.name ?? '').trim();
      const sessionToken = incoming.sessionToken ?? null;

      if (!id || !name) {
        return fail('Player id and name are required.');
      }
      if (name.length > 24) {
        return fail('Player name must be 24 characters or fewer.');
      }

      // Check reconnect by id or sessionToken
      const existing = state.players.find(
        (p) =>
          p.id === id ||
          (sessionToken && p.sessionToken && p.sessionToken === sessionToken)
      );

      if (existing) {
        const nextPlayers = state.players.map((p) =>
          p.id === existing.id
            ? {
                ...p,
                connected: true,
                name: state.phase === PHASES.LOBBY ? name : p.name,
              }
            : p
        );
        return ok({ ...state, players: nextPlayers });
      }

      if (state.players.length >= MAX_PLAYERS) {
        return fail(`Room is full (maximum ${MAX_PLAYERS} players).`);
      }

      // Prevent duplicate display names (case-insensitive)
      const duplicateName = state.players.some(
        (p) => p.name.toLowerCase() === name.toLowerCase()
      );
      if (duplicateName) {
        return fail(`Name "${name}" is already taken in this room.`);
      }

      const isLobby = state.phase === PHASES.LOBBY;
      const newPlayer = {
        id,
        name,
        sessionToken,
        isHost: false,
        isAlive: isLobby,
        connected: true,
        ready: false,
        isSpectator: !isLobby,
      };

      return ok({
        ...state,
        players: [...state.players, newPlayer],
      });
    }

    case 'SET_PLAYER_CONNECTED': {
      const targetId = payload.playerId ?? actorId;
      const target = findPlayer(state, targetId);
      if (!target) return fail('Player not found.');
      if (!actor?.isHost && actorId !== targetId) {
        return fail('Only the host or the player can update connection status.');
      }

      const nextPlayers = state.players.map((p) =>
        p.id === targetId ? { ...p, connected: Boolean(payload.connected) } : p
      );
      return ok({ ...state, players: nextPlayers });
    }

    case 'REMOVE_PLAYER': {
      if (!actor?.isHost) {
        return fail('Only the host can remove players.');
      }
      const targetId = payload.targetId;
      const target = findPlayer(state, targetId);
      if (!target) return fail('Target player not found.');
      if (target.isHost) return fail('Host cannot be removed from the room.');

      let nextState = {
        ...state,
        players: state.players.filter((p) => p.id !== targetId),
      };

      if (state.phase === PHASES.LOBBY || state.phase === PHASES.GAME_OVER) {
        return ok(nextState);
      }

      // Mid-game removal resilience: prevent deadlocks
      if (state.phase === PHASES.DEAL_WORDS) {
        const active = getActivePlayers(nextState);
        if (active.length < 3) {
          return ok({
            ...nextState,
            phase: PHASES.GAME_OVER,
            winner: null,
            winReason: 'Not enough players remaining to continue.',
          });
        }
        if (active.every((p) => p.ready)) {
          nextState = {
            ...nextState,
            phase: PHASES.CLUES,
            turnOrder: nextState.turnOrder.filter((id) => id !== targetId),
            currentTurnIndex: 0,
          };
        } else {
          nextState = {
            ...nextState,
            turnOrder: nextState.turnOrder.filter((id) => id !== targetId),
          };
        }
        return ok(nextState);
      }

      const winEval = evaluateWinCondition(
        nextState.players,
        nextState.secretAssignments.rolesByPlayerId
      );
      if (winEval.gameOver) {
        return ok({
          ...nextState,
          phase: PHASES.GAME_OVER,
          winner: winEval.winner,
          winReason: winEval.winReason,
        });
      }
      if (
        winEval.triggerMrWhiteShowdown &&
        state.phase !== PHASES.MR_WHITE_GUESS &&
        state.phase !== PHASES.ELIMINATION_RESULT
      ) {
        const aliveMrWhite = getAlivePlayers(nextState).find(
          (p) => nextState.secretAssignments.rolesByPlayerId[p.id] === ROLES.MR_WHITE
        );
        if (aliveMrWhite) {
          return ok({
            ...nextState,
            phase: PHASES.MR_WHITE_GUESS,
            mrWhiteGuessPlayerId: aliveMrWhite.id,
            mrWhiteShowdown: true,
            votesByVoterId: {},
            tieCandidates: [],
          });
        }
      }

      if (state.phase === PHASES.CLUES) {
        const removedIdx = state.turnOrder.indexOf(targetId);
        const nextTurnOrder = state.turnOrder.filter((id) => id !== targetId);
        let nextIndex = state.currentTurnIndex;
        if (removedIdx !== -1 && removedIdx < state.currentTurnIndex) {
          nextIndex = Math.max(0, nextIndex - 1);
        }
        if (nextIndex >= nextTurnOrder.length) {
          return ok({
            ...nextState,
            turnOrder: nextTurnOrder,
            currentTurnIndex: 0,
            phase: PHASES.DISCUSSION_VOTE,
            votesByVoterId: {},
            tieCandidates: [],
          });
        }
        return ok({
          ...nextState,
          turnOrder: nextTurnOrder,
          currentTurnIndex: nextIndex,
        });
      }

      if (
        state.phase === PHASES.DISCUSSION_VOTE ||
        state.phase === PHASES.TIE_REVOTE
      ) {
        const nextVotes = { ...state.votesByVoterId };
        delete nextVotes[targetId];
        for (const [voterId, votedFor] of Object.entries(nextVotes)) {
          if (votedFor === targetId) {
            delete nextVotes[voterId];
          }
        }
        const nextTieCandidates = state.tieCandidates.filter(
          (id) => id !== targetId
        );
        nextState = {
          ...nextState,
          votesByVoterId: nextVotes,
          tieCandidates: nextTieCandidates,
        };

        const aliveIds = getAlivePlayers(nextState).map((p) => p.id);
        if (
          state.phase === PHASES.TIE_REVOTE &&
          nextTieCandidates.length === 1
        ) {
          const singleCandidate = nextTieCandidates[0];
          const candPlayer = findPlayer(nextState, singleCandidate);
          const candRole =
            nextState.secretAssignments.rolesByPlayerId[singleCandidate];
          return ok({
            ...nextState,
            phase: PHASES.ELIMINATION_RESULT,
            players: nextState.players.map((p) =>
              p.id === singleCandidate ? { ...p, isAlive: false } : p
            ),
            votesByVoterId: {},
            tieCandidates: [],
            lastEliminated: {
              playerId: singleCandidate,
              name: candPlayer.name,
              role: candRole,
              round: nextState.round,
              wasTieBreak: true,
              noElimination: false,
              voteCounts: {},
            },
          });
        }

        if (
          aliveIds.length > 0 &&
          Object.keys(nextVotes).length >= aliveIds.length
        ) {
          const eligibleTargets =
            state.phase === PHASES.TIE_REVOTE ? nextTieCandidates : aliveIds;
          return ok(resolveCompletedVote(nextState, nextVotes, eligibleTargets, rng));
        }

        return ok(nextState);
      }

      if (
        state.phase === PHASES.MR_WHITE_GUESS &&
        state.mrWhiteGuessPlayerId === targetId
      ) {
        return ok(advanceAfterRoundResolution(nextState, rng));
      }

      return ok(nextState);
    }

    case 'ADD_CUSTOM_PAIR': {
      if (state.phase !== PHASES.LOBBY) {
        return fail('Custom word pairs can only be added in the lobby.');
      }
      if (!actor) {
        return fail('Only room players can add custom word pairs.');
      }

      const check = validateWordPair(payload.wordA, payload.wordB);
      if (!check.ok) return fail(check.error);

      const seq = state.nextCustomPairSeq || 1;
      const pair = {
        id: `custom-${seq}`,
        category: 'Custom',
        wordA: check.wordA,
        wordB: check.wordB,
        submittedBy: actorId,
        savedToServer: false,
      };

      return ok({
        ...state,
        customPairs: [...state.customPairs, pair],
        nextCustomPairSeq: seq + 1,
      });
    }

    case 'REMOVE_CUSTOM_PAIR': {
      if (state.phase !== PHASES.LOBBY) {
        return fail('Custom word pairs can only be removed in the lobby.');
      }
      if (!actor) return fail('Player not found.');

      const pair = state.customPairs.find((p) => p.id === payload.pairId);
      if (!pair) return fail('Custom word pair not found.');
      if (!actor.isHost && pair.submittedBy !== actorId) {
        return fail('Only the host or the submitter can remove this pair.');
      }

      return ok({
        ...state,
        customPairs: state.customPairs.filter((p) => p.id !== payload.pairId),
      });
    }

    case 'UPDATE_SETTINGS': {
      if (state.phase !== PHASES.LOBBY) {
        return fail('Settings can only be changed in the lobby.');
      }
      if (!actor?.isHost) {
        return fail('Only the host can update game settings.');
      }

      const nextSettings = { ...state.settings };
      if (payload.spyCount !== undefined) {
        const count = Number(payload.spyCount);
        if (!Number.isInteger(count) || count < 0 || count > 5) {
          return fail('Invalid spy count.');
        }
        nextSettings.spyCount = count;
      }
      if (payload.mrWhiteEnabled !== undefined) {
        nextSettings.mrWhiteEnabled = Boolean(payload.mrWhiteEnabled);
      }
      if (payload.spyKnowsRole !== undefined) {
        nextSettings.spyKnowsRole = Boolean(payload.spyKnowsRole);
      }
      if (payload.saveCustomPairsOnEnd !== undefined) {
        nextSettings.saveCustomPairsOnEnd = Boolean(payload.saveCustomPairsOnEnd);
      }
      if (payload.clueMode !== undefined) {
        if (!Object.values(CLUE_MODES).includes(payload.clueMode)) {
          return fail('Invalid clue mode.');
        }
        nextSettings.clueMode = payload.clueMode;
      }
      if (payload.category !== undefined) {
        nextSettings.category = String(payload.category).trim() || 'all';
      }
      if (payload.allowSelfVote !== undefined) {
        nextSettings.allowSelfVote = Boolean(payload.allowSelfVote);
      }
      if (payload.preferNonSubmitterCustomPairs !== undefined) {
        nextSettings.preferNonSubmitterCustomPairs = Boolean(
          payload.preferNonSubmitterCustomPairs
        );
      }

      return ok({ ...state, settings: nextSettings });
    }

    case 'START_GAME': {
      if (state.phase !== PHASES.LOBBY) {
        return fail('Game has already started.');
      }
      if (!actor?.isHost) {
        return fail('Only the host can start the game.');
      }

      const activePlayers = getActivePlayers(state);
      const dist = validateRoleDistribution(
        activePlayers.length,
        state.settings.spyCount,
        state.settings.mrWhiteEnabled
      );
      if (!dist.ok) {
        return fail(dist.error);
      }

      const activePlayerIds = activePlayers.map((p) => p.id);
      const pairResult = pickWordPair(
        state.settings.category,
        state.usedPairIds,
        state.customPairs,
        {
          rng,
          activePlayerIds,
          preferNonSubmitter: state.settings.preferNonSubmitterCustomPairs,
          communityPairs: state.communityPairs || [],
        }
      );
      if (!pairResult.ok) {
        return fail(pairResult.error);
      }

      const dealt = assignRolesAndTurnOrder(
        activePlayerIds,
        state.settings,
        pairResult.pair,
        rng
      );

      const nextPlayers = state.players.map((p) => ({
        ...p,
        isAlive: true,
        ready: false,
        isSpectator: false,
      }));

      return ok({
        ...state,
        phase: PHASES.DEAL_WORDS,
        round: 1,
        players: nextPlayers,
        usedPairIds: pairResult.nextUsedPairIds,
        secretAssignments: {
          pairId: pairResult.pair.id,
          wordCategory: pairResult.pair.category,
          civilianWord: dealt.civilianWord,
          spyWord: dealt.spyWord,
          rolesByPlayerId: dealt.rolesByPlayerId,
          wordsByPlayerId: dealt.wordsByPlayerId,
        },
        turnOrder: dealt.turnOrder,
        currentTurnIndex: 0,
        clues: [],
        votesByVoterId: {},
        tieCandidates: [],
        lastEliminated: null,
        mrWhiteGuessPlayerId: null,
        mrWhiteShowdown: false,
        winner: null,
        winReason: null,
      });
    }

    case 'PLAYER_READY': {
      if (state.phase !== PHASES.DEAL_WORDS) {
        return fail('Players can only mark ready during word dealing.');
      }
      if (!actor || actor.isSpectator) {
        return fail('Only active players can mark ready.');
      }

      const nextPlayers = state.players.map((p) =>
        p.id === actorId ? { ...p, ready: true } : p
      );
      const allReady = nextPlayers
        .filter((p) => !p.isSpectator)
        .every((p) => p.ready);

      return ok({
        ...state,
        players: nextPlayers,
        phase: allReady ? PHASES.CLUES : PHASES.DEAL_WORDS,
      });
    }

    case 'SUBMIT_CLUE': {
      if (state.phase !== PHASES.CLUES) {
        return fail('Clues can only be submitted during the Clues phase.');
      }
      if (state.settings.clueMode === CLUE_MODES.VOICE) {
        return fail('Text clues are disabled in Voice-only mode.');
      }
      const currentPlayerId = state.turnOrder[state.currentTurnIndex];
      if (actorId !== currentPlayerId) {
        return fail('It is not your turn to give a clue.');
      }

      const text = String(payload.text ?? '').trim();
      if (!text) {
        return fail('Clue cannot be empty.');
      }
      if (text.length > 140) {
        return fail('Clue must be 140 characters or fewer.');
      }

      const secretWord = state.secretAssignments.wordsByPlayerId[actorId] ?? null;
      if (clueContainsSecretWord(text, secretWord)) {
        return fail('Clue cannot contain your secret word!');
      }

      const nextClues = [
        ...state.clues,
        {
          round: state.round,
          playerId: actorId,
          text,
          isSpoken: false,
        },
      ];

      const nextIndex = state.currentTurnIndex + 1;
      const finishedClues = nextIndex >= state.turnOrder.length;

      return ok({
        ...state,
        clues: nextClues,
        currentTurnIndex: finishedClues ? 0 : nextIndex,
        phase: finishedClues ? PHASES.DISCUSSION_VOTE : PHASES.CLUES,
        votesByVoterId: finishedClues ? {} : state.votesByVoterId,
        tieCandidates: finishedClues ? [] : state.tieCandidates,
      });
    }

    case 'END_SPOKEN_TURN': {
      if (state.phase !== PHASES.CLUES) {
        return fail('Turns can only be ended during the Clues phase.');
      }
      const currentPlayerId = state.turnOrder[state.currentTurnIndex];
      const isTurnOwner = actorId === currentPlayerId;
      const isHostForceSkip = Boolean(actor?.isHost) && !isTurnOwner;

      if (!isTurnOwner && !isHostForceSkip) {
        return fail('Only the active player or the host can end this turn.');
      }
      if (isTurnOwner && state.settings.clueMode === CLUE_MODES.TEXT) {
        return fail('Spoken turns are disabled in Text-only clue mode.');
      }

      /* [Previous Step 1 code — replaced in Step 5 to save spoken clue transcript text]
      const nextClues = [
        ...state.clues,
        {
          round: state.round,
          playerId: currentPlayerId,
          text: isHostForceSkip ? '(Turn skipped by host)' : '(Spoken clue)',
          isSpoken: true,
        },
      ];
      */

      // [Step 5 — Spoken Clue Text Capture] Save spoken clue transcript during CLUES so players can reference it in DISCUSSION_VOTE
      const transcript = isHostForceSkip
        ? ''
        : String(payload.transcript ?? '').trim().slice(0, 140);

      if (!isHostForceSkip && transcript) {
        const secretWord = state.secretAssignments.wordsByPlayerId[currentPlayerId] ?? null;
        if (clueContainsSecretWord(transcript, secretWord)) {
          return fail('Spoken clue cannot contain your secret word!');
        }
      }

      const nextClues = [
        ...state.clues,
        {
          round: state.round,
          playerId: currentPlayerId,
          text: isHostForceSkip
            ? '(Turn skipped by host)'
            : transcript || '(Spoken clue)',
          isSpoken: true,
        },
      ];

      const nextIndex = state.currentTurnIndex + 1;
      const finishedClues = nextIndex >= state.turnOrder.length;

      return ok({
        ...state,
        clues: nextClues,
        currentTurnIndex: finishedClues ? 0 : nextIndex,
        phase: finishedClues ? PHASES.DISCUSSION_VOTE : PHASES.CLUES,
        votesByVoterId: finishedClues ? {} : state.votesByVoterId,
        tieCandidates: finishedClues ? [] : state.tieCandidates,
      });
    }

    case 'CAST_VOTE': {
      if (
        state.phase !== PHASES.DISCUSSION_VOTE &&
        state.phase !== PHASES.TIE_REVOTE
      ) {
        return fail('Voting is not open right now.');
      }
      if (!actor || !actor.isAlive || actor.isSpectator) {
        return fail('Only alive players can vote.');
      }
      if (state.votesByVoterId[actorId]) {
        return fail('You have already cast your vote this round.');
      }

      const targetId = payload.targetId;
      const target = findPlayer(state, targetId);
      if (!target || !target.isAlive || target.isSpectator) {
        return fail('Vote target must be an alive player.');
      }
      if (!state.settings.allowSelfVote && targetId === actorId) {
        return fail('Self-voting is disabled.');
      }
      if (
        state.phase === PHASES.TIE_REVOTE &&
        !state.tieCandidates.includes(targetId)
      ) {
        return fail('You must vote for one of the tied candidates.');
      }

      const nextVotes = {
        ...state.votesByVoterId,
        [actorId]: targetId,
      };

      const aliveIds = getAlivePlayers(state).map((p) => p.id);
      if (Object.keys(nextVotes).length < aliveIds.length) {
        return ok({
          ...state,
          votesByVoterId: nextVotes,
        });
      }

      const eligibleTargetIds =
        state.phase === PHASES.TIE_REVOTE ? state.tieCandidates : aliveIds;

      return ok(resolveCompletedVote(state, nextVotes, eligibleTargetIds, rng));
    }

    case 'CONTINUE_ROUND': {
      if (state.phase !== PHASES.ELIMINATION_RESULT) {
        return fail('Not in elimination result phase.');
      }
      if (!actor?.isHost) {
        return fail('Only the host can continue to the next step.');
      }

      if (state.lastEliminated?.role === ROLES.MR_WHITE) {
        return ok({
          ...state,
          phase: PHASES.MR_WHITE_GUESS,
          mrWhiteGuessPlayerId: state.lastEliminated.playerId,
          mrWhiteShowdown: false,
        });
      }

      return ok(advanceAfterRoundResolution(state, rng));
    }

    case 'SUBMIT_MR_WHITE_GUESS': {
      if (state.phase !== PHASES.MR_WHITE_GUESS) {
        return fail('Not in Mr. White guess phase.');
      }
      if (actorId !== state.mrWhiteGuessPlayerId) {
        return fail('Only the designated Mr. White player can submit a guess.');
      }

      const guess = normalizeGuess(payload.guess);
      if (!guess) {
        return fail('Please enter a word guess.');
      }

      const civilianWord = state.secretAssignments.civilianWord;
      if (guess === normalizeGuess(civilianWord)) {
        return ok({
          ...state,
          phase: PHASES.GAME_OVER,
          winner: WINNERS.MR_WHITE,
          winReason: `${actor.name} (Mr. White) guessed the Civilian word "${civilianWord}"!`,
          mrWhiteGuessPlayerId: null,
          mrWhiteShowdown: false,
        });
      }

      if (state.mrWhiteShowdown) {
        return ok({
          ...state,
          phase: PHASES.GAME_OVER,
          winner: WINNERS.CIVILIANS,
          winReason: `${actor.name} (Mr. White) missed the final guess — Civilians win!`,
          mrWhiteGuessPlayerId: null,
          mrWhiteShowdown: false,
        });
      }

      return ok(advanceAfterRoundResolution(state, rng));
    }

    case 'PLAY_AGAIN': {
      if (state.phase !== PHASES.GAME_OVER) {
        return fail('Play Again is only available after Game Over.');
      }
      if (!actor?.isHost) {
        return fail('Only the host can reset the room to Lobby.');
      }

      return ok({
        ...state,
        phase: PHASES.LOBBY,
        round: 0,
        players: state.players.map((p) => ({
          ...p,
          isAlive: true,
          ready: false,
          isSpectator: false,
        })),
        secretAssignments: null,
        turnOrder: [],
        currentTurnIndex: 0,
        clues: [],
        votesByVoterId: {},
        tieCandidates: [],
        lastEliminated: null,
        mrWhiteGuessPlayerId: null,
        mrWhiteShowdown: false,
        winner: null,
        winReason: null,
      });
    }

    case 'SET_COMMUNITY_PAIRS': {
      if (!actor?.isHost) {
        return fail('Only the host can sync server word bank state.');
      }
      const nextPairs = Array.isArray(payload.pairs) ? payload.pairs : state.communityPairs;
      const nextCount =
        typeof payload.count === 'number' ? payload.count : nextPairs.length;
      return ok({
        ...state,
        communityPairs: nextPairs,
        communityWordCount: nextCount,
      });
    }

    case 'MARK_CUSTOM_PAIRS_SAVED': {
      if (!actor?.isHost) {
        return fail('Only the host can mark custom pairs as saved.');
      }
      const savedIds = new Set(Array.isArray(payload.pairIds) ? payload.pairIds : []);
      const nextCustom = state.customPairs.map((p) =>
        savedIds.has(p.id) ? { ...p, savedToServer: true } : p
      );
      return ok({
        ...state,
        customPairs: nextCustom,
        ...(typeof payload.communityWordCount === 'number'
          ? { communityWordCount: payload.communityWordCount }
          : {}),
        ...(Array.isArray(payload.communityPairs)
          ? { communityPairs: payload.communityPairs }
          : {}),
      });
    }

    default:
      return fail(`Unknown action type: ${action.type}`);
  }
}
