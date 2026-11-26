# Plan 002: Anchor annotations to the text the user actually selected

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat 854e386 -- apps/extension/src/reader/reader.js apps/extension/src/reader/text-offsets.mjs apps/extension/tests`
> This compares the planning commit with the current working tree, including
> uncommitted changes (the tree was already dirty when this plan was written).
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: `plans/001-wire-extension-tests.md`
- **Category**: bug
- **Planned at**: commit `854e386`, 2026-11-16

## Why this matters

Notes (highlights, strikes, comments) are saved with 30 characters of surrounding
context so they can be re-attached to the article after a reload. But the save path
measures those offsets in `articleBody.innerText`, while the restore path searches
`articleBody.textContent`, and the save path always takes the **first** occurrence of
the selected words. The result: a note placed on the second mention of a repeated
sentence jumps to the first mention after reopening the article, and a selection that
starts or ends near a paragraph boundary can lose its context entirely and fall back to
"first occurrence". Nothing errors — the highlight just lands on the wrong text, which
silently corrupts the feature the extension is named for.

This plan puts both directions into one text coordinate space (the page's
`textContent`), derives context from the **actual DOM range** rather than a text search,
and keeps the old fallback so already-saved notes still restore.

## Current state

- `apps/extension/src/reader/reader.js` (1,911 lines) — the reader page. Not yet split
  into modules; annotation code lives around lines 1155–1540.
- `apps/extension/src/reader/tts-buffer.mjs` — the one existing extracted module. It is
  the pattern to follow: a plain ES module with pure exports, imported at the top of
  `reader.js` (`import { buildProgressiveChunks, TtsBuffer } from "./tts-buffer.mjs";`)
  and tested directly from `apps/extension/tests/tts-buffer.test.mjs`.

Save path (`reader.js:1384-1425`):

```js
async function createAnnotation(type, comment, range) {
  if (!currentArticle || !range) return;
  const text = range.toString().trim();
  if (!text) return;

  const fullText = articleBody.innerText;
  const idx = fullText.indexOf(text);
  const prefix = idx > 0 ? fullText.slice(Math.max(0, idx - 30), idx) : "";
  const suffix = fullText.slice(idx + text.length, idx + text.length + 30);
  ...
  wrapRange(range, annotation);
```

Restore path (`reader.js:1159-1197`), which searches a different string:

```js
function findTextInDOM(container, searchText, prefix, suffix) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let nd;
  while ((nd = walker.nextNode())) nodes.push(nd);

  let offset = 0;
  const nodeOffsets = nodes.map((n) => {
    const start = offset;
    offset += n.textContent.length;
    return { node: n, start, end: offset };
  });
  const full = nodes.map((n) => n.textContent).join("");

  let matchStart = -1;
  let searchFrom = 0;
  while (true) {
    const idx = full.indexOf(searchText, searchFrom);
    if (idx === -1) break;
    const pre = full.slice(Math.max(0, idx - 30), idx);
    const suf = full.slice(idx + searchText.length, idx + searchText.length + 30);
    const preOk = !prefix || pre.includes(prefix.slice(-12));
    const sufOk = !suffix || suf.includes(suffix.slice(0, 12));
    if (preOk && sufOk) { matchStart = idx; break; }
    searchFrom = idx + 1;
  }
  if (matchStart === -1) matchStart = full.indexOf(searchText);
  if (matchStart === -1) return null;
  ...
```

`applyAnnotationsToDOM` (`reader.js:1216-1226`) calls `findTextInDOM(articleBody,
annotation.text, annotation.prefix, annotation.suffix)` on every article render.

Why the two spaces differ:

- `HTMLElement.innerText` returns **rendered** text: block elements contribute newlines
  and whitespace is collapsed. `textContent` (and the joined walker above) contains no
  such separators. A 30-character window that crosses a paragraph boundary therefore
  never matches `full`.
- `fullText.indexOf(text)` ignores *where* the user selected; it always finds the first
  copy.
- `text` is trimmed but the range handed to `wrapRange` is not, so the stored quote and
  the wrapped range already disagree by leading/trailing whitespace.

Attribute names on a saved annotation: `{ id, type, text, comment, url, title, timestamp, prefix, suffix }`.
`prefix`/`suffix` may be absent or empty on annotations saved before this change — the
fallback must keep working for them.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `pnpm install` (repo root) | exit 0 |
| Tests (file) | `cd apps/extension && node --test tests/annotation-anchoring.test.mjs` | all pass |
| Tests (suite) | `cd apps/extension && node --test tests/*.test.mjs` | all pass (28 + new) |
| Bundle | `cd apps/extension && bun run build` | exit 0, `Build complete → dist/` |

## Scope

**In scope** (the only files you should modify):

- `apps/extension/src/reader/text-offsets.mjs` (create)
- `apps/extension/src/reader/reader.js` — only `findTextInDOM` and `createAnnotation`,
  plus one import line at the top
- `apps/extension/tests/annotation-anchoring.test.mjs` (create)

**Out of scope** (do NOT touch, even though they look related):

- The annotation storage key: annotations are keyed by the raw `currentArticle.url`
  (`reader.js:1399`) while AI state uses a hash-stripped key (`getArticleKey`,
  `reader.js:79-88`). Changing that key would orphan existing notes; it is deferred.
- `wrapRange`, `applyAnnotationsToDOM`, the annotation toolbar, and the notes panel.
- The reading/TTS code (`prepareReadAloudWords` etc.).
- The 30-character radius and the 12-character comparison window — they are
  load-bearing for notes already saved; change them only if you also add a migration.

## Git workflow

- Branch: `advisor/002-annotation-anchoring`.
- Two commits are fine: `feat(extension): add annotation text-offset helpers` and
  `fix(extension): anchor notes to the selected occurrence`.
- Conventional Commits, body lines wrapped at 100 characters. Do NOT push.

## Steps

### Step 1: Create the pure helper module

Create `apps/extension/src/reader/text-offsets.mjs`:

```js
// Shared text-coordinate helpers for annotations. Both the save and the restore path
// must measure offsets in the same space: the article's joined textContent.
export const CONTEXT_RADIUS = 30;
// How much stored context must appear next to a candidate match. Kept short so notes
// still re-anchor when neighbouring paragraphs change.
const CONTEXT_MATCH_CHARS = 12;

export function contextAround(fullText, start, end, radius = CONTEXT_RADIUS) {
  return {
    prefix: fullText.slice(Math.max(0, start - radius), start),
    suffix: fullText.slice(end, end + radius),
  };
}

export function locateQuote(fullText, quote, prefix = "", suffix = "", radius = CONTEXT_RADIUS) {
  if (!quote) return -1;
  let searchFrom = 0;
  while (true) {
    const index = fullText.indexOf(quote, searchFrom);
    if (index === -1) break;
    const pre = fullText.slice(Math.max(0, index - radius), index);
    const suf = fullText.slice(index + quote.length, index + quote.length + radius);
    const preOk = !prefix || pre.includes(prefix.slice(-CONTEXT_MATCH_CHARS));
    const sufOk = !suffix || suf.includes(suffix.slice(0, CONTEXT_MATCH_CHARS));
    if (preOk && sufOk) return index;
    searchFrom = index + 1;
  }
  // Legacy notes (no usable context) and edited articles fall back to the first copy.
  return fullText.indexOf(quote);
}
```

Notes:
- Keep the exact 12-character comparison behaviour; it is what currently makes
  re-anchoring work at all.
- `contextAround` is deliberately slicing-only: no DOM access, so it is testable in Node.

**Verify**: `cd apps/extension && node --input-type=module -e "import('./src/reader/text-offsets.mjs').then(m => console.log(m.locateQuote('aXb aXb','X','a','b')))"` → `1`.

### Step 2: Use the helpers when restoring

In `reader.js`, add `contextAround, locateQuote` to the existing import at line 1:

```js
import { buildProgressiveChunks, TtsBuffer } from "./tts-buffer.mjs";
import { contextAround, locateQuote } from "./text-offsets.mjs";
```

Then rewrite `findTextInDOM` (lines 1159–1197) so the search loop is replaced by
`locateQuote`. Keep the walker, `nodeOffsets`, and the range construction exactly as they
are; only the matching block changes:

```js
function findTextInDOM(container, searchText, prefix, suffix) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let nd;
  while ((nd = walker.nextNode())) nodes.push(nd);

  let offset = 0;
  const nodeOffsets = nodes.map((n) => {
    const start = offset;
    offset += n.textContent.length;
    return { node: n, start, end: offset };
  });
  const full = nodes.map((n) => n.textContent).join("");

  const matchStart = locateQuote(full, searchText, prefix, suffix);
  if (matchStart === -1) return null;

  const matchEnd = matchStart + searchText.length;
  const startEntry = nodeOffsets.find((o) => o.start <= matchStart && o.end > matchStart);
  const endEntry = nodeOffsets.find((o) => o.start < matchEnd && o.end >= matchEnd);
  if (!startEntry || !endEntry) return null;

  const range = document.createRange();
  range.setStart(startEntry.node, matchStart - startEntry.start);
  range.setEnd(endEntry.node, matchEnd - endEntry.start);
  return range;
}
```

**Verify**: `cd apps/extension && node --test tests/*.test.mjs` → still all pass
(28 + nothing new yet).

### Step 3: Use the helpers when saving

In `createAnnotation` (lines 1384–1412), replace the `text`/`fullText`/`idx`/`prefix`/
`suffix` block with a DOM-derived offset. Add this helper immediately above
`createAnnotation`:

```js
// Offsets are measured in the article's joined textContent — the same space
// findTextInDOM searches — by measuring how much text precedes the boundary.
function textOffsetBefore(container, node, offset) {
  const before = document.createRange();
  before.selectNodeContents(container);
  before.setEnd(node, offset);
  return before.toString().length;
}
```

The top of `createAnnotation` becomes:

```js
async function createAnnotation(type, comment, range) {
  if (!currentArticle || !range) return;
  const text = range.toString();
  if (!text.trim()) return;

  const start = textOffsetBefore(articleBody, range.startContainer, range.startOffset);
  const end = textOffsetBefore(articleBody, range.endContainer, range.endOffset);
  const fullText = articleBody.textContent || "";
  // If the boundaries were measured in a different space (for example a selection that
  // reaches outside articleBody), store the note without context instead of dropping it;
  // restore then falls back to the first occurrence.
  const measured = fullText.slice(start, end) === text;
  const { prefix, suffix } = measured
    ? contextAround(fullText, start, end)
    : { prefix: "", suffix: "" };
  ...
```

Do not `return` on a measurement mismatch — the user's note must still be saved.

Keep the rest of the function untouched (the `annotation` object, storage write,
`wrapRange(range, annotation)`, `updateNotesCount`, panel refresh). The annotation still
stores the un-trimmed `text`; the notes panel escapes it and HTML collapses the
whitespace, so display is unaffected.

**Verify**: `cd apps/extension && node --test tests/*.test.mjs` → all pass.

### Step 4: Add the regression tests

Create `apps/extension/tests/annotation-anchoring.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextAround, locateQuote } from '../src/reader/text-offsets.mjs';

const QUOTE = 'The repeated sentence appears here.';
const FULL = `Intro. ${QUOTE} Middle text. ${QUOTE} End.`;

test('context from the second occurrence resolves to the second occurrence', () => {
  const first = FULL.indexOf(QUOTE);
  const second = FULL.indexOf(QUOTE, first + 1);
  assert.notEqual(second, first);

  for (const start of [first, second]) {
    const { prefix, suffix } = contextAround(FULL, start, start + QUOTE.length);
    assert.equal(locateQuote(FULL, QUOTE, prefix, suffix), start);
  }
});

test('a quote at the start and at the end of the article round-trips', () => {
  const start = FULL.indexOf('Intro.');
  const { prefix, suffix } = contextAround(FULL, start, start + 'Intro.'.length);
  assert.equal(prefix, '');
  assert.equal(locateQuote(FULL, 'Intro.', prefix, suffix), start);

  const tail = 'End.';
  const tailStart = FULL.lastIndexOf(tail);
  const tailContext = contextAround(FULL, tailStart, tailStart + tail.length);
  assert.equal(tailContext.suffix, '');
  assert.equal(locateQuote(FULL, tail, tailContext.prefix, tailContext.suffix), tailStart);
});

test('legacy notes without context still resolve to the first occurrence', () => {
  assert.equal(locateQuote(FULL, QUOTE), FULL.indexOf(QUOTE));
  assert.equal(locateQuote(FULL, QUOTE, '', ''), FULL.indexOf(QUOTE));
});

test('missing context falls back instead of losing the note', () => {
  assert.equal(locateQuote(FULL, QUOTE, 'not in the article', 'nope'), FULL.indexOf(QUOTE));
});

test('quotes containing leading whitespace anchor exactly', () => {
  const quote = ' Middle text.';
  const start = FULL.indexOf(quote);
  const { prefix, suffix } = contextAround(FULL, start, start + quote.length);
  assert.equal(locateQuote(FULL, quote, prefix, suffix), start);
});

test('unknown quotes and empty input report -1', () => {
  assert.equal(locateQuote(FULL, 'absent text'), -1);
  assert.equal(locateQuote(FULL, ''), -1);
});
```

**Verify**: `cd apps/extension && node --test tests/annotation-anchoring.test.mjs` →
6 tests pass.

### Step 5: Manual smoke test (browser)

Build and load the unpacked extension (`bun run build`, then reload it at
`chrome://extensions`), open any article that contains a repeated sentence, and:

1. Select a **second** occurrence of a repeated sentence → Highlight.
2. Reopen the source page and click the extension again (a fresh reader tab).
3. Confirm the highlight is on the second occurrence, not the first.

If no such article is at hand, skip and note it in your report; the automated tests
cover the matching logic.

## Test plan

- New file `apps/extension/tests/annotation-anchoring.test.mjs` with the six cases above.
  They are pure-function tests; no DOM, no browser.
- Structural pattern: `apps/extension/tests/tts-buffer.test.mjs` (imports the module
  directly and asserts behaviour, no source slicing).
- Existing suite must stay green: `node --test tests/*.test.mjs`.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `cd apps/extension && node --test tests/*.test.mjs` exits 0; 34 tests pass
- [ ] `grep -n "innerText" apps/extension/src/reader/reader.js` returns exactly one hit
      (the read-aloud `fullText` in `prepareReadAloudWords`); `createAnnotation` and
      `findTextInDOM` no longer use it
- [ ] `grep -n "locateQuote\|contextAround" apps/extension/src/reader/reader.js` shows the
      import and both call sites
- [ ] `cd apps/extension && bun run build` exits 0
- [ ] `git status --porcelain -- apps/extension/src/reader/reader.js apps/extension/src/reader/text-offsets.mjs apps/extension/tests` lists only
      `reader.js`, `text-offsets.mjs` and the new test file (the rest of the working tree
      was already dirty; leave it alone)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The excerpts in "Current state" do not match the live file (the reader file is actively
  being edited; another change may have landed).
- Adding `text-offsets.mjs` requires changing the build: `reader.js` imports it with a
  relative `./text-offsets.mjs` specifier, Bun bundles it automatically — if
  `bun run build` cannot resolve it, stop rather than adding files to `build.ts` by hand.
- `textOffsetBefore` disagrees with the stored `text` (`fullText.slice(start, end) !==
  text`) for ordinary in-article selections in the manual test — report the example
  instead of loosening the guard (a mismatch must fall back to empty context, never to a
  dropped note).
- Any existing annotation restore test or the suite regresses and the cause is not
  obvious within two attempts.

## Maintenance notes

- Both directions must keep using the joined `textContent` space. If read-aloud code ever
  changes paragraph text (for example adding separators to `fullText`), annotation
  offsets are unaffected — the walker does not use `fullText` — but the naming will be
  confusing; keep the helper module the single source of truth.
- Old annotations keep working through `locateQuote`'s first-occurrence fallback. If a
  migration script is ever written, it should recompute `prefix`/`suffix` from the
  restored range and drop the fallback.
- Overlapping annotations nest spans (`wrapRange` fallback). This plan does not change
  that; deleting an outer annotation still leaves inner spans intact.
- The next natural fix (deferred): unify the annotation storage key with
  `getArticleKey()` so `#fragment` URLs share notes. That needs a storage migration.
