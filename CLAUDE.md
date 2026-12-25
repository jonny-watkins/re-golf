# Claude Code instructions

The rules for this repository are shared by every AI tool and live in
`AGENTS.md`:

@AGENTS.md

Claude Code specifics: `.claude/settings.json` runs the guard hook
(`scripts/hooks/guard.mjs`) before every edit and command, and the commit
review hook (`scripts/hooks/commit-review.mjs`) on every `git commit`. Add
rules to `AGENTS.md`, not here.
