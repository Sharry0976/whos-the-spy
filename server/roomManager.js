/**
 * [Step 9 — Phase 2 Node.js + WebSocket Server: Room Manager]
 * Pure ES module managing multiple concurrent rooms using the exact same
 * src/engine/ modules created in Step 1.
 *
 * Zero Node-only imports here so roomManager.js can also be unit-tested
 * directly in the browser test suite (tests/ws.test.html).
 */

import { createInitialState, applyAction } from '../src/engine/gameEngine.js';
import { getViewForPlayer } from '../src/engine/projections.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateUniqueRoomCode(existingCodes) {
  for (let attempt = 0; attempt < 25; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
    }
    if (!existingCodes.has(code)) return code;
  }
  throw new Error('Unable to allocate unique room code.');
}

export function createRoomManager() {
  /** @type {Map<string, { state: object, createdAt: number, lastActivityAt: number }>} */
  const rooms = new Map();
  let msgSeq = 1;

  function touch(room) {
    room.lastActivityAt = Date.now();
  }

  return {
    getRoomCount() {
      return rooms.size;
    },

    getRoomState(roomCode) {
      return rooms.get(String(roomCode || '').toUpperCase())?.state || null;
    },

    createRoom({ playerName, playerId, sessionToken }) {
      const cleanName = String(playerName ?? '').trim();
      if (!cleanName) {
        return { ok: false, error: 'Please enter your name before creating a room.' };
      }

      const roomCode = generateUniqueRoomCode(rooms);
      const resolvedId = String(playerId ?? '').trim() || `p-${Date.now()}`;
      const state = createInitialState({
        roomCode,
        hostPlayer: {
          id: resolvedId,
          name: cleanName,
          sessionToken: sessionToken ?? null,
        },
      });

      const now = Date.now();
      rooms.set(roomCode, { state, createdAt: now, lastActivityAt: now });

      return {
        ok: true,
        roomCode,
        playerId: resolvedId,
        view: getViewForPlayer(state, resolvedId),
      };
    },

    joinRoom({ roomCode, playerName, playerId, sessionToken }) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const cleanName = String(playerName ?? '').trim();
      const room = rooms.get(cleanCode);

      if (!room) {
        return { ok: false, error: `Room "${cleanCode}" was not found.` };
      }

      const requestedId = String(playerId ?? '').trim() || `p-${Date.now()}`;
      const res = applyAction(room.state, requestedId, {
        type: 'JOIN_PLAYER',
        payload: {
          player: {
            id: requestedId,
            name: cleanName,
            sessionToken: sessionToken ?? null,
          },
        },
      });

      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      room.state = res.nextState;
      touch(room);

      const joinedPlayer = room.state.players.find(
        (p) =>
          p.id === requestedId ||
          (sessionToken && p.sessionToken && p.sessionToken === sessionToken)
      );
      const resolvedId = joinedPlayer.id;

      return {
        ok: true,
        roomCode: cleanCode,
        playerId: resolvedId,
        view: getViewForPlayer(room.state, resolvedId),
      };
    },

    applyRoomAction(roomCode, actorId, action) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (!room) {
        return { ok: false, error: 'Room no longer exists.' };
      }

      const res = applyAction(room.state, actorId, action);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      room.state = res.nextState;
      touch(room);
      return { ok: true, state: room.state };
    },

    setPlayerConnected(roomCode, playerId, connected) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (!room) return { ok: false };

      const host = room.state.players.find((p) => p.isHost);
      const actorId = host ? host.id : playerId;
      const res = applyAction(room.state, actorId, {
        type: 'SET_PLAYER_CONNECTED',
        payload: { playerId, connected: Boolean(connected) },
      });

      if (!res.ok) return { ok: false };
      room.state = res.nextState;
      touch(room);
      return { ok: true, state: room.state };
    },

    /**
     * Handles an explicit Leave action: removes non-host players, or promotes
     * the next connected player to Host if the Host leaves while others remain.
     */
    leaveRoom(roomCode, playerId) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (!room) return { ok: false, deleted: true };

      const leaving = room.state.players.find((p) => p.id === playerId);
      if (!leaving) return { ok: false, deleted: false };

      if (!leaving.isHost) {
        const host = room.state.players.find((p) => p.isHost);
        const res = applyAction(room.state, host ? host.id : playerId, {
          type: 'REMOVE_PLAYER',
          payload: { targetId: playerId },
        });
        if (res.ok) {
          room.state = res.nextState;
          touch(room);
        }
        return { ok: true, deleted: false };
      }

      // Host explicitly left: promote another player if any remain, else close room
      const remaining = room.state.players.filter((p) => p.id !== playerId);
      if (remaining.length === 0) {
        rooms.delete(cleanCode);
        return { ok: true, deleted: true };
      }

      const nextHost = remaining.find((p) => p.connected) || remaining[0];
      const promotedPlayers = room.state.players.map((p) => {
        if (p.id === nextHost.id) return { ...p, isHost: true };
        if (p.id === playerId) return { ...p, isHost: false };
        return p;
      });
      const nextStateBase = { ...room.state, players: promotedPlayers };
      const res = applyAction(nextStateBase, nextHost.id, {
        type: 'REMOVE_PLAYER',
        payload: { targetId: playerId },
      });
      room.state = res.ok
        ? res.nextState
        : { ...nextStateBase, players: promotedPlayers.filter((p) => p.id !== playerId) };
      touch(room);
      return { ok: true, deleted: false, newHostId: nextHost.id };
    },

    buildChatMessage(roomCode, senderId, rawText) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (!room) return null;

      const text = String(rawText ?? '').trim().slice(0, 300);
      if (!text) return null;

      const sender = room.state.players.find((p) => p.id === senderId);
      if (!sender) return null;

      touch(room);
      return {
        id: `msg-${msgSeq++}`,
        senderId,
        senderName: sender.name,
        text,
        timestamp: Date.now(),
      };
    },

    getPlayerViews(roomCode) {
      const cleanCode = String(roomCode ?? '').trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (!room) return [];

      return room.state.players.map((p) => ({
        playerId: p.id,
        view: getViewForPlayer(room.state, p.id),
      }));
    },

    cleanupInactiveRooms(maxIdleMs = 2 * 60 * 60 * 1000) {
      const now = Date.now();
      let removed = 0;
      for (const [code, room] of rooms.entries()) {
        const anyConnected = room.state.players.some((p) => p.connected);
        if (!anyConnected && now - room.lastActivityAt > maxIdleMs) {
          rooms.delete(code);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
