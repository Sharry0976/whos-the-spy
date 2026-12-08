/**
 * [Step 1 — Pure Game Engine: Per-Player Security Projection]
 * Per-player state projection (Security Boundary).
 *
 * Never send raw GameState over the network. Before sending updates,
 * the Host (Phase 1) or Server (Phase 2) calls getViewForPlayer(state, playerId)
 * so each client receives only shared publicState plus their own privateState.
 */

import { PHASES, ROLES } from './stateMachine.js';

/**
 * Projects raw internal GameState into a safe per-player payload.
 *
 * @param {object} state
 * @param {string} playerId
 * @returns {{ publicState: object, privateState: object }}
 */
export function getViewForPlayer(state, playerId) {
  const secrets = state.secretAssignments;
  const alivePlayers = state.players.filter((p) => p.isAlive && !p.isSpectator);
  const votedPlayerIds = Object.keys(state.votesByVoterId || {});

  const publicState = {
    roomCode: state.roomCode,
    phase: state.phase,
    round: state.round,
    settings: { ...state.settings },
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: Boolean(p.isHost),
      isAlive: Boolean(p.isAlive),
      connected: Boolean(p.connected),
      ready: Boolean(p.ready),
      isSpectator: Boolean(p.isSpectator),
    })),
    customWordCount: (state.customPairs || []).length,
    communityWordCount: Math.max(
      state.communityWordCount || 0,
      (state.communityPairs || []).length
    ),
    turnOrder: [...state.turnOrder],
    currentTurnIndex: state.currentTurnIndex,
    clues: state.clues.map((c) => ({ ...c })),
    voteProgress: {
      votedPlayerIds,
      requiredCount: alivePlayers.length,
    },
    tieCandidates: [...state.tieCandidates],
    lastEliminated: state.lastEliminated ? { ...state.lastEliminated } : null,
    mrWhiteGuessPlayerId: state.mrWhiteGuessPlayerId ?? null,
    winner: state.winner ?? null,
    winReason: state.winReason ?? null,
  };

  const myRole = secrets?.rolesByPlayerId?.[playerId] ?? null;
  const isInActiveRound =
    state.phase !== PHASES.LOBBY &&
    myRole !== null;

  const isGameOver = state.phase === PHASES.GAME_OVER;

  const privateState = {
    playerId,
    isMrWhite: isInActiveRound && myRole === ROLES.MR_WHITE,
    isSpy:
      Boolean(state.settings?.spyKnowsRole) &&
      isInActiveRound &&
      myRole === ROLES.SPY,
    word: isInActiveRound ? secrets.wordsByPlayerId[playerId] ?? null : null,
    myVoteTargetId: state.votesByVoterId?.[playerId] ?? null,
    myCustomPairs: (state.customPairs || [])
      .filter((pair) => pair.submittedBy === playerId)
      .map((pair) => ({
        id: pair.id,
        category: pair.category,
        wordA: pair.wordA,
        wordB: pair.wordB,
      })),
    revealedRoles:
      isGameOver && secrets
        ? {
            civilianWord: secrets.civilianWord,
            spyWord: secrets.spyWord,
            wordCategory: secrets.wordCategory,
            rolesByPlayerId: { ...secrets.rolesByPlayerId },
          }
        : null,
  };

  return { publicState, privateState };
}
