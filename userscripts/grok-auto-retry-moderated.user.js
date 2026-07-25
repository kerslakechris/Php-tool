// ==UserScript==
// @name         Grok — auto-retry "Make video" on moderated content
// @namespace    https://github.com/kerslakechris/php-tool
// @version      1.1.0
// @description  Watches the Grok chat UI for "content moderated" notices, restores the prompt Grok wipes out, and re-presses the Make video button — with cooldown + retry caps so it can never loop forever.
// @author       kerslakechris
// @match        https://grok.com/*
// @match        https://*.grok.com/*
// @match        https://x.com/i/grok*
// @match        https://*.x.com/i/grok*
// @run-at       document-idle
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Config — tweak these if Grok changes its wording or you want it
   * more/less aggressive.
   * ------------------------------------------------------------------ */
  const CONFIG = {
    // Text that means "this got refused, press the button again".
    moderationPattern:
      /(content\s+(was\s+)?moderated|moderated\s+content|this\s+content\s+is\s+moderated|flagged\s+by\s+(our\s+)?moderation|blocked\s+by\s+moderation|violates?\s+(our\s+)?(usage\s+)?(policy|policies|guidelines))/i,
    // Matches the button in the composer: <button aria-label="Make video">
    buttonPattern: /make\s*video/i,
    // Minimum gap between two automated clicks.
    cooldownMs: 3000,
    // Wait this long after spotting the notice before clicking (lets the UI settle).
    settleMs: 600,
    // Put the moderated prompt back in the composer before retrying — Grok
    // reverts the box to an earlier prompt when a generation is refused.
    restorePrompt: true,
    // Pause after rewriting the composer so the editor state settles.
    restoreDelayMs: 250,
    // How often the composer is sampled to keep track of the last prompt.
    pollMs: 300,
    // The Grok composer (a ProseMirror contenteditable).
    composerSelector:
      '[data-testid="chat-input"] [contenteditable="true"], .ProseMirror[contenteditable="true"], [role="textbox"][contenteditable="true"]',
    // Give up after this many clicks inside retryWindowMs.
    maxRetries: 5,
    retryWindowMs: 90000,
    // Ignore matches inside blobs of text this long — avoids matching a whole page.
    maxNoticeTextLength: 400,
    toast: true,
    debug: false,
  };

  const STORE_KEY = 'grokAutoRetryEnabled';

  /* ------------------------------------------------------------------ *
   * Small GM shims so the script still runs if grants are unavailable.
   * ------------------------------------------------------------------ */
  const gmGet = (k, d) => (typeof GM_getValue === 'function' ? GM_getValue(k, d) : d);
  const gmSet = (k, v) => {
    if (typeof GM_setValue === 'function') GM_setValue(k, v);
  };

  let enabled = gmGet(STORE_KEY, true) !== false;

  const state = {
    lastClickAt: 0,
    attempts: [], // timestamps of automated clicks
    pending: null, // setTimeout handle for the settle delay
    seen: new WeakSet(), // notice elements already acted on
    trippedNotified: false,
    composerText: '', // last sampled composer contents
    submittedPrompt: '', // what was in the box when it was last sent
    lastNonEmptyPrompt: '', // fallback if no send has been observed yet
    restoring: false, // true while we rewrite the composer ourselves
  };

  const log = (...args) => {
    if (CONFIG.debug) console.log('[grok-auto-retry]', ...args);
  };

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */
  let toastEl = null;
  let toastTimer = 0;

  function toast(message) {
    if (!CONFIG.toast) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      Object.assign(toastEl.style, {
        position: 'fixed',
        zIndex: '2147483647',
        left: '16px',
        bottom: '16px',
        maxWidth: '320px',
        padding: '8px 12px',
        borderRadius: '10px',
        font: '12px/1.4 ui-sans-serif, system-ui, sans-serif',
        color: '#fff',
        background: 'rgba(20,20,22,0.92)',
        border: '1px solid rgba(255,255,255,0.14)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.35)',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity 150ms ease',
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.style.opacity = '0';
    }, 3500);
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  }

  // Anything the user is typing into is not a moderation notice.
  function isUserInput(el) {
    return !!el.closest(
      '[contenteditable="true"], .ProseMirror, textarea, input, [data-testid="chat-input"], [role="textbox"]'
    );
  }

  function isClickableButton(btn) {
    if (!btn || btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    return isVisible(btn);
  }

  function looksLikeMakeVideo(btn) {
    const label = btn.getAttribute('aria-label') || btn.getAttribute('title') || '';
    if (CONFIG.buttonPattern.test(label)) return true;
    const text = (btn.textContent || '').trim();
    return text.length < 32 && CONFIG.buttonPattern.test(text);
  }

  function allMakeVideoButtons() {
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(looksLikeMakeVideo)
      .filter(isClickableButton);
  }

  // Prefer the button that belongs to the same block as the notice (e.g. the
  // one attached to the refused generation); otherwise fall back to the
  // composer button, which is the last one in the DOM.
  function findMakeVideoButton(noticeEl) {
    const buttons = allMakeVideoButtons();
    if (!buttons.length) return null;
    if (noticeEl && noticeEl.isConnected) {
      for (let node = noticeEl; node && node !== document.body; node = node.parentElement) {
        const inScope = buttons.filter((b) => node.contains(b));
        if (inScope.length) return inScope[inScope.length - 1];
      }
    }
    return buttons[buttons.length - 1];
  }

  function pressButton(btn) {
    const rect = btn.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
      buttons: 1,
    };
    btn.focus?.({ preventScroll: true });
    try {
      btn.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, isPrimary: true }));
      btn.dispatchEvent(new MouseEvent('mousedown', opts));
      btn.dispatchEvent(
        new PointerEvent('pointerup', { ...opts, buttons: 0, pointerId: 1, isPrimary: true })
      );
      btn.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
    } catch (err) {
      log('synthetic pointer events failed, falling back to click()', err);
    }
    btn.click();
  }

  /* ------------------------------------------------------------------ *
   * Composer tracking — Grok reverts the box to an older prompt when a
   * generation is refused, so we keep our own copy of what was sent.
   * ------------------------------------------------------------------ */
  function findComposer() {
    const nodes = Array.from(document.querySelectorAll(CONFIG.composerSelector)).filter(isVisible);
    return nodes[nodes.length - 1] || null;
  }

  function readComposer(el) {
    return ((el && (el.innerText || el.textContent)) || '').replace(/\u00a0/g, ' ').trim();
  }

  function trackComposer() {
    if (state.restoring) return;
    const el = findComposer();
    if (!el) return;
    const text = readComposer(el);
    const previous = state.composerText;
    state.composerText = text;
    if (text) {
      state.lastNonEmptyPrompt = text;
    } else if (previous) {
      // non-empty -> empty: the prompt just went out. This is the text we want
      // back if it comes back moderated.
      state.submittedPrompt = previous;
      log('captured submitted prompt', previous);
    }
  }

  function savedPrompt() {
    return state.submittedPrompt || state.lastNonEmptyPrompt || '';
  }

  // Writes text into the ProseMirror editor. execCommand keeps the editor's
  // own state in sync; the DOM rewrite is a fallback for when it refuses.
  function restoreComposer(text) {
    const el = findComposer();
    if (!el || !text) return false;
    if (readComposer(el) === text) return false; // already correct

    state.restoring = true;
    try {
      el.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);

      let ok = false;
      try {
        ok = document.execCommand('insertText', false, text);
      } catch (err) {
        log('execCommand insertText threw', err);
      }

      if (!ok || readComposer(el) !== text) {
        el.innerHTML = '';
        for (const line of text.split('\n')) {
          const p = document.createElement('p');
          if (line) p.textContent = line;
          else p.appendChild(document.createElement('br'));
          el.appendChild(p);
        }
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            composed: true,
            inputType: 'insertText',
            data: text,
          })
        );
      }

      state.composerText = readComposer(el);
      log('restored prompt', state.composerText);
      return true;
    } finally {
      state.restoring = false;
    }
  }

  function recentAttempts(now) {
    state.attempts = state.attempts.filter((t) => now - t < CONFIG.retryWindowMs);
    return state.attempts.length;
  }

  /* ------------------------------------------------------------------ *
   * Core
   * ------------------------------------------------------------------ */
  function handleNotice(noticeEl) {
    if (!enabled || state.pending) return;
    if (state.seen.has(noticeEl)) return;
    state.seen.add(noticeEl);

    const now = Date.now();
    if (recentAttempts(now) >= CONFIG.maxRetries) {
      if (!state.trippedNotified) {
        state.trippedNotified = true;
        toast(`Moderated ${CONFIG.maxRetries}× in a row — auto-retry paused. Press Make video yourself to continue.`);
      }
      log('retry cap reached, standing down');
      return;
    }

    // Snapshot now: by the time the delay is up, the app may have already
    // reverted the composer to an older prompt.
    const prompt = CONFIG.restorePrompt ? savedPrompt() : '';
    const wait = Math.max(CONFIG.settleMs, CONFIG.cooldownMs - (now - state.lastClickAt));

    state.pending = setTimeout(() => {
      if (!enabled) {
        state.pending = null;
        return;
      }

      if (!findMakeVideoButton(noticeEl)) {
        state.pending = null;
        log('moderation notice seen but no Make video button available');
        toast('Content moderated — no "Make video" button found to retry.');
        return;
      }

      const restored = prompt ? restoreComposer(prompt) : false;

      state.pending = setTimeout(() => {
        state.pending = null;
        if (!enabled) return;

        // Re-resolve: restoring the text can re-render the button.
        const btn = findMakeVideoButton(noticeEl);
        if (!btn) {
          log('Make video button vanished after restoring the prompt');
          toast('Content moderated — no "Make video" button found to retry.');
          return;
        }

        state.lastClickAt = Date.now();
        state.attempts.push(state.lastClickAt);
        state.trippedNotified = false;
        pressButton(btn);

        const n = state.attempts.length;
        log('pressed Make video', { attempt: n, restored, prompt, notice: noticeEl });
        toast(
          `Content moderated — ${restored ? 'prompt restored, ' : ''}pressed Make video ` +
            `(retry ${n}/${CONFIG.maxRetries}).`
        );
      }, restored ? CONFIG.restoreDelayMs : 0);
    }, wait);
  }

  // Find the tightest element that carries the moderation text.
  function scan(root) {
    if (!enabled || !root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      const parent = root.parentElement;
      if (parent && CONFIG.moderationPattern.test(root.nodeValue || '')) checkElement(parent);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE) return;

    const text = root.textContent || '';
    if (!CONFIG.moderationPattern.test(text)) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let hit = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (CONFIG.moderationPattern.test(node.nodeValue || '')) {
        hit = node.parentElement;
        break;
      }
    }
    checkElement(hit || root);
  }

  function checkElement(el) {
    if (!el || !el.isConnected) return;
    if ((el.textContent || '').length > CONFIG.maxNoticeTextLength) return;
    if (isUserInput(el)) return;
    if (!isVisible(el)) return;
    handleNotice(el);
  }

  const observer = new MutationObserver((records) => {
    if (!enabled) return;
    for (const record of records) {
      if (record.type === 'characterData') {
        scan(record.target);
        continue;
      }
      for (const node of record.addedNodes) scan(node);
    }
  });

  function start() {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    scan(document.body);
    trackComposer();
    setInterval(trackComposer, CONFIG.pollMs);
    log('watching', location.href);
  }

  /* ------------------------------------------------------------------ *
   * Menu commands
   * ------------------------------------------------------------------ */
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Toggle auto-retry on moderated content', () => {
      enabled = !enabled;
      gmSet(STORE_KEY, enabled);
      toast(`Auto-retry ${enabled ? 'enabled' : 'disabled'}.`);
    });
    GM_registerMenuCommand('Put the last prompt back in the box', () => {
      const prompt = savedPrompt();
      if (!prompt) {
        toast('No prompt saved yet.');
        return;
      }
      toast(restoreComposer(prompt) ? 'Prompt restored.' : 'Prompt is already in the box.');
    });
    GM_registerMenuCommand('Reset auto-retry counter', () => {
      state.attempts = [];
      state.trippedNotified = false;
      toast('Retry counter reset.');
    });
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
