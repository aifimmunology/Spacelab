---
name: bump-version
description: Bump the spatial-react app version (patch by default; accepts "major"/"minor"/"patch" as an argument), update the README changelog from the commits since the last version bump, and commit. Use when the user asks to "update the version", "bump the version", "cut a release", or "version and readme".
---

# Bump version + update README + commit

Performs the project's standard version-bump action for the **spatial-react** app:
bump the version in two files, add a README changelog entry summarizing the work
since the last bump, and commit — matching the existing `version, readme` commit
convention.

## Inputs

- Optional argument: `major`, `minor`, or `patch`. **Default: `patch`.**

## Files this touches (paths relative to the app root `apps/spatial-react/`)

- `package.json` — the `"version": "X.Y.Z"` field
- `home/workspace/src/config/constants.ts` — `export const APP_VERSION = 'X.Y.Z';`
- `README.md` — the `## Versions` changelog list

## Steps

1. **Read the current version** from `package.json` (`"version"`). Confirm
   `home/workspace/src/config/constants.ts` `APP_VERSION` matches; if they differ,
   stop and tell the user.

2. **Compute the next version** by incrementing the requested part (default
   `patch`): `major` → `X+1.0.0`, `minor` → `X.Y+1.0`, `patch` → `X.Y.Z+1`.

3. **Find the changes since the last bump.** Identify the commit that introduced
   the current version, e.g.:
   ```bash
   git log -S "\"version\": \"<CURRENT_VERSION>\"" --oneline -- package.json
   ```
   Then list the commits on top of it:
   ```bash
   git log --oneline <that-commit>..HEAD
   ```
   (If nothing is found, fall back to `git log --oneline` since the most recent
   `version, readme` commit.) Read the commit subjects (and diffs if a subject is
   vague) and group them into a few concise, user-facing bullet points. Prefix
   data-pipeline changes with `Data prep:` to match existing entries.

4. **Update the two version files** with exact string replacements:
   - `package.json`: `"version": "<CURRENT>"` → `"version": "<NEXT>"`
   - `constants.ts`: `export const APP_VERSION = '<CURRENT>';` → `... = '<NEXT>';`

5. **Add the README changelog entry.** Insert a new section at the top of the
   version list, immediately under the `## Versions` heading and above the current
   top entry:
   ```markdown
   ### <NEXT>
   - <bullet>
   - <bullet>
   ```
   Keep the existing entries unchanged.

6. **Commit** the three files (do not stage unrelated changes) on the current
   branch:
   ```bash
   git add package.json home/workspace/src/config/constants.ts README.md
   git commit -m "version, readme

   Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
   ```

7. **Report** the new version, the changelog bullets added, and the commit hash.
   Do not push or open a PR unless the user asks.

## Notes

- Keep the commit message exactly `version, readme` (plus the co-author trailer)
  to match the project's history.
- Only bump these three files; leave any other working-tree changes untouched.