# Userscripts

## grok-auto-retry-moderated.user.js

Watches the Grok chat UI for a "content moderated" notice and automatically
re-presses the **Make video** button (`<button aria-label="Make video">`).

### Install

1. Install [Violentmonkey](https://violentmonkey.github.io/).
2. Open the raw file `userscripts/grok-auto-retry-moderated.user.js` — Violentmonkey
   offers to install any URL ending in `.user.js`. Or: Violentmonkey dashboard →
   **+** → **Install from file** / paste the source into a new script.

### Behaviour

- A `MutationObserver` scans nodes as they're added to the page. When the text of a
  small, visible element matches the moderation pattern, the script waits ~0.6s for
  the UI to settle and presses the nearest **Make video** button — the one inside the
  same block as the notice if there is one, otherwise the composer button.
- Presses are throttled to one every 3 seconds.
- After 5 retries within 90 seconds it stands down and shows a toast, so a
  permanently-refused prompt can't spin forever. Press the button yourself, or use
  the Violentmonkey menu command **Reset auto-retry counter**, to resume.
- Text inside the composer (`[contenteditable]`, `.ProseMirror`, `textarea`, …) is
  ignored, so typing "content moderated" yourself won't trigger it.
- Menu command **Toggle auto-retry on moderated content** enables/disables it; the
  choice persists via `GM_setValue`.

### Tuning

Everything adjustable lives in the `CONFIG` object at the top of the script:

| Key | Purpose |
| --- | --- |
| `moderationPattern` | Regex for the refusal text. Widen this if Grok changes wording. |
| `buttonPattern` | Regex matched against the button's `aria-label`/`title`/text. |
| `cooldownMs`, `settleMs` | Click throttle and the delay before clicking. |
| `maxRetries`, `retryWindowMs` | Give-up threshold. |
| `toast`, `debug` | On-screen notice and `console.log` tracing. |
