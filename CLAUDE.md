# SpaceLab

Browser viewer for Xenium spatial transcriptomics: React + MUI sidebar over a deck.gl
canvas, with heavy geometry work in web workers (`src/workers/`). Datasets reach ~1M cells
and hundreds of millions to billions of transcripts, so per-cell and per-transcript work belongs in typed arrays and
workers, not on the main thread. More in `docs/development.md`.

## Commands

- `bun run typecheck` — tsc
- `bun run test` — vitest (unit tests sit next to the source as `*.test.ts`)
- `bun run lint` / `bun run lint:fix` — Biome
- `bun run icons` — regenerate `src/config/icons.json` after adding an Iconify icon
  (`icons.test.ts` fails otherwise)
- `bun run test:e2e` — Playwright (`tests/e2e/`)

Run typecheck, tests and lint before calling a change done.

## Conventions

- If you notice changes to a file that you did not make, it's because I made them. Never remove or revert changes that I made unless I explicitly ask you too. 
- Match the surrounding code's style and comment density; comments explain why, not what.
- Per-tissue UI state uses `usePerDatasetState` so switching tissues keeps settings.
- Update `docs/` when a user-facing behavior changes.
- Always check ui changes, even text, against playwright tests to catch failures early. 
- Don't commit unless asked.
- Any new code generation should be summarized in this way:
    [Why]
    Why are you making this change. Keep short, max one paragraph. 

    [What] 
    What did you change. Bulleted summarized list. 

    [Performance implications]
    This app is highly sensitive to performance, especially with >1 million cells and >1 billion transcripts. 
    Discuss any potential app performance implications of the changes in this section. 

    [Alternatives considered]
    Did you consider any alernatives? What were they? Keep this brief. 

    All of these should be brief and informative. No fluf or excessive jargon. 

