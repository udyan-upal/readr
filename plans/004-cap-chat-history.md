# Plan 004: Cap the chat history sent to the AI provider

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat 854e386 -- apps/extension/src/reader/reader.js apps/extension/src/reader/chat-history.mjs apps/extension/src/reader/index.html apps/extension/tests`
> This compares the planning commit with the current working tree, including
> uncommitted changes (the tree was already dirty when this plan was written).
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: `plans/001-wire-extension-tests.md`
- **Category**: bug / perf
- **Planned at**: commit `854e386`, 2026-11-16

## Why this matters

The Ask panel sends the full saved conversation plus ~9,000 characters of article text on
every turn. History is capped at 20 messages but each message may be up to 10,000
characters, so a single pasted passage or a long back-and-forth can push a request to
~210,000 characters — far past most models' context windows. The failure is opaque: the
provider answers `400`, the extension shows "Could not answer right now", and the
conversation becomes permanently unusable because every retry re-sends the same oversized
history. Token cost also grows quadratically with conversation length.

The repository already solved this once on the server side: the new
`apps/web/app/api/ai/route.ts` drops the oldest messages until the total is under
14,000 characters. This plan applies the same rule in the extension, as a small pure
module with tests, and stops the user from pasting a megabyte into the box in the first
place.

## Current state

- `apps/extension/src/reader/reader.js:47` — `const CHAT_HISTORY_LIMIT = 20;`
- `apps/extension/src/reader/reader.js:130-138` — the only history limiter, applied when
  restoring from IndexedDB:

```js
function sanitizeChatHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter((message) =>
      (message?.role === "user" || message?.role === "assistant") &&
      typeof message.content === "string")
    .map((message) => ({ role: message.role, content: message.content.slice(0, 10000) }))
    .slice(-CHAT_HISTORY_LIMIT);
}
```

- `apps/extension/src/reader/reader.js:1606` — `chatHistory = sanitizeChatHistory(saved?.chatHistory);`
- `apps/extension/src/reader/reader.js:1756` — `const question = chatInput.value.trim();`
  (no length limit; the textarea has no `maxlength`)
- `apps/extension/src/reader/reader.js:1771-1801` — the request body:

```js
  const articleContext =
    `You are a helpful conversational assistant in a reading app. ...` +
    ...
    `Article context:\n${(currentArticle.textContent || "").slice(0, 9000)}`;
  ...
      messages: [
        { role: "system", content: articleContext },
        ...chatHistory,
        { role: "user", content: question },
      ],
```

- `apps/extension/src/reader/reader.js:1808-1810` — history trim after a successful answer:

```js
    if (chatHistory.length > CHAT_HISTORY_LIMIT) {
      chatHistory.splice(0, chatHistory.length - CHAT_HISTORY_LIMIT);
    }
```

- Reference implementation to mirror (do not edit it):
  `apps/web/app/api/ai/route.ts:9-46` — `MAX_HISTORY = 20`, `MAX_MESSAGE_CHARS = 8_000`,
  `MAX_HISTORY_CHARS = 14_000`, `cleanHistory()` keeps the newest messages within the char
  budget.
- `apps/extension/src/reader/index.html:110` — `<textarea id="chat-input" rows="1" placeholder="Ask about this article…"></textarea>`

Note: the working tree at the time of writing already contains an uncommitted change to
`requestAi`'s signature (a summary-model parameter). That change is unrelated; leave it
alone and match the live code when editing.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Tests (file) | `cd apps/extension && node --test tests/chat-history-budget.test.mjs` | all pass |
| Tests (suite) | `cd apps/extension && node --test tests/*.test.mjs` | all pass |
| Bundle | `cd apps/extension && bun run build` | exit 0, `Build complete → dist/` |

## Scope

**In scope** (the only files you should modify):

- `apps/extension/src/reader/chat-history.mjs` (create)
- `apps/extension/src/reader/reader.js` — the history limiter, the submit handler's
  request body and post-success trim only
- `apps/extension/src/reader/index.html` — `maxlength` on `#chat-input`
- `apps/extension/tests/chat-history-budget.test.mjs` (create)

**Out of scope** (do NOT touch, even though they look related):

- `apps/web/app/api/ai/route.ts` — server-side limits are already correct; this plan does
  not change the web app.
- The prompts themselves (`articleContext`, the summary prompt) and model/temperature
  settings.
- IndexedDB schema or the persisted chat shape.
- Removing the 20-message cap or making it user-configurable.

## Git workflow

- Branch: `advisor/004-chat-history-budget`.
- Commits: `feat(extension): add chat history limiter`, `fix(extension): bound the chat
  request size`.
- Conventional Commits, body lines wrapped at 100 characters. Do NOT push.

## Steps

### Step 1: Create the limiter module

Create `apps/extension/src/reader/chat-history.mjs`:

```js
// Mirrors the server-side limits in apps/web/app/api/ai/route.ts so a conversation
// behaves the same whether it is sent directly or through a proxy.
export const MAX_CHAT_MESSAGES = 20;
export const MAX_MESSAGE_CHARS = 8000;
export const MAX_HISTORY_CHARS = 14000;

export function clampMessage(text, max = MAX_MESSAGE_CHARS) {
  if (typeof text !== "string") return "";
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Keeps the newest valid messages that fit the character budget.
 * The most recent message is always kept, even if it alone exceeds the budget,
 * because dropping it would discard the question being asked.
 * A truncated history never starts with an assistant turn.
 */
export function limitChatHistory(
  history,
  { maxMessages = MAX_CHAT_MESSAGES, maxChars = MAX_HISTORY_CHARS } = {},
) {
  if (!Array.isArray(history)) return [];

  const valid = history
    .filter((message) =>
      (message?.role === "user" || message?.role === "assistant") &&
      typeof message.content === "string")
    .map((message) => ({ role: message.role, content: clampMessage(message.content) }))
    .slice(-maxMessages);

  const limited = [];
  let total = 0;
  for (let index = valid.length - 1; index >= 0; index--) {
    const message = valid[index];
    if (limited.length > 0 && total + message.content.length > maxChars) break;
    limited.unshift(message);
    total += message.content.length;
  }

  while (limited.length > 0 && limited[0].role === "assistant") limited.shift();
  return limited;
}
```

**Verify**: `cd apps/extension && node --input-type=module -e "import('./src/reader/chat-history.mjs').then(m => console.log(m.limitChatHistory([{role:'user',content:'hi'}]).length))"` → `1`.

### Step 2: Add the regression tests

Create `apps/extension/tests/chat-history-budget.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CHAT_MESSAGES,
  MAX_HISTORY_CHARS,
  MAX_MESSAGE_CHARS,
  clampMessage,
  limitChatHistory,
} from '../src/reader/chat-history.mjs';

const message = (role, length) => ({ role, content: 'x'.repeat(length) });

test('keeps only the newest messages', () => {
  const history = Array.from({ length: 25 }, (_, i) =>
    ({ role: 'user', content: `m${i}` }));
  const limited = limitChatHistory(history);
  assert.equal(limited.length, MAX_CHAT_MESSAGES);
  assert.equal(limited.at(-1).content, 'm24');
  assert.equal(limited[0].content, 'm5');
});

test('drops the oldest messages until the character budget fits', () => {
  const history = Array.from({ length: 20 }, () =>
    ({ role: 'user', content: 'x'.repeat(2000) }));
  const limited = limitChatHistory(history);
  const total = limited.reduce((sum, m) => sum + m.content.length, 0);
  assert.ok(total <= MAX_HISTORY_CHARS, `total ${total} exceeds ${MAX_HISTORY_CHARS}`);
  assert.equal(limited.length, MAX_HISTORY_CHARS / 2000);
  assert.equal(limited.at(-1).content, 'x'.repeat(2000));
});

test('always keeps the newest message, even when it alone exceeds the budget', () => {
  const limited = limitChatHistory(
    [message('user', 200), message('user', 5000)],
    { maxChars: 100 },
  );
  assert.deepEqual(limited, [message('user', 5000)]);
});

test('a truncated history does not start with an assistant turn', () => {
  const limited = limitChatHistory(
    [message('assistant', 400), message('assistant', 400), message('user', 400)],
    { maxChars: 1000 },
  );
  assert.equal(limited.length, 1);
  assert.equal(limited[0].role, 'user');
});

test('invalid entries are ignored and long messages are clamped', () => {
  const limited = limitChatHistory([
    null,
    { role: 'system', content: 'ignored' },
    { role: 'user', content: 42 },
    { role: 'user', content: 'y'.repeat(MAX_MESSAGE_CHARS + 500) },
  ]);
  assert.equal(limited.length, 1);
  assert.equal(limited[0].content.length, MAX_MESSAGE_CHARS);
});

test('non-arrays produce an empty history', () => {
  assert.deepEqual(limitChatHistory(undefined), []);
  assert.deepEqual(limitChatHistory('nope'), []);
  assert.deepEqual(limitChatHistory([]), []);
});

test('clampMessage leaves short strings untouched', () => {
  assert.equal(clampMessage('hello'), 'hello');
  assert.equal(clampMessage('hello', 3), 'hel');
  assert.equal(clampMessage(null), '');
});
```

**Verify**: `cd apps/extension && node --test tests/chat-history-budget.test.mjs` → 7 tests
pass.

### Step 3: Wire the limiter into `reader.js`

1. Add the import next to the existing module import at line 1:

```js
import { clampMessage, limitChatHistory } from "./chat-history.mjs";
```

2. Delete the local `sanitizeChatHistory` function (lines 130–138) and the
   `CHAT_HISTORY_LIMIT` constant (line 47). Replace the restore call at line 1606:

```js
    chatHistory = limitChatHistory(saved?.chatHistory);
```

3. In the submit handler, clamp the outgoing question. Replace

```js
  const question = chatInput.value.trim();
```

with

```js
  const question = clampMessage(chatInput.value.trim());
```

4. Replace the request body's history spread (lines 1784–1788) with a limited copy:

```js
    const answer = await requestAi({
      messages: [
        { role: "system", content: articleContext },
        ...limitChatHistory(chatHistory),
        { role: "user", content: question },
      ],
```

5. Replace the post-success trim (lines 1808–1810) with the limiter, keeping the newest
   messages:

```js
    chatHistory = limitChatHistory(chatHistory);
```

   The persistence call right below (`updateArticleAi(articleKey, { chatHistory:
   structuredClone(chatHistory), ... })`) stays as is.

**Verify**: `grep -n "CHAT_HISTORY_LIMIT\|sanitizeChatHistory" apps/extension/src/reader/reader.js` → no matches; `cd apps/extension && node --test tests/*.test.mjs` → all pass.

### Step 4: Limit the input box

In `apps/extension/src/reader/index.html`, add `maxlength` to the chat textarea:

```html
<textarea id="chat-input" rows="1" maxlength="8000" placeholder="Ask about this article…"></textarea>
```

(8000 matches `MAX_MESSAGE_CHARS`.) This does not replace the `clampMessage` call in
Step 3: the "Ask about this passage" action sets the value programmatically, which
`maxlength` does not limit.

**Verify**: `grep -n 'maxlength="8000"' apps/extension/src/reader/index.html` → one match;
`cd apps/extension && bun run build` → exit 0.

## Test plan

- New file `apps/extension/tests/chat-history-budget.test.mjs`, seven pure cases: message
  cap, character budget, newest-message guarantee, leading-assistant removal, invalid-entry
  filtering + per-message clamp, non-array input, and `clampMessage` boundaries.
- Pattern: `apps/extension/tests/tts-buffer.test.mjs` (direct module import).
- Full suite: `node --test tests/*.test.mjs` → all pass.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `grep -n "CHAT_HISTORY_LIMIT\|sanitizeChatHistory" apps/extension/src/reader/reader.js` → no matches
- [ ] `grep -n "limitChatHistory" apps/extension/src/reader/reader.js` → three call sites
      (restore, request body, post-success) plus the import
- [ ] `cd apps/extension && node --test tests/chat-history-budget.test.mjs` → 7 pass
- [ ] `cd apps/extension && node --test tests/*.test.mjs` → all pass
- [ ] `cd apps/extension && bun run build` exits 0
- [ ] `git status --porcelain -- apps/extension/src/reader/reader.js apps/extension/src/reader/chat-history.mjs apps/extension/src/reader/index.html apps/extension/tests` lists only
      the four in-scope files (the rest of the working tree was already dirty; leave it
      alone)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The submit handler no longer matches the excerpt (for example another change reordered
  the history push) — re-read the live file and report rather than guessing.
- A test asserts a count or boundary that does not match the implementation after a
  reasonable fix; the constants are the contract (20 / 8,000 / 14,000), so a mismatch means
  the implementation is wrong, not the test.
- Applying the limiter appears to break summary generation (it shares `requestAi` but not
  the chat history) — report instead of modifying `streamSummary` limits.

## Maintenance notes

- If the extension is ever moved to the web app's `/api/ai` proxy, delete this module and
  rely on the server's `cleanHistory`; until then keep the constants in sync
  (`apps/web/app/api/ai/route.ts:11-13`).
- The 14,000-character budget plus a 9,000-character article context fits typical 32k-token
  models. Lowering the context slice in `articleContext` should be paired with a higher
  history budget only if a measured need appears.
- Assistant answers are capped by `max_tokens` (3,072), so a long answer is already ~12k
  characters; two of those fill the budget. That is intentional.
- `maxlength` is a UX guard only — always keep the programmatic clamp, because the
  "Ask about this passage" flow writes into the textarea directly.
