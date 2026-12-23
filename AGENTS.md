# editthisaudio

please, just edit this audio. a tiny audio editor that runs in your
browser: cut, fade, paste, save. no upload, no account.

Rules for coding agents. `CLAUDE.md` only imports this file. What it
does and how to run it are in [README.md](./README.md).

```bash
npm run dev                   # vite, reloads
npm run lint && npm run build # before finishing
npm start                     # what `npx editthisaudio` runs
```

There are no tests. `editthisaudio.mjs` and `lib/` are the command
that serves `dist/`; `src/` is the editor.

## Rules

- No comments in code. Lint refuses them (`local/no-comments`). Only
  what a tool reads stays: eslint directives, `@ts-expect-error`, the
  shebang.
- No em dash or en dash anywhere, and no hyphen joining two parts of
  a sentence: a comma, a colon or a new sentence. Lint refuses the two
  characters (`local/no-dashes`).
- Markdown is `README.md`, `AGENTS.md` and `CLAUDE.md`. Never create
  another, and never write documentation unless the owner asks.
- Follow the file you are in: no semicolons, single quotes, trailing
  commas. Do not reformat what you are not changing.
- No empty block. Never ignore an error: log it with
  `console.error('[area] what failed', err)` or do not catch it.
- The audio never leaves the computer: no upload, no analytics.
- Edits are pure: they take an `AudioBuffer` and return a new one, so
  undo and redo are a stack of buffers (`src/lib/audio.ts`).
- Texts read like a person wrote them: short and plain.
- Never `npm publish` or bump the version unless asked.

## Commits

A short lowercase first line, `area: what changed`. Then a blank
line and a body in plain sentences: what was wrong or wanted, what
changed, what was left out.
