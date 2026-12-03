# Plan 003: Sanitize extracted article HTML before injecting it into the reader

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat 854e386 -- apps/extension/src/reader/reader.js apps/extension/src/reader/sanitize.mjs apps/extension/package.json apps/extension/tests pnpm-lock.yaml`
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
- **Category**: security
- **Planned at**: commit `854e386`, 2026-11-16

## Why this matters

The reader turns whatever `@mozilla/readability` produced into
`articleBody.innerHTML` on an extension page. Readability preserves the source page's
markup, so the reader page executes and renders attacker-influenced HTML: `<script>`,
inline handlers, `javascript:` links, forms, iframes, SVG payloads, tracking pixels. Chrome
MV3's default CSP (`script-src 'self'; object-src 'self'`) is currently the only thing
stopping inline handlers from running with `chrome.*` privileges — one CSP relaxation, one
browser quirk, or one piece of markup outside CSP's reach and a web page can read the
user's annotations, storage, and (because this build inlines them) the API keys. Even
without code execution, forms and remote assets let a page spoof the reader UI or track the
user through a page that markets itself as distraction-free.

The fix is small and local: sanitize with DOMPurify against a curated reader allowlist
before assigning `innerHTML`, then harden the surviving links and images. This is
defense-in-depth: it does not replace the CSP, and it is not a substitute for proxying the
API keys (a separate, larger change).

## Current state

- `apps/extension/src/content/extractor.js:22-33` — builds `article.content` from
  `Readability.parse()`; no sanitization there (and none is possible against the extension
  page's privileged context from a content script anyway).
- `apps/extension/src/reader/reader.js:241-288` — `renderArticle`, which injects the HTML:

```js
  titleEl.textContent = article.title || "";
  articleBody.innerHTML = article.content || "";
  resetChat();
  summaryText.textContent = "";
  ...
  articleBody.querySelectorAll("a").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });
  prepareReadAloudWords();
  buildTableOfContents();
  updateNotesCount();
  articleContainer.style.display = "";
  applyAnnotationsToDOM();
```

The only hardening today is `target`/`rel` on links. Nothing removes scripts, event
handlers, forms, iframes, `style` attributes, `data-*` tracking attributes or `javascript:`
URLs.

- `apps/extension/src/reader/tts-buffer.mjs` — the existing pattern for an extracted,
  directly-tested module (`apps/extension/tests/tts-buffer.test.mjs` imports it).
- `apps/extension/package.json` — dependencies are minimal (`@mozilla/readability` only);
  devDependencies are `@types/*` only. A new runtime dependency must be installed with
  pnpm from the repo root (single lockfile).
- Manifest CSP: the project does not declare `content_security_policy`, so MV3 defaults
  apply. Do not change the manifest in this plan.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Add runtime dep | `pnpm add dompurify --filter @boilerplate/extension` (repo root) | exit 0; `dompurify` in `dependencies` |
| Add test dep | `pnpm add -D jsdom --filter @boilerplate/extension` (repo root) | exit 0; `jsdom` in `devDependencies` |
| Install | `pnpm install` | exit 0 |
| Tests (file) | `cd apps/extension && node --test tests/sanitize-article-html.test.mjs` | all pass |
| Tests (suite) | `cd apps/extension && node --test tests/*.test.mjs` | all pass |
| Bundle | `cd apps/extension && bun run build` | exit 0, `Build complete → dist/` |
| Sanity-grep bundle | `grep -c "sanitizeArticleHtml" apps/extension/dist/reader/reader.js` | ≥ 1 |

Note: `pnpm-workspace.yaml` sets `minimumReleaseAge: 2880`. If pnpm refuses a brand-new
version for that reason, install the previous minor (`dompurify@3.4`, `jsdom@29`) instead
of disabling the policy. The steps below were validated against **dompurify 3.4.18** and
**jsdom 29.1.1**.

## Scope

**In scope** (the only files you should modify):

- `apps/extension/src/reader/sanitize.mjs` (create)
- `apps/extension/src/reader/reader.js` — the `renderArticle` injection and link block only
- `apps/extension/package.json` (new deps)
- `pnpm-lock.yaml` (produced by pnpm; do not hand-edit)
- `apps/extension/tests/sanitize-article-html.test.mjs` (create)
- `apps/extension/tests/fixtures/hostile-article.html` (create; manual test fixture only)

**Out of scope** (do NOT touch, even though they look related):

- `manifest.json` / CSP — do not add or relax a policy; the sanitizer is additive.
- `src/content/extractor.js` — Readability output is intentionally kept raw; sanitizing in
  the content script would not protect the extension page.
- The AI key / TTS token inlining in `build.ts` — documented limitation, separate plan.
- URL normalization or relative-URL rewriting — images with relative `src` stay as broken
  as they are today; fixing that needs the article base URL and is a follow-up.
- Any CSS changes (`reader.css`).

## Git workflow

- Branch: `advisor/003-sanitize-article-html`.
- Commits: `build(extension): add dompurify for article sanitization`,
  `fix(extension): sanitize extracted article HTML`, `test(extension): cover article
  sanitization`.
- Conventional Commits, body lines wrapped at 100 characters. Do NOT push.

## Steps

### Step 1: Install the dependencies

From the repo root:

```sh
pnpm add dompurify --filter @boilerplate/extension
pnpm add -D jsdom --filter @boilerplate/extension
pnpm install
```

**Verify**: `grep -n '"dompurify"' apps/extension/package.json` → one match under
`dependencies`; `grep -n '"jsdom"' apps/extension/package.json` → one match under
`devDependencies`; `git diff --stat pnpm-lock.yaml` shows a lockfile change.

### Step 2: Create the sanitizer module

Create `apps/extension/src/reader/sanitize.mjs`:

```js
import DOMPurify from "dompurify";

// The reader controls presentation; the allowlist keeps article structure and drops
// anything interactive, embedded, or executable.
const ALLOWED_TAGS = [
  "a", "abbr", "article", "aside", "b", "bdi", "bdo", "blockquote", "br", "caption",
  "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt",
  "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header",
  "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p", "picture",
  "pre", "q", "rp", "rt", "ruby", "s", "samp", "section", "small", "source", "span",
  "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
  "time", "tr", "u", "ul", "var", "wbr",
];

const CONFIG = {
  ALLOWED_TAGS,
  // `style` can cover or spoof the reader chrome; `srcset`/`ping` add hidden fetches.
  FORBID_ATTR: ["style", "srcset", "ping"],
  ALLOW_DATA_ATTR: false,
  KEEP_CONTENT: true,
};

let purifier = null;

function getPurifier() {
  if (purifier) return purifier;
  // DOMPurify exports an instance in a browser and a factory in Node (tests).
  purifier = typeof DOMPurify.sanitize === "function" ? DOMPurify : DOMPurify(globalThis.window);
  if (!purifier || typeof purifier.sanitize !== "function") {
    throw new Error("DOMPurify could not initialize");
  }
  return purifier;
}

export function sanitizeArticleHtml(html) {
  return getPurifier().sanitize(String(html ?? ""), CONFIG);
}

export { CONFIG as SANITIZE_CONFIG, ALLOWED_TAGS };
```

Do not import this module anywhere except `reader.js` and the test — the service worker and
content script have no DOM. `dompurify` becomes a **runtime** dependency (it is bundled into
`dist/reader/reader.js`); `jsdom` is test-only and must never be imported from `src/`.

**Verify**: `cd apps/extension && node --input-type=module -e "const {JSDOM}=await import('jsdom'); globalThis.window=new JSDOM('').window; const m=await import('./src/reader/sanitize.mjs'); console.log(m.sanitizeArticleHtml('<p>x<script>alert(1)</script></p>'))"` → prints `<p>x</p>`.

### Step 3: Use the sanitizer in `renderArticle`

Add the import at the top of `reader.js` (next to the existing module import):

```js
import { sanitizeArticleHtml } from "./sanitize.mjs";
```

Replace the injection line (`reader.js:271`):

```js
  articleBody.innerHTML = article.content || "";
```

with:

```js
  articleBody.innerHTML = sanitizeArticleHtml(article.content || "");
```

Then extend the existing link pass so surviving links and images are hardened:

```js
  articleBody.querySelectorAll("a").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
    const href = a.getAttribute("href") || "";
    // DOMPurify already strips javascript:/data: URLs; this is defense in depth.
    if (href && !/^(https?:|mailto:)/i.test(href)) a.removeAttribute("href");
  });
  articleBody.querySelectorAll("img").forEach((img) => {
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    img.setAttribute("referrerpolicy", "no-referrer");
  });
```

Leave `prepareReadAloudWords()`, `buildTableOfContents()`, `updateNotesCount()` and
`applyAnnotationsToDOM()` in their current order.

**Verify**: `cd apps/extension && bun run build` → exit 0; then
`grep -c "sanitizeArticleHtml" dist/reader/reader.js` → ≥ 1.

### Step 4: Add the automated tests

Create `apps/extension/tests/sanitize-article-html.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// DOMPurify needs a window before its module body runs, so set it up first.
globalThis.window = new JSDOM('<!doctype html><html><body></body></html>').window;
const { sanitizeArticleHtml, ALLOWED_TAGS } = await import('../src/reader/sanitize.mjs');

test('article structure and inline formatting survive', () => {
  const html = '<article><h2 id="s">Title</h2><p>Body <strong>bold</strong> <em>x</em> ' +
    '<a href="https://example.test/post">link</a></p><ul><li>one</li></ul>' +
    '<figure><img src="https://example.test/a.png" alt="a"></figure></article>';
  const out = sanitizeArticleHtml(html);
  assert.match(out, /<h2[^>]*>Title<\/h2>/);
  assert.match(out, /<strong>bold<\/strong>/);
  assert.match(out, /href="https:\/\/example\.test\/post"/);
  assert.match(out, /<li>one<\/li>/);
  assert.match(out, /src="https:\/\/example\.test\/a\.png"/);
});

test('scripts and event handlers are removed', () => {
  const out = sanitizeArticleHtml(
    '<p onclick="steal()">text</p><script>steal()</script>' +
    '<img src="https://example.test/x.png" onerror="steal()">',
  );
  assert.doesNotMatch(out, /<script/i);
  assert.doesNotMatch(out, /onclick|onerror/i);
  assert.match(out, /<p>text<\/p>/);
});

test('javascript: URLs never survive', () => {
  const out = sanitizeArticleHtml('<a href="javascript:steal()">click</a>');
  assert.doesNotMatch(out, /javascript:/i);
});

test('interactive and embedded elements are removed', () => {
  const out = sanitizeArticleHtml(
    '<form action="https://evil.test"><input name="q"><button>Go</button></form>' +
    '<iframe src="https://evil.test"></iframe>' +
    '<object data="x"></object><embed src="x">' +
    '<svg><script>steal()</script></svg>',
  );
  assert.doesNotMatch(out, /<form|<input|<button|<iframe|<object|<embed|<svg|<script/i);
});

test('style and data-* attributes are stripped', () => {
  const out = sanitizeArticleHtml(
    '<p style="position:fixed;inset:0" data-track="abc">text</p>',
  );
  assert.doesNotMatch(out, /style=/i);
  assert.doesNotMatch(out, /data-track/i);
  assert.match(out, /<p>text<\/p>/);
});

test('reader.js routes article HTML through the sanitizer', () => {
  const source = readFileSync(new URL('../src/reader/reader.js', import.meta.url), 'utf8');
  assert.match(source, /articleBody\.innerHTML = sanitizeArticleHtml\(article\.content/);
  assert.ok(ALLOWED_TAGS.includes('p') && ALLOWED_TAGS.includes('img'));
  assert.ok(!ALLOWED_TAGS.includes('script') && !ALLOWED_TAGS.includes('form'));
});
```

**Verify**: `cd apps/extension && node --test tests/sanitize-article-html.test.mjs` → 6
tests pass.

### Step 5: Manual browser check with a hostile fixture

Create `apps/extension/tests/fixtures/hostile-article.html` — a normal-looking article
(three paragraphs and headings) that also contains a `<script>`, an `onclick`, a form, an
iframe, a `javascript:` link and a `data-track` attribute. Then:

```sh
cd apps/extension/tests/fixtures && python3 -m http.server 8123
```

Open `http://localhost:8123/hostile-article.html`, click the extension, and confirm in the
reader: the article renders, and the form/iframe/script text do not appear as UI (no
button, no embedded frame). Stop the server afterwards.

If you cannot run a browser, say so in your report; the automated tests are the gate.

## Test plan

- New file `apps/extension/tests/sanitize-article-html.test.mjs`, six cases listed above:
  preserved structure, script/handler removal, `javascript:` removal, embedded/interactive
  removal, attribute stripping, and a wiring assertion on `reader.js`.
- Pattern: `apps/extension/tests/tts-buffer.test.mjs` (direct import, no source slicing) —
  except the final test, which intentionally reads `reader.js` as text to prove the
  sanitizer is actually wired in.
- Full suite: `node --test tests/*.test.mjs` → all existing tests plus the 6 new ones pass.

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `grep -n '"dompurify"' apps/extension/package.json` → match
- [ ] `cd apps/extension && node --test tests/sanitize-article-html.test.mjs` → 6 pass
- [ ] `cd apps/extension && node --test tests/*.test.mjs` → all pass
- [ ] `cd apps/extension && bun run build` exits 0 and `dist/reader/reader.js` contains
      `sanitizeArticleHtml`
- [ ] `grep -n "innerHTML = sanitizeArticleHtml" apps/extension/src/reader/reader.js` → one
      match (the other `innerHTML` sites build static markup or escaped notes and are out of
      scope)
- [ ] `git status --porcelain -- apps/extension/src/reader apps/extension/package.json apps/extension/tests pnpm-lock.yaml` lists only the in-scope
      files (`sanitize.mjs`, `reader.js`, the test, the fixture, `package.json`, the
      lockfile); the rest of the working tree was already dirty — leave it alone
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `pnpm add` fails because of `minimumReleaseAge` or registry policy after one retry with a
  previous minor version — report the error rather than disabling the workspace policy.
- DOMPurify cannot be bundled by Bun (`bun run build` fails resolving it) — report; do not
  hand-write a sanitizer as a workaround.
- Sanitization removes content that the reader visibly needs (for example, Readability
  wraps the entire article in a tag missing from `ALLOWED_TAGS`) — capture the input HTML
  and report instead of widening the allowlist speculatively.
- `sanitizeArticleHtml` throws in the browser but passes in Node (a DOMPurify/global
  mismatch) — report the console error rather than adding environment-specific hacks.

## Maintenance notes

- The allowlist is the security contract. Adding a tag (especially `iframe`, `video`,
  `form`, `svg`, `math`) needs a security review and a test.
- `style` is intentionally forbidden: article inline styles can cover the reader chrome.
  If a design need appears, prefer a CSS class in `reader.css` over re-enabling `style`.
- Remote images are still fetched (privacy tradeoff: article media vs. tracking pixels).
  `referrerpolicy="no-referrer"` limits leakage. A "block images by default" toggle is a
  product decision, not part of this plan.
- Plan 002's annotation anchors are measured on the sanitized DOM. Notes saved before this
  change on articles that contained removed elements (forms, iframes) may fall back to the
  first occurrence of their text; `locateQuote`'s fallback keeps them usable.
- If the model becomes "always sanitize at the trust boundary", the content script is the
  wrong place — the boundary is the extension page, which is where this sanitizer lives.
