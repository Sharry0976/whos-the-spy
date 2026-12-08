/**
 * [Step 3 — Core Gameplay UI & Webchat]
 * Centralized modal & notice manager:
 * - Rules modal ("How to Play")
 * - Mr. White Final Guess modal prompt
 * - Host disconnected / reconnect notice modal
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function closeModal(modalRoot) {
  modalRoot.hidden = true;
  modalRoot.innerHTML = '';
}

export function showRulesModal(modalRoot) {
  modalRoot.hidden = false;
  modalRoot.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="How to Play">
      <div class="card-head">
        <h2>How to Play Who's the Spy</h2>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-close-rules">Close</button>
      </div>
      <ul class="rules-list">
        <li><strong>Civilians</strong> all share the same secret word (e.g., <em>Coffee</em>).</li>
        <li><strong>Spies</strong> get a closely related word (e.g., <em>Tea</em>) — nobody knows their role at the start! (Unless the Host enables optional <em>Spies know they are Spies</em> mode, where only Spies see their role.)</li>
        <li><strong>Mr. White (optional)</strong> gets <em>no word</em> and must bluff from everyone else's clues.</li>
        <li><strong>Clues &amp; Discussion:</strong> Alive players give 1 subtle clue per round (by text or voice), then discuss and cast 1 secret ballot.</li>
        <li><strong>Ties:</strong> Tied players face a revote. A second tie skips elimination for that round.</li>
        <li><strong>Winning:</strong> Civilians win by voting out all Spies &amp; Mr. White. Spies win when they equal or outnumber Civilians. An eliminated Mr. White gets 1 guess at the Civilian word to steal a solo win!</li>
      </ul>
    </div>
  `;
  modalRoot.querySelector('#btn-close-rules').addEventListener('click', () => closeModal(modalRoot));
}

export function showMrWhiteGuessModal(modalRoot, { isShowdown = false, onSubmit }) {
  modalRoot.hidden = false;
  modalRoot.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="Mr. White Final Guess">
      <div class="card-head">
        <h2>${isShowdown ? 'Final 1v1 Showdown!' : 'You Were Voted Out — Mr. White!'}</h2>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-close-mw">Minimize</button>
      </div>
      <p class="muted">
        You have <strong>one shot</strong> to guess the Civilians' exact secret word and steal the win!
      </p>
      <form id="form-mw-modal" class="stack-sm">
        <input
          id="input-mw-modal-guess"
          type="text"
          maxlength="40"
          placeholder="Type the Civilians' word..."
          autocomplete="off"
          required
        />
        <button type="submit" class="btn btn-primary btn-full">Submit Final Guess</button>
      </form>
    </div>
  `;

  modalRoot.querySelector('#btn-close-mw').addEventListener('click', () => closeModal(modalRoot));
  modalRoot.querySelector('#form-mw-modal').addEventListener('submit', (e) => {
    e.preventDefault();
    const guess = modalRoot.querySelector('#input-mw-modal-guess').value;
    closeModal(modalRoot);
    onSubmit?.(guess);
  });
}

export function showNoticeModal(modalRoot, { title, message, buttonLabel = 'Return Home', onConfirm }) {
  modalRoot.hidden = false;
  modalRoot.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true">
      <h2>${escapeHtml(title)}</h2>
      <p class="muted">${escapeHtml(message)}</p>
      <button type="button" class="btn btn-primary btn-full" id="btn-notice-ok">${escapeHtml(buttonLabel)}</button>
    </div>
  `;
  modalRoot.querySelector('#btn-notice-ok').addEventListener('click', () => {
    closeModal(modalRoot);
    onConfirm?.();
  });
}
