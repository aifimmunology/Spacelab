---
name: build
description: Build the spatial-app Docker image and run it locally with mounted test data to verify the image builds and the app serves on localhost:3000. Optionally accepts a host path to the data directory to mount (defaults to the user's standard test dataset). Use when the user asks to "build", "test the build", "build and run", "verify it builds", or otherwise wants to check the app end-to-end. This is the way to test the app — do NOT `bun install` or run the dev server to verify changes.
---

# Build + run the spatial-app Docker image

Verifies the **spatial-data-explorer** app by building its Docker image and running the
container against local test data, exactly as it runs in production. This is the
project's standard way to test changes end-to-end.

**This skill is the way to _verify_ the app for production** — the real build is
the multi-stage `Dockerfile` (it merges deps and builds with Bun), so use it to
confirm a change actually ships. Do NOT substitute the dev server for this
verification step.

For fast day-to-day iteration (hot reload), there is a separate dev-server
workflow — `cd home/workspace && DATA_DIR=<app_ready_dir> bun run dev` (see
"Local development" in the README). That's for editing; this Docker build is
still the source of truth before shipping.

## Inputs

- Optional argument: a **host path to the `*_app_ready` data directory** to mount.
  If provided, use it as `<DATA_PATH>` below. **Default** (no argument):
  `/Users/christian.lafrance/testing-grounds/spatial-data/pipeline_data_app_ready`.
  Expand `~` / make the path absolute before passing it to `-v`.

## Commands

Run both from the app root (`apps/spatial-data-explorer/`, where the `Dockerfile` is).

1. **Build the image:**
   ```bash
   docker build -t spatial-app .
   ```

2. **Run the container with test data** (substitute `<DATA_PATH>` with the argument
   if given, otherwise the default above):
   ```bash
   docker run -e DATA_DIR=/spatial_data_dir -p 3000:3000 \
     -v <DATA_PATH>:/spatial_data_dir \
     spatial-app
   ```

   The app and data serve at **http://localhost:3000/**.

## Steps

1. **Build.** Run the `docker build` command above from the app root. Stream the
   output. If the build fails (TypeScript errors, `vite build` failure, dependency
   install errors, etc.), stop and report the failing step + the relevant error
   lines — that's the verification result.

2. **Run.** On a successful build, start the container with the `docker run`
   command above. Run it in the background (it's a long-running server) and wait a
   few seconds for the Express server to start (look for the
   `deck.gl Express server running on http://0.0.0.0:3000` log line).

3. **Verify it's serving.** Confirm the app responds, e.g.:
   ```bash
   curl -fsS http://localhost:3000/health
   ```
   A healthy response (`{"status":"healthy",...}`) plus the served `index.html`
   means the image builds and the app runs with data. Report success with the
   localhost URL so the user can open it.

4. **Report.** State whether the build succeeded and whether the app is serving on
   http://localhost:3000/. If anything failed, include the error output.

## Notes

- The default host data path
  `/Users/christian.lafrance/testing-grounds/spatial-data/pipeline_data_app_ready`
  is the user's local `*_app_ready` dataset; a different one can be passed as the
  skill argument. The mounted path must exist for the app to show data — if it's
  missing, the build still validates but the app will have no tissues to load, so
  mention this (and double-check a user-supplied path before mounting).
- **Port 3000 in use / container name conflicts:** if `docker run` fails because
  the port is taken or a previous container is still up, stop the old container
  (`docker ps` → `docker stop <id>`) and retry, or tell the user.
- **Leaving it running:** the container keeps running after the skill finishes so
  the user can interact with the app. Mention how to stop it
  (`docker stop <container-id>`, found via `docker ps`).
- Rebuild (step 1) after any source change before re-running — the image bakes in
  the built frontend; a running container won't pick up edits.
