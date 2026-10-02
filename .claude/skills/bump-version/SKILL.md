---
name: bump-version
description: Bump the SpaceLab app version (patch by default; accepts "major"/"minor"/"patch" as an argument), update the CHANGELOG from the commits since the last version bump, commit, then push and open a PR. Use when the user asks to "update the version", "bump the version", "cut a release", or "version and readme".
---

# Bump version + update CHANGELOG + commit

Performs the project's standard version-bump action for the **SpaceLab** app:
bump the version in four files (plus `uv.lock`), add a CHANGELOG entry summarizing the work
since the last bump, commit — matching the existing `version, readme` commit
convention — then push the branch and open a pull request.

## Inputs

- Optional argument: `major`, `minor`, or `patch`. **Default: `patch`.**

## Files this touches (paths relative to the repo root)

- `package.json` — the `"version": "X.Y.Z"` field
- `src/config/constants.ts` — `export const APP_VERSION = 'X.Y.Z';`
- `py/pyproject.toml` — the `spacelab` PyPI package `version = "X.Y.Z"` (CI fails if it drifts from package.json)
- `pyproject.toml` — the data-prep pipeline `version = "X.Y.Z"`; then run `uv lock` so `uv.lock` records it
- `CHANGELOG.md` — the version changelog list (at the repo root)

## Steps

1. **Read the current version** from `package.json` (`"version"`). Confirm
   `src/config/constants.ts` `APP_VERSION` matches; if they differ,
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

4. **Update the four version files** with exact string replacements:
   - `package.json`: `"version": "<CURRENT>"` → `"version": "<NEXT>"`
   - `constants.ts`: `export const APP_VERSION = '<CURRENT>';` → `... = '<NEXT>';`
   - `py/pyproject.toml`: `version = "<CURRENT>"` → `version = "<NEXT>"`
   - `pyproject.toml`: `version = "<CURRENT>"` → `version = "<NEXT>"`, then `uv lock`

5. **Add the CHANGELOG entry.** In `CHANGELOG.md`, insert a new section at the
   top of the version list, immediately above the current top entry (the first
   `### X.Y.Z` heading, below the file's intro header):
   ```markdown
   ### <NEXT>
   - <bullet>
   - <bullet>
   ```
   Keep the existing entries unchanged. The README's `## Versions` section just
   links to `CHANGELOG.md`, so it does not need editing.

6. **Commit** the six files (do not stage unrelated changes) on the current
   branch:
   ```bash
   git add package.json src/config/constants.ts py/pyproject.toml pyproject.toml uv.lock CHANGELOG.md
   git commit -m "version, readme

   Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
   ```

7. **Push and open a pull request.** Push the current branch to the remote, then
   open a PR against the default branch (`main`):
   ```bash
   git push -u origin HEAD
   gh pr create --base main --title "v<NEXT>" --body "$(cat <<'EOF'
   <the changelog bullets added in step 5>

   🤖 Generated with [Claude Code](https://claude.com/claude-code)
   EOF
   )"
   ```
   - **Title:** `v<NEXT>` (or a short one-line release summary).
   - **Body:** the changelog bullets just added, ending with the trailer above.
   - The release commit may be the only thing on the branch, or it may sit on top
     of feature work — either way the PR represents the whole branch's diff vs.
     `main`.
   - **If a PR for this branch already exists,** `gh pr create` will say so; in
     that case capture the existing PR URL (the new commit was already pushed to
     it) instead of creating a duplicate, and consider updating its body.
   - Target only the default branch (`main`) unless the user says otherwise;
     never force-push.

8. **Report** the new version, the changelog bullets added, the commit hash, and
   the PR URL.

## Notes

- **Release pin (git tag + GitHub Release).** These are created automatically —
  do NOT tag by hand. When the version bump merges to `main`, the `release.yml`
  workflow tags that commit `v<NEXT>` and publishes a GitHub Release with notes
  taken from the `CHANGELOG.md` section for `<NEXT>`. So make sure the CHANGELOG
  entry (step 5) is accurate — it becomes the public release notes. (Bump PRs
  target `main`; the tag is cut on merge to `main`.)
- Keep the commit message exactly `version, readme` (plus the co-author trailer)
  to match the project's history.
- Only touch these six files (the four version files, `uv.lock`, `CHANGELOG.md`);
  leave any other working-tree changes untouched.
- Pushing and opening the PR are part of this skill's flow — invoking the skill is
  the authorization. If the branch is the default branch (`main`) itself,
  stop and ask the user to provide/confirm a feature branch first rather than
  committing the bump directly to it.