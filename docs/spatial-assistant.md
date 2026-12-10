# Spatial assistant integration

The Spatial Data Explorer now has a native, dataset-aware assistant. It is designed for two related jobs:

- explain the selected dataset and current viewer state with explicit provenance;
- propose reversible viewer changes that a scientist reviews before anything is applied.

The browser remains authoritative for state. The assistant cannot execute arbitrary code, mutate Zarr data, or silently operate the viewer.

## Architecture

```text
Spatial Explorer (React)
  ├─ bounded dataset/view snapshot
  ├─ chat drawer + citations/artifacts
  └─ typed action validator → viewer adapters → undo
                │ same-origin /api, streamed NDJSON
                ▼
Spatial Express gateway
                │ internal HTTP
                ▼
ChatNOVA headless API (FastAPI)
  ├─ owner-scoped sessions/cancellation
  ├─ current-dataset metadata tools
  └─ optional Allen atlas + literature backend
```

Each prepared dataset contains `assistant-metadata.json` beside its Zarr groups. The sidecar records bounded gene, annotation, category, and image-channel vocabularies; expression and display semantics; capabilities; and optional dataset citations. It never contains cell polygons, per-cell arrays, expression matrices, or transcript coordinates.

The browser adds live state—selected dataset, layers, channels, annotations, genes, filters, and viewport—only when a message is sent or an action is checked. Catalogs carry their full count and digest when inline values are truncated.

## Local development

Start the safe metadata-only API from the sibling ChatNOVA repository:

```bash
cd ../abc_atlas_helper_chatbot
poetry install
ASSISTANT_AUTH_MODE=development poetry run run-assistant-api
```

Then start the explorer:

```bash
cd ../spatial-data-explorer
CHAT_API_URL=http://127.0.0.1:8081 \
DATA_DIR=tests/fixtures/synthetic-data \
bun run dev
```

Open the **Ask** control in the header. The committed fixture supports questions such as:

- “What am I looking at?”
- “Show a heatmap of GENEA and GENEB.”
- “Hide transcripts.”
- “Isolate the DAPI channel.”
- On the gallery, “Filter to Mouse” or “Load Synthetic Spleen.”

`ASSISTANT_BACKEND=context-only` is the default and requires no model or AWS credentials. It gives deterministic current-view explanations and exact-match viewer proposals. `ASSISTANT_BACKEND=bedrock-atlas` enables the existing Allen knowledge-graph and literature tools. The API deliberately excludes the legacy Python/dataframe and plotting REPLs.

### Test in a browser from Cedar

The GCP Cedar prototype uses the independent `chatnova-local-intent` sibling project and this explorer. Stage those two projects only. Keep the Amazon-licensed chatbot checkout off the cluster.

In the private session, the intent service listens on loopback port 8090. The explorer runs with `SPATIAL_HOST=127.0.0.1 PORT=3000 CHAT_API_URL=http://127.0.0.1:8090 DATA_DIR=tests/fixtures/synthetic-data bun server.js` after building. Forward the viewer from your computer to use your browser's WebGL rendering and the same-origin chat gateway.

```sh
cedar session attach "$CEDAR_SESSION" --workspace-name "$CEDAR_WORKSPACE" -- \
  -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3213:127.0.0.1:3000
```

Open the [forwarded viewer](http://127.0.0.1:3213/). In **Ask**, try “Filter to Mouse datasets.” Dismiss keeps both tissues visible, Apply leaves Synthetic Spleen, and Undo restores Synthetic Tonsil. The sibling README includes the model setup and the opt-in browser test. [Independent prototype runbook](../../chatnova-local-intent/README.md)

## Production configuration

Build and run the two services separately. Configure the explorer with:

| Variable | Purpose |
| --- | --- |
| `CHAT_API_URL` | Internal origin of the ChatNOVA API. Required to enable chat. |
| `CHAT_TRUST_AUTH_HEADERS=true` | Forward ALB OIDC identity headers. Set this only when a protected ALB is the sole ingress and overwrites caller-supplied headers. |
| `CHAT_API_TOKEN` | Optional server-held bearer credential for an additional upstream gateway. Browser authorization headers and cookies are never relayed. |

The ChatNOVA API defaults to `ASSISTANT_AUTH_MODE=proxy-header` and requires `x-amzn-oidc-identity`. Its container listens on port 8080; the local command defaults to 8081. The Express gateway streams responses without buffering and cancels the upstream request when the browser disconnects.

Do not expose a proxy-header deployment through an ingress that permits callers to supply the trusted identity header. For multiple ChatNOVA replicas, replace the bounded in-memory session repository with a shared `SessionRepository` implementation such as DynamoDB or Redis.

### Managed HISE/deckgl deployments

HISE's managed `deckgl` build template replaces this repository's `server.js`, so the custom Docker gateway is not present there. The deployment helpers now write a runtime discovery file and fail closed: with no configured route, the **Ask** control is hidden instead of sending requests to a missing endpoint.

To enable it, first have the platform ingress route a path on the visualization app's own authenticated origin to the assistant gateway/API. Then run the deployment with that path (not an absolute service URL):

```bash
SPATIAL_ASSISTANT_API_URL=/assistant-api python dev/end-to-end-test.py --deploy-only
```

The notebook reads the same variable. The client rejects cross-origin service URLs and embedded credentials. Provisioning that HISE/platform ingress route is an infrastructure prerequisite outside these repositories; do not point the browser at a private ALB or use development auth in production.

## Viewer action contract

The API can propose dataset/gallery filtering, layer visibility, image channel/contrast/gamma/viewport, cell annotation/category/style, and transcript display/score actions. Every proposal includes:

- an action ID and schema version;
- the dataset UUID and viewer revision used to create it;
- a human-readable reason;
- `requires_confirmation: true`;
- a strictly validated action payload.

The explorer revalidates the proposal against committed live state, rejects stale or ambiguous names, applies it through a slice-specific adapter, and keeps a bounded undo history. It reports the result to the API. Exact or case-insensitive-exact entity resolution is intentional; the assistant does not fuzzy-match a gene, cell category, channel, filter, or dataset into an action.

## Data preparation

The Xenium/Atera and CellDIVE preparation paths write sidecars automatically. To add or refresh sidecars for an existing app-ready directory:

```bash
python data/assistant_metadata.py /path/to/data_app_ready
```

Use `--expression-transform raw_counts`, `normalized_log1p`, `unknown`, or `not_applicable` only when that provenance is known. New Xenium outputs persist whether a real feature matrix was attached, preventing placeholder arrays from being advertised as scientific expression data.

Xenium expression rows are aligned to the surviving polygon/annotation rows while
the matrix is still sparse. `cells/X` keeps the historical `(cells, genes)` dense
contract, but preparation writes it in blocks of at most 65,536 rows × 8 genes
(2 MiB) and stores it in 65,536-row × 1-gene chunks. This bounds preparation
memory and prevents a one-gene browser request from downloading four neighboring
genes. The browser also coalesces selected genes that share an older five-gene
chunk and keeps a 16 MiB decoded LRU, so existing prepared datasets remain
compatible.

The cells Zarr attributes and assistant sidecar record the exact number and
fraction of expression rows missing during alignment and whether those rows were
zero-filled. Those facts are forwarded as `expressionMissingCellCount`,
`expressionMissingCellFraction`, and `expressionMissingCellsZeroFilled` in
bounded dataset metadata; they are independent of normalization provenance.

Optional manifest fields are:

```json
{
  "assistantCitations": [
    { "id": "study", "title": "Study title", "url": "https://example.org/study" }
  ],
  "assistantOntologyMappings": [
    { "annotation": "cell_type", "ontology": "CL", "version": "2026-01-01" }
  ]
}
```

Free-form metadata and catalogs are sanitized and size-bounded before serving. Sidecars are written with the same compact serialization used for their byte budget, and each chat context has a separate aggregate limit below the gateway request cap.

## Deliberate limits

The integrated assistant does not yet compute ROI summaries, differential expression, spatial neighborhoods, or arbitrary statistics. Gene-score overlays are the exception: they use the declared per-cell expression matrix and run in a cancellable Web Worker. Broader analyses need typed, cancellable server-side computations with declared transforms and result provenance; they should not be reintroduced through an unrestricted REPL. The sidecar marks these capabilities false so the assistant can disclose the limitation instead of inventing a result.

## Validation

```bash
# Explorer
bun run typecheck
bun run test
bun run build
bun run test:e2e

# ChatNOVA API
cd ../abc_atlas_helper_chatbot
poetry run python -m pytest -q tests/api
poetry run ruff check --no-fix src/allen_science_agent/api tests/api evals scripts/evaluate_spatial_intents.py
```

The integration plan records ten Human Lymph Node workflows and the results of the API, controller, data-preparation, and browser checks. The chatbot fork keeps the opt-in intent evaluation in `evals/`. [Human Lymph Node workflows](spatial-assistant-plan.md#human-lymph-node-workflows-and-expected-outcomes) · [Validation baseline](spatial-assistant-plan.md#recorded-baseline)
