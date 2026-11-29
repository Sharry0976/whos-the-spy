/**
 * [Step 3 — Core Gameplay UI & Webchat]
 * Persistent real-time Webchat panel.
 *
 * Designed as a stateful controller so incoming GAME_STATE updates do NOT wipe
 * what the user is currently typing in the chat input box.
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function createChatPanel({ onSendChat }) {
  let messages = [];
  let myPlayerId = null;
  let containerEl = null;
  let mounted = false;

  function renderMessagesList() {
    if (!containerEl) return;
    const listEl = containerEl.querySelector('#chat-messages-list');
    if (!listEl) return;

    if (messages.length === 0) {
      listEl.innerHTML =
        '<div class="chat-empty muted small">No messages yet. Discuss clues or say hello!</div>';
      return;
    }

    listEl.innerHTML = messages
      .map((msg) => {
        const isMine = msg.senderId === myPlayerId;
        return `
          <div class="chat-msg ${isMine ? 'is-mine' : ''}">
            <div class="chat-meta">
              <strong>${escapeHtml(msg.senderName)}</strong>
              <span>${escapeHtml(formatTime(msg.timestamp))}</span>
            </div>
            <div class="chat-text">${escapeHtml(msg.text)}</div>
          </div>
        `;
      })
      .join('');

    listEl.scrollTop = listEl.scrollHeight;
  }

  return {
    mount(container, playerId) {
      myPlayerId = playerId || myPlayerId;
      if (mounted && containerEl === container) return;
      containerEl = container;
      mounted = true;

      container.innerHTML = `
        <aside class="card chat-panel">
          <div class="card-head">
            <h3>Room Chat</h3>
            <span class="badge">Live Webchat</span>
          </div>
          <p class="muted small chat-tip">
            Tip: Don't type your secret word directly in chat!
          </p>
          <div id="chat-messages-list" class="chat-messages" aria-live="polite"></div>
          <form id="form-chat-send" class="chat-form">
            <input
              id="input-chat-text"
              type="text"
              maxlength="300"
              placeholder="Write a message..."
              autocomplete="off"
            />
            <button type="submit" class="btn btn-secondary btn-sm">Send</button>
          </form>
        </aside>
      `;

      container.querySelector('#form-chat-send').addEventListener('submit', (e) => {
        e.preventDefault();
        const input = container.querySelector('#input-chat-text');
        const text = input.value.trim();
        if (!text) return;
        onSendChat?.(text);
        input.value = '';
        input.focus();
      });

      renderMessagesList();
    },

    setPlayerId(playerId) {
      myPlayerId = playerId;
    },

    addMessage(message) {
      messages.push(message);
      if (messages.length > 120) {
        messages = messages.slice(-120);
      }
      renderMessagesList();
    },

    clear() {
      messages = [];
      mounted = false;
      if (containerEl) {
        containerEl.innerHTML = '';
      }
    },
  };
}
