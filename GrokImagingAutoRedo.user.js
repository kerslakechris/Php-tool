// ==UserScript==
// @name         GrokImagingAutoRedo
// @namespace    Violentmonkey Scripts
// @icon         https://grok.com/images/favicon.ico
// @description  Automatically clicks "Make video" when "Content Moderated" appears, preserving the prompt.
// @author       You
// @match        https://x.com/*
// @match        https://grok.x.com/*
// @match        https://grok.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=grok.com
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const TRIGGER_TEXT = 'Content Moderated. Try a different idea.';
    const BUTTON_SELECTOR = 'button[aria-label="Make video"]';
    const PROMPT_SELECTORS = [
        'textarea[placeholder]',
        'div[contenteditable="true"]',
        'textarea',
        'input[type="text"]'
    ];
    const COOLDOWN_MS = 15000;
    const DEBOUNCE_MS = 300;
    const RESTORE_DELAY_MS = 150;
    const MAX_RESTORE_ATTEMPTS = 10;
    const RESTORE_RETRY_MS = 200;

    let cooldownUntil = 0;
    let debounceTimer = null;
    let savedPrompt = '';

    function getPromptElement() {
        for (const sel of PROMPT_SELECTORS) {
            const el = document.querySelector(sel);
            if (el) return el;
        }
        return null;
    }

    function readPrompt(el) {
        if (!el) return '';
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value;
        return el.innerText || el.textContent || '';
    }

    function writePrompt(el, text) {
        if (!el || !text) return;

        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
            const setter = Object.getOwnPropertyDescriptor(
                el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
                'value'
            )?.set;
            if (setter) {
                setter.call(el, text);
            } else {
                el.value = text;
            }
        } else {
            el.innerText = text;
        }

        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function restorePrompt(text, attempt = 0) {
        const el = getPromptElement();
        if (!el) {
            if (attempt < MAX_RESTORE_ATTEMPTS) {
                setTimeout(() => restorePrompt(text, attempt + 1), RESTORE_RETRY_MS);
            }
            return;
        }

        const current = readPrompt(el);
        if (current.trim() === text.trim()) return;

        writePrompt(el, text);

        setTimeout(() => {
            const check = getPromptElement();
            if (check && readPrompt(check).trim() !== text.trim()) {
                if (attempt < MAX_RESTORE_ATTEMPTS) {
                    setTimeout(() => restorePrompt(text, attempt + 1), RESTORE_RETRY_MS);
                }
            }
        }, 100);
    }

    function tryClick() {
        if (Date.now() < cooldownUntil) return;
        const btn = document.querySelector(BUTTON_SELECTOR);
        if (!btn) return;

        const promptEl = getPromptElement();
        const currentPrompt = readPrompt(promptEl);
        if (currentPrompt.trim()) {
            savedPrompt = currentPrompt;
        }

        console.log('Grok Auto-Redo: moderation detected, clicking. Saved prompt:', savedPrompt.substring(0, 50));
        cooldownUntil = Date.now() + COOLDOWN_MS;
        btn.click();

        if (savedPrompt.trim()) {
            setTimeout(() => restorePrompt(savedPrompt), RESTORE_DELAY_MS);
        }
    }

    function mutationsHaveTrigger(mutations) {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE && node.textContent.includes(TRIGGER_TEXT)) return true;
                if (node.nodeType === Node.TEXT_NODE && node.data.includes(TRIGGER_TEXT)) return true;
            }
        }
        return false;
    }

    function capturePromptPeriodically() {
        const el = getPromptElement();
        const text = readPrompt(el);
        if (text.trim()) savedPrompt = text;
    }

    setInterval(capturePromptPeriodically, 3000);

    new MutationObserver((mutations) => {
        if (Date.now() < cooldownUntil) return;
        if (!mutationsHaveTrigger(mutations)) return;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(tryClick, DEBOUNCE_MS);
    }).observe(document.body, { childList: true, subtree: true });
})();
