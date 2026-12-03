# Output: open-source readiness (v1)

Plan: `.claude/plans/open-source-readiness-v1.md`

## Done
- `1c83094 chore(repo): prepare the project for open source` (pushed to main):
  LICENSE (MIT), CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, issue forms + PR template,
  README rewrite (setup, Cloudflare deploy, env tables, unofficial Edge TTS warning),
  fork note in `apps/web/wrangler.jsonc`, `.claude/settings.local.json` untracked + ignored.
- Backup bundle: `/Users/upal/Desktop/personal/readr-backup-2026-11-06.bundle`.

## Skipped (owner decision)
- History purge of the NVIDIA key (`nvapi-Cl7O…`, commits 9aecb34/6d8ff7d). Key verified still
  active on 2026-11-06; owner chose to leave it (free tier). It is referenced by PR refs #2–#12,
  so a force-push could not have removed it anyway.

## Found, not fixed
- Extension NVIDIA fallback model `meta/llama-3.2-11b-vision-instruct` was retired 2026-11-05 (410).
