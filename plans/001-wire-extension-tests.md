# Plan 001: Wire the extension's existing test suite into scripts, CI, and docs

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat 854e386 -- apps/extension/package.json apps/extension/tests apps/extension/README.md apps/extension/AGENTS.md AGENTS.md .github/workflows/build-node.yml`
> This compares the planning commit with the current working tree, including
> uncommitted changes (the tree was already dirty when this plan was written).
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests / dx
- **Planned at**: commit `854e386`, 2026-11-16

## Why this matters

`apps/extension/tests/` already contains **28 passing `node:test` tests** covering the
TTS buffer, playback/seek behaviour, and the tl;dr panel. Nothing runs them: the package
has no `test` script, so the root `test` script and the only CI workflow skip the
extension entirely, and both `AGENTS.md` and `README.md` tell contributors (and agents)
that no tests exist. Every later plan in this folder depends on a trustworthy,
one-command verification gate; this plan creates it. The change is a few lines plus doc
corrections, and it makes the repo's green CI mean something for the extension.

## Current state

- `apps/extension/package.json` — package manifest; `scripts` has only `build`/`dev`:

```json
  "scripts": {
    "build": "bun run build.ts",
    "dev": "bun --watch run build.ts"
  },
```

- `apps/extension/tests/` — seven `node:test` files: `summary-on-demand.test.mjs`,
  `tts-buffer.test.mjs`, `tts-follow.test.mjs`, `tts-listen-animation.test.mjs`,
  `tts-playback-rate.test.mjs`, `tts-replay.test.mjs`, `tts-selection.test.mjs`.
  Run directly, they pass:

```text
$ cd apps/extension && node --test tests/*.test.mjs
ℹ tests 28
ℹ pass 28
ℹ fail 0
```

- Root `package.json` defines `"test": "pnpm run --parallel test"`. pnpm only runs the
  script in packages that declare it, so `apps/extension` is silently skipped today.
- `.github/workflows/build-node.yml` runs `pnpm run test` as its last step.
- `apps/extension/AGENTS.md:8` says:
  `- There are no configured test, lint, format, or typecheck scripts in this package.`
- Root `AGENTS.md:61-62` says (wrapped over two lines):
  `The web app and auth have no readr test suite (auth does); the extension also has no`
  `configured lint or type-check command.`
- `apps/extension/README.md`, final "Notes" bullet:
  `- There are no configured test, lint, format, or typecheck scripts.`

Repo conventions: scripts in this workspace run through pnpm/Bun (`build`/`dev` in this
package, `pnpm --filter <pkg> run <script>` elsewhere); commits are Conventional Commits
(`fix(extension): use working AI models and reasoning token budget`). Match both.

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Install | `pnpm install` (repo root) | exit 0 |
| Tests (package) | `pnpm --filter @boilerplate/extension run test` | exit 0, `pass 28` |
| Tests (file) | `cd apps/extension && node --test tests/tts-buffer.test.mjs` | exit 0 |
| Bundle | `cd apps/extension && bun run build` | exit 0, ends with `Build complete → dist/` |
| CI simulation | `pnpm run test` (repo root) | exits 0; output includes the extension tests |

Note: the extension has no lint or typecheck script, and root `biome.json:61-70`
disables Biome for `apps/extension/**`. Do not add lint/typecheck here (out of scope).

## Scope

**In scope** (the only files you should modify):

- `apps/extension/package.json` (add `test` script)
- `apps/extension/AGENTS.md` (correct the "no tests" claim)
- `apps/extension/README.md` (correct the "no tests" claim, document the command)
- `AGENTS.md` at the repo root (same correction)
- `.github/workflows/build-node.yml` **only** in the unlikely case that its test step
  enumerates packages instead of delegating to the root script — see Step 4. Prefer not
  touching it.

**Out of scope** (do NOT touch):

- Any file under `apps/extension/src/` — this plan is wiring only.
- The test files themselves — rewriting the tests is plan 002+ territory.
- `apps/web`, `apps/auth`, `packages/*` test setups.
- Adding a lint/typecheck toolchain for the extension.

## Git workflow

- Branch: `advisor/001-wire-extension-tests`.
- One commit: `test(extension): run the existing suite in scripts and CI`
  (Conventional Commits, body lines wrapped at 100 characters).
- Do NOT push or open a PR.

## Steps

### Step 1: Add the package `test` script

In `apps/extension/package.json`, add a `test` entry next to `build`/`dev`:

```json
  "scripts": {
    "build": "bun run build.ts",
    "dev": "bun --watch run build.ts",
    "test": "node --test tests/*.test.mjs"
  },
```

Use exactly `node --test tests/*.test.mjs`. `node --test tests/` fails on this Node
version (`Cannot find module …/tests`); the glob is the form that works. Rely on the
shell to expand the glob (pnpm runs scripts through `sh`).

**Verify**: `cd apps/extension && node --test tests/*.test.mjs` → `pass 28`, `fail 0`.

### Step 2: Verify pnpm and the root entry point pick it up

Run `pnpm --filter @boilerplate/extension run test` from the repo root.
Then run `pnpm run test` from the repo root and confirm the extension's tests appear in
the output (the web/auth suites may also run; their own results are not your
responsibility).

**Verify**: `pnpm --filter @boilerplate/extension run test` → `pass 28`.
`pnpm run test | grep -c "tests 28"` → at least `1`.

If `pnpm run test` fails for reasons unrelated to the extension (e.g. web/auth suites
need env vars), note it in your report and continue — the CI step already ran
`pnpm run test` before this change, so unrelated failures are pre-existing. Do NOT
modify other packages.

### Step 3: Correct the stale docs

Make these edits verbatim:

1. `apps/extension/AGENTS.md` — in `## Commands`, replace the line

   ```
   - There are no configured test, lint, format, or typecheck scripts in this package.
   ```

   with

   ```
   - Tests run on Node's built-in runner (`node --test tests/*.test.mjs`, or
     `pnpm --filter @boilerplate/extension run test`). There are no lint, format, or
     typecheck scripts in this package.
   ```
2. `apps/extension/README.md` — replace the final Notes bullet

   ```
   - There are no configured test, lint, format, or typecheck scripts.
   ```

   with

   ```
   - Tests use Node's built-in test runner (`node --test tests/*.test.mjs`). There are no
     lint, format, or typecheck scripts.
   ```

   and add a `## Tests` section right after `## Commands`:

   ```markdown
   ## Tests

   ```sh
   node --test tests/*.test.mjs
   ```

   The suite covers the progressive TTS buffer, playback/seek behaviour, and the tl;dr
   panel. It needs no browser, no network, and no build step.
   ```
3. Root `AGENTS.md` — replace the two lines

   ```
   The web app and auth have no readr test suite (auth does); the extension also has no
   configured lint or type-check command.
   ```

   with

   ```
   The web app has no readr test suite; auth and the extension do (the extension uses
   `node --test`). The extension has no configured lint or type-check command.
   ```

**Verify**: `grep -rn "There are no configured test" apps/extension AGENTS.md` → no
matches.

### Step 4: Confirm CI needs no edit

`.github/workflows/build-node.yml` already ends with `- run: pnpm run test`, and the
root script runs it in every package that declares `test`. Therefore Step 1 is sufficient.

**Verify**: `grep -n "pnpm run test" .github/workflows/build-node.yml` → one match.
Do not edit the workflow. If the workflow instead enumerates packages explicitly, add
`pnpm --filter @boilerplate/extension run test` after the existing test step — but only
in that case.

## Test plan

No new tests. The plan's whole point is that existing tests now run.

- Run `cd apps/extension && node --test tests/*.test.mjs` → 28 passing.
- Confirm one intentionally broken assertion is caught (sanity check that CI will notice):
  temporarily edit `tests/tts-buffer.test.mjs` to `assert.equal(1, 2)`, run the suite,
  confirm 1 failure, then **revert the edit** and confirm 28 passing again.
  (Revert with `git checkout -- apps/extension/tests/tts-buffer.test.mjs` — no other
  test-file changes are in scope.)

## Done criteria

Machine-checkable. ALL must hold:

- [ ] `pnpm --filter @boilerplate/extension run test` exits 0 with `pass 28`
- [ ] `grep -n '"test"' apps/extension/package.json` shows the new script
- [ ] `grep -rn "There are no configured test" apps/extension AGENTS.md` returns nothing
- [ ] `cd apps/extension && bun run build` still exits 0
- [ ] `git status --porcelain -- apps/extension/package.json apps/extension/AGENTS.md apps/extension/README.md AGENTS.md` lists only those four paths as
      modified (the rest of the working tree was already dirty; leave it alone)
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- `cd apps/extension && node --test tests/*.test.mjs` does not pass 28 tests at the start
  (baseline read: 28 pass — if it differs, something already changed).
- `pnpm --filter @boilerplate/extension run test` reports a missing `test` script after
  Step 1 (the filter name may be wrong — the package is named `@boilerplate/extension`).
- Making `pnpm run test` green appears to require touching `apps/web`, `apps/auth`, or
  any shared package — that is out of scope; report instead.

## Maintenance notes

- Any new test file must be added under `apps/extension/tests/` and named `*.test.mjs` to
  be picked up by the glob.
- Plans 002–004 add test files to this suite; keep the command in `package.json` and in
  both AGENTS/README files in sync if the location ever changes.
- The suite deliberately runs in plain Node with `vm` and source slicing. That is fragile
  (plan 007-territory), but it is the current contract — do not rewrite it here.
- When the extension eventually gains lint or typecheck, update the doc sentences this
  plan rewrites rather than adding new contradictory notes.
