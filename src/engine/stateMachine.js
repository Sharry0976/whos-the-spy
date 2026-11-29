/**
 * [Step 1 — Pure Game Engine: State Machine & Fairness Rules]
 * Pure state-machine rules: role dealing, Fisher-Yates shuffling, turn-order
 * protection, clue validation, vote tallying, and win condition evaluation.
 *
 * Zero DOM or network dependencies.
 */

export const PHASES = Object.freeze({
  LOBBY: 'LOBBY',
  DEAL_WORDS: 'DEAL_WORDS',
  CLUES: 'CLUES',
  DISCUSSION_VOTE: 'DISCUSSION_VOTE',
  TIE_REVOTE: 'TIE_REVOTE',
  ELIMINATION_RESULT: 'ELIMINATION_RESULT',
  MR_WHITE_GUESS: 'MR_WHITE_GUESS',
  GAME_OVER: 'GAME_OVER',
});

export const ROLES = Object.freeze({
  CIVILIAN: 'CIVILIAN',
  SPY: 'SPY',
  MR_WHITE: 'MR_WHITE',
});

export const WINNERS = Object.freeze({
  CIVILIANS: 'CIVILIANS',
  SPIES: 'SPIES',
  MR_WHITE: 'MR_WHITE',
});

export const CLUE_MODES = Object.freeze({
  TEXT: 'text',
  VOICE: 'voice',
  BOTH: 'both',
});

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 12;

/**
 * Non-mutating Fisher-Yates shuffle.
 * @template T
 * @param {Array<T>} items
 * @param {Function} [rng=Math.random]
 * @returns {Array<T>}
 */
export function shuffleArray(items, rng = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Recommended default role counts for a given player count.
 * @param {number} playerCount
 * @returns {{ spyCount: number, mrWhiteEnabled: boolean }}
 */
export function getRecommendedRoleConfig(playerCount) {
  if (playerCount >= 9) {
    return { spyCount: 2, mrWhiteEnabled: true };
  }
  if (playerCount >= 6) {
    return { spyCount: 2, mrWhiteEnabled: false };
  }
  if (playerCount >= 4) {
    return { spyCount: 1, mrWhiteEnabled: false };
  }
  return { spyCount: 1, mrWhiteEnabled: false };
}

/**
 * Validates role counts against game balance rules:
 * - 3 to 12 players
 * - Mr. White is disallowed at 3 players
 * - At least 1 Spy or Mr. White
 * - Civilians must strictly outnumber non-Civilians at game start
 *
 * @param {number} playerCount
 * @param {number} spyCount
 * @param {boolean} mrWhiteEnabled
 * @returns {{ ok: boolean, civilianCount?: number, spyCount?: number, mrWhiteCount?: number, error?: string }}
 */
export function validateRoleDistribution(playerCount, spyCount, mrWhiteEnabled) {
  if (!Number.isInteger(playerCount) || playerCount < MIN_PLAYERS) {
    return { ok: false, error: `At least ${MIN_PLAYERS} players are required to start.` };
  }
  if (playerCount > MAX_PLAYERS) {
    return { ok: false, error: `Maximum ${MAX_PLAYERS} players allowed.` };
  }
  if (!Number.isInteger(spyCount) || spyCount < 0) {
    return { ok: false, error: 'Spy count must be 0 or greater.' };
  }
  if (playerCount === MIN_PLAYERS && mrWhiteEnabled) {
    return { ok: false, error: 'Mr. White is disallowed in 3-player games.' };
  }

  const mrWhiteCount = mrWhiteEnabled ? 1 : 0;
  const nonCivilians = spyCount + mrWhiteCount;
  if (nonCivilians < 1) {
    return { ok: false, error: 'At least 1 Spy or Mr. White is required.' };
  }

  const civilianCount = playerCount - nonCivilians;
  if (civilianCount <= nonCivilians) {
    return {
      ok: false,
      error: `Civilians (${civilianCount}) must strictly outnumber Spies + Mr. White (${nonCivilians}).`,
    };
  }

  return { ok: true, civilianCount, spyCount, mrWhiteCount };
}

/**
 * Assigns hidden words, roles, and Round 1 turn order with fairness protections:
 * 1. Randomizes wordA vs wordB orientation so memorizing the word bank doesn't leak roles.
 * 2. Shuffles roles via Fisher-Yates.
 * 3. Protects Mr. White from going first in Round 1 when non-Mr.-White players exist.
 *
 * @param {Array<string>} activePlayerIds
 * @param {{ spyCount: number, mrWhiteEnabled: boolean }} settings
 * @param {{ id: string, category: string, wordA: string, wordB: string }} wordPair
 * @param {Function} [rng=Math.random]
 */
export function assignRolesAndTurnOrder(
  activePlayerIds,
  settings,
  wordPair,
  rng = Math.random
) {
  const dist = validateRoleDistribution(
    activePlayerIds.length,
    settings.spyCount,
    settings.mrWhiteEnabled
  );
  if (!dist.ok) {
    throw new Error(dist.error);
  }

  // Randomize orientation of wordA vs wordB
  const flipOrientation = rng() < 0.5;
  const civilianWord = flipOrientation ? wordPair.wordA : wordPair.wordB;
  const spyWord = flipOrientation ? wordPair.wordB : wordPair.wordA;

  const rolePool = [
    ...Array(dist.civilianCount).fill(ROLES.CIVILIAN),
    ...Array(dist.spyCount).fill(ROLES.SPY),
    ...Array(dist.mrWhiteCount).fill(ROLES.MR_WHITE),
  ];

  const shuffledRoles = shuffleArray(rolePool, rng);
  const rolesByPlayerId = {};
  const wordsByPlayerId = {};

  activePlayerIds.forEach((playerId, idx) => {
    const role = shuffledRoles[idx];
    rolesByPlayerId[playerId] = role;
    if (role === ROLES.CIVILIAN) {
      wordsByPlayerId[playerId] = civilianWord;
    } else if (role === ROLES.SPY) {
      wordsByPlayerId[playerId] = spyWord;
    } else {
      wordsByPlayerId[playerId] = null;
    }
  });

  // Shuffle Round 1 turn order, then avoid placing Mr. White first
  const turnOrder = shuffleArray(activePlayerIds, rng);
  if (turnOrder.length > 1 && rolesByPlayerId[turnOrder[0]] === ROLES.MR_WHITE) {
    const nonMrWhiteIndices = [];
    for (let i = 1; i < turnOrder.length; i++) {
      if (rolesByPlayerId[turnOrder[i]] !== ROLES.MR_WHITE) {
        nonMrWhiteIndices.push(i);
      }
    }
    if (nonMrWhiteIndices.length > 0) {
      const swapIdx = nonMrWhiteIndices[Math.floor(rng() * nonMrWhiteIndices.length)];
      [turnOrder[0], turnOrder[swapIdx]] = [turnOrder[swapIdx], turnOrder[0]];
    }
  }

  return {
    civilianWord,
    spyWord,
    rolesByPlayerId,
    wordsByPlayerId,
    turnOrder,
  };
}

/**
 * Generates shuffled turn order for subsequent clue rounds.
 * @param {Array<string>} alivePlayerIds
 * @param {Function} [rng=Math.random]
 * @returns {Array<string>}
 */
export function buildRoundTurnOrder(alivePlayerIds, rng = Math.random) {
  return shuffleArray(alivePlayerIds, rng);
}

/**
 * Checks if a submitted text clue accidentally leaks the player's exact secret word.
 * Case-insensitive substring guard.
 *
 * @param {string} clueText
 * @param {string | null} secretWord
 * @returns {boolean}
 */
export function clueContainsSecretWord(clueText, secretWord) {
  if (!secretWord) return false;
  const normalizedClue = String(clueText ?? '').trim().toLowerCase();
  const normalizedSecret = String(secretWord).trim().toLowerCase();
  if (!normalizedSecret) return false;
  return normalizedClue.includes(normalizedSecret);
}

/**
 * Normalizes a Mr. White guess for exact word comparison.
 * @param {string} guess
 * @returns {string}
 */
export function normalizeGuess(guess) {
  return String(guess ?? '').trim().toLowerCase();
}

/**
 * Tallies secret ballots and identifies either a single elimination or a tie.
 *
 * @param {Record<string, string>} votesByVoterId
 * @param {Array<string>} eligibleTargetIds
 * @returns {{ counts: Record<string, number>, topCandidates: Array<string>, isTie: boolean, eliminatedId: string | null }}
 */
export function tallyVotes(votesByVoterId, eligibleTargetIds) {
  const counts = {};
  for (const id of eligibleTargetIds) {
    counts[id] = 0;
  }

  const eligibleSet = new Set(eligibleTargetIds);
  for (const targetId of Object.values(votesByVoterId)) {
    if (eligibleSet.has(targetId)) {
      counts[targetId] += 1;
    }
  }

  let maxVotes = -1;
  let topCandidates = [];

  for (const targetId of eligibleTargetIds) {
    const count = counts[targetId];
    if (count > maxVotes) {
      maxVotes = count;
      topCandidates = [targetId];
    } else if (count === maxVotes) {
      topCandidates.push(targetId);
    }
  }

  const isTie = topCandidates.length > 1;
  return {
    counts,
    topCandidates,
    isTie,
    eliminatedId: !isTie && topCandidates.length === 1 ? topCandidates[0] : null,
  };
}

/**
 * Evaluates end-of-round win conditions and the 1v1 Civilian-vs-Mr.White showdown edge case.
 *
 * @param {Array<{ id: string, isAlive: boolean, isSpectator?: boolean }>} players
 * @param {Record<string, string>} rolesByPlayerId
 * @returns {{
 *   gameOver: boolean,
 *   winner: string | null,
 *   winReason: string | null,
 *   triggerMrWhiteShowdown: boolean,
 *   counts: { aliveCivilians: number, aliveSpies: number, aliveMrWhite: number }
 * }}
 */
export function evaluateWinCondition(players, rolesByPlayerId) {
  let aliveCivilians = 0;
  let aliveSpies = 0;
  let aliveMrWhite = 0;

  for (const player of players) {
    if (!player.isAlive || player.isSpectator) continue;
    const role = rolesByPlayerId[player.id];
    if (role === ROLES.CIVILIAN) aliveCivilians += 1;
    else if (role === ROLES.SPY) aliveSpies += 1;
    else if (role === ROLES.MR_WHITE) aliveMrWhite += 1;
  }

  const counts = { aliveCivilians, aliveSpies, aliveMrWhite };

  if (aliveSpies === 0 && aliveMrWhite === 0) {
    return {
      gameOver: true,
      winner: WINNERS.CIVILIANS,
      winReason: 'All Spies and Mr. White have been eliminated!',
      triggerMrWhiteShowdown: false,
      counts,
    };
  }

  if (aliveSpies > 0 && aliveSpies >= aliveCivilians) {
    return {
      gameOver: true,
      winner: WINNERS.SPIES,
      winReason: 'Spies have reached parity with Civilians!',
      triggerMrWhiteShowdown: false,
      counts,
    };
  }

  if (aliveCivilians === 1 && aliveMrWhite === 1 && aliveSpies === 0) {
    return {
      gameOver: false,
      winner: null,
      winReason: null,
      triggerMrWhiteShowdown: true,
      counts,
    };
  }

  return {
    gameOver: false,
    winner: null,
    winReason: null,
    triggerMrWhiteShowdown: false,
    counts,
  };
}
