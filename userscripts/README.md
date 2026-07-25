# Userscripts

## grok-auto-retry-moderated.user.js

Watches the Grok chat UI for a "content moderated" notice, puts the moderated
prompt back in the box, and automatically re-presses the **Make video** button
(`<button aria-label="Make video">`).

### Install

1. Install [Violentmonkey](https://violentmonkey.github.io/).
2. Open the raw file `userscripts/grok-auto-retry-moderated.user.js` — Violentmonkey
   offers to install any URL ending in `.user.js`. Or: Violentmonkey dashboard →
   **+** → **Install from file** / paste the source into a new script.

### Behaviour

- The composer is sampled every 300ms. When it goes from non-empty to empty the
  prompt has just been sent, so that text is stashed as the "submitted prompt" —
  this is the one that comes back moderated.
- A `MutationObserver` scans nodes as they're added to the page. When the text of a
  small, visible element matches the moderation pattern, the script waits ~0.6s for
  the UI to settle, writes the stashed prompt back into the composer, waits another
  0.25s, and presses the nearest **Make video** button — the one inside the same
  block as the notice if there is one, otherwise the composer button.
- The restore matters because Grok reverts the box to an *earlier* prompt when a
  generation is refused; without it the retry would resend the wrong text. The
  stash is snapshotted the instant the notice is spotted, so the app's revert can't
  clobber it, and the revert itself never overwrites the stash (it fills an empty
  box rather than emptying a full one).
- Text is written with `document.execCommand('insertText')` so ProseMirror's own
  state stays in sync, falling back to a DOM rewrite plus an `input` event.
- Presses are throttled to one every 3 seconds.
- After 5 retries within 90 seconds it stands down and shows a toast, so a
  permanently-refused prompt can't spin forever. Press the button yourself, or use
  the Violentmonkey menu command **Reset auto-retry counter**, to resume.
- Text inside the composer (`[contenteditable]`, `.ProseMirror`, `textarea`, …) is
  ignored, so typing "content moderated" yourself won't trigger it.
- Menu command **Toggle auto-retry on moderated content** enables/disables it; the
  choice persists via `GM_setValue`. **Put the last prompt back in the box** restores
  the stashed prompt on demand, for when Grok reverts the composer and you want to
  retry by hand.

### Tuning

Everything adjustable lives in the `CONFIG` object at the top of the script:

| Key | Purpose |
| --- | --- |
| `moderationPattern` | Regex for the refusal text. Widen this if Grok changes wording. |
| `buttonPattern` | Regex matched against the button's `aria-label`/`title`/text. |
| `cooldownMs`, `settleMs` | Click throttle and the delay before clicking. |
| `restorePrompt` | Set `false` to press the button without rewriting the composer. |
| `restoreDelayMs`, `pollMs` | Pause after the restore; how often the composer is sampled. |
| `composerSelector` | The contenteditable the prompt is read from and written back to. |
| `maxRetries`, `retryWindowMs` | Give-up threshold. |
| `toast`, `debug` | On-screen notice and `console.log` tracing. |
