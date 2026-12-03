# AGENTS.md

## Commands
- Dependencies install from the repo root via pnpm (this is a workspace package; there is no separate lockfile).
- The build runs under Bun; `package.json` scripts call Bun directly.
- Build with `bun run build`; this bundles JS and copies static assets into `dist/`.
- Dev watch is `bun run dev`, which runs `bun --watch run build.ts`.
- There are no configured test, lint, format, or typecheck scripts in this package.

## Extension Flow
- This is a Chrome MV3 extension; load the unpacked extension from `dist/` after building.
- `manifest.json` is the source manifest and is copied to `dist/manifest.json` during build.
- Popup entrypoint: `src/popup/popup.js`; it injects `content/extractor.js` into the active tab with `chrome.scripting.executeScript`.
- Content entrypoint: `src/content/extractor.js`; it uses `@mozilla/readability` and sends `ARTICLE_EXTRACTED` to the background worker.
- Background entrypoint: `src/background/service_worker.js`; it writes `pendingArticle`/`pendingError` to `chrome.storage.session` and opens `reader/index.html` in a new tab.
- Reader entrypoint: `src/reader/reader.js`; it reads article data from `chrome.storage.session`, settings/annotations from `chrome.storage.local`, and per-article summaries/chat history from IndexedDB.

## Build Gotchas
- `build.ts` is the source of truth for bundled entrypoints and copied files; update it when adding new JS/CSS/HTML assets that must reach `dist/`.
- Do not hand-edit generated `dist/` files for source changes; edit `src/`, `manifest.json`, or `icons/` and rebuild.
- The build copies `icons/readr.png` and `icons/readr-nobg.png`; extension icons are resized from `icons/readr.png` using macOS `sips`, while the reader header uses `readr-nobg.png`.

## Environment
- `.env.example` documents `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_SUMMARY_MODEL`, `NVIDIA_API_KEY`, and `EDGE_TTS_API_URL`; `.env.local` is gitignored and may contain the real values.
- `build.ts` inlines provider configuration into the browser bundle; rebuilding is required after changing it. Bundled API keys are visible to extension users.
- OpenRouter is the primary summary/chat provider when both OpenRouter values are set. NVIDIA is used as runtime and configuration fallback when `NVIDIA_API_KEY` is set. Summaries use `OPENROUTER_SUMMARY_MODEL` with reasoning disabled; chat uses `OPENROUTER_MODEL`.
- The build warns but succeeds when no AI provider is configured; summary and chat requests then fail at runtime.
