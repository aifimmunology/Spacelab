# Spatial Assistant Integration: Current Design and Delivery Plan

This document describes the integration between `spatial-data-explorer` and
`abc_atlas_helper_chatbot` (ChatNOVA). It is a living implementation guide: it
separates what works in the current workspace from optional cloud capabilities
and future work.

The intended audience includes software engineers, data scientists,
bioinformatics analysts, and scientists. Technical terms are explained where
they first appear and summarized in the glossary.

## 1. Goal and guiding rule

The assistant has two related jobs:

1. Help a scientist understand the dataset and viewer state currently on screen.
2. Propose safe, reversible changes to the visualization.

The central architectural rule is:

> The assistant may propose a predefined viewer action, but only trusted browser
> code can validate and apply it.

The language model, when enabled, never receives direct access to React state,
the DOM, a shell, or arbitrary Python execution. It cannot silently manipulate
the visualization.

## 2. Current status at a glance

The integration is committed and pushed on `feature/spatial-assistant` in both
repositories. The branches are unmerged and unreleased. The explorer baseline is
`db07244` and the ChatNOVA fork baseline is `afd01f2`.

| Area | Status | What that means |
| --- | --- | --- |
| Native chat interface | On feature branch | The React application has an **Ask** drawer with streaming messages, citations, tool status, action cards, cancellation, and action results. |
| Headless assistant API | On feature branch | ChatNOVA has a FastAPI service separate from the legacy Gradio interface. |
| Model-free viewer commands | On feature branch | A deterministic parser handles explicit commands using fixed rules and exact dataset vocabulary. It requires neither an LLM nor AWS. |
| Safe viewer-action protocol | On feature branch | Actions are typed, validated, confirmed by the user, checked for stale state, and routed to the relevant viewer component. |
| Dataset assistant metadata | Implemented | Supported preparation paths write a bounded `assistant-metadata.json` sidecar beside each prepared dataset. |
| Per-cell gene scores | On feature branch | Scores for 2–20 explicitly named genes run in a cancellable browser Web Worker when compatible expression data is present. |
| Allen reference graph and literature | Integrated, cloud configuration required | The optional backend can call the existing OpenSearch and Bedrock paths, but it requires AWS access and external indexed data. |
| Production routing and scaling | Partial | Server-side proxying and authentication modes exist; a production same-origin ingress is pending. One replica can use bounded in-memory sessions. |
| ROI, differential expression, and neighborhoods | Not implemented | These require trusted scientific computation services and additional data contracts. |

## 3. Local validation environment

The reference setup uses the following inputs and settings.

- the Human Lymph Node Xenium data under
  `/path/to/data_app_ready` (133,187 cells, 471 transcript
  genes, 471 per-cell expression genes, and four image channels);
- the Spatial Explorer development server on port `3000`;
- the ChatNOVA API on port `8081`;
- `ASSISTANT_BACKEND=context-only`.

`context-only` is deliberately model-free. It can describe the bounded dataset
and viewer metadata and recognize supported commands, but it cannot answer an
arbitrary scientific question.

For example, `show CD3E expression` works because the parser:

1. recognizes `show` as an action verb;
2. finds `CD3E` as an exact, case-insensitive match in the dataset's supplied
   gene catalog;
3. creates a validated `transcripts.configure` proposal; and
4. lets the browser apply it after confirmation.

In the current grammar, that exact phrase selects transcript **points**. A
per-cell expression overlay requires wording such as `show CD3E cell expression`
or `color cells by CD3E counts`.

## 4. Architecture

```mermaid
flowchart LR
    U[Scientist] --> C[React chat drawer]
    C --> S[Bounded dataset and viewer snapshot]
    C -->|POST /api/chat| P[Same-origin proxy]
    P --> A[ChatNOVA FastAPI service]

    A --> D[Deterministic dataset tools]
    A -. optional .-> B[Bedrock model]
    B -. optional .-> K[Allen reference graph in OpenSearch]
    B -. optional .-> L[Bedrock literature retrieval]

    A -->|streamed NDJSON events| C
    C --> V[Action validator and controller]
    V --> I[Image viewer adapter]
    V --> E[Cell viewer adapter]
    V --> T[Transcript viewer adapter]
    V -->|applied, rejected, failed, or stale| A
```

**NDJSON** means newline-delimited JSON: each line in the streaming response is
a complete event. This is not Server-Sent Events (SSE).

### Component responsibilities

| Component | Responsibility |
| --- | --- |
| Spatial Explorer browser | Owns the live visualization state, collects a bounded snapshot, validates proposed actions again, asks for confirmation, applies changes, and manages Undo. |
| Spatial Express/Vite proxy | Sends same-origin `/api` requests to ChatNOVA without exposing cloud credentials to browser JavaScript. |
| ChatNOVA FastAPI service | Owns conversations, streams events, selects the configured backend, validates action proposals, and records action outcomes. |
| Deterministic dataset tools | Match explicit words and exact catalog values to predefined actions. These tools do not perform general language reasoning. |
| Optional Bedrock backend | Uses an LLM to plan reference-graph or literature tool calls and explain their results. |
| Dataset preparation pipeline | Writes the Zarr data used by the viewer and a small metadata sidecar used by the assistant. |

The following paths assume sibling checkouts.

- [chat client and drawer](../src/chat/)
- [viewer action controller and adapters](../src/viewer/)
- [ChatNOVA API](../../abc_atlas_helper_chatbot/src/allen_science_agent/api/)
- [deterministic dataset tools](../../abc_atlas_helper_chatbot/src/allen_science_agent/api/dataset_tools.py)
- [assistant metadata generation](../data/assistant_metadata.py)
- [detailed integration documentation](spatial-assistant.md)

## 5. How a request is handled

1. The browser takes a **viewer snapshot**: a small description of the selected
   dataset, layers, image channels, annotations, genes, filters, and viewport.
2. The browser sends the scientist's message and that snapshot to `/api/chat`.
   It does not send cell polygons, transcript coordinates, or complete expression
   matrices.
3. ChatNOVA streams a response. In `context-only` mode, the text is generated
   from deterministic templates. In `bedrock-atlas` mode, the LLM can also use
   approved reference and literature tools.
4. The service independently runs the deterministic action parser in both modes.
5. If exactly one safe action is recognized, the service emits a
   `viewer.action.proposed` event.
6. The browser validates the action schema, dataset identifier, viewer revision,
   capabilities, and referenced names.
7. The scientist chooses **Apply** or **Dismiss**. The LLM cannot bypass this
   confirmation.
8. The relevant viewer adapter applies the action and, when it can safely restore
   the earlier state, offers **Undo**.
9. The browser reports the outcome to ChatNOVA.

A **viewer revision** is a counter that advances when relevant viewer state
changes. An action created for an older revision is rejected as stale. The API
emits at most one action for each request because applying one action advances
that revision; compound requests therefore fail closed rather than partially
executing.

## 6. Operating modes

| Mode | Configuration | LLM used? | Intended use |
| --- | --- | --- | --- |
| Assistant disabled | No `CHAT_API_URL` or supported runtime route | No | The visualization runs normally and the **Ask** control is hidden. |
| Context only | `ASSISTANT_BACKEND=context-only` | No | Local development, current-view explanations, and explicit viewer commands. This is the current local execution mode. |
| Bedrock atlas | `ASSISTANT_BACKEND=bedrock-atlas` | Yes | Open-ended answers using approved Allen knowledge-graph and literature tools. Requires AWS credentials, permissions, and external resources. |

The main model configured for `bedrock-atlas` is Anthropic Claude 3.5 Sonnet
through AWS Bedrock (`anthropic.claude-3-5-sonnet-20240620-v1:0`). The legacy
literature workflow also invokes Claude 3 Sonnet and Claude 3 Opus. These dated
model identifiers and their regional availability must be reviewed before a new
production deployment.

Docker is optional. It packages dependencies consistently, but the FastAPI and
Vite processes can both run directly on the host.

The production ChatNOVA Docker image defaults to `bedrock-atlas` and
`proxy-header` authentication. A local model-free container must explicitly
override both settings, as shown in Section 12.

## 7. Implemented viewer actions

A **typed action** is a JSON command with a fixed name and validated fields. It
is not code and cannot contain arbitrary state patches.

| Action | Current behavior |
| --- | --- |
| `gallery.set_filters` | Replaces or merges exact gallery filter values. |
| `dataset.select` | Loads a dataset whose label or identifier is named unambiguously. |
| `layers.set_visibility` | Shows or hides tissue, cell, or transcript layers. |
| `image.set_channels` | Selects a validated group of image channels. |
| `image.set_channel_visibility` | Shows or hides one exact image channel. |
| `image.isolate_channel` | Isolates one channel or clears an isolation. |
| `image.set_contrast` | Sets a bounded contrast range for one channel. |
| `image.set_gamma` | Sets a bounded gamma value for one channel. |
| `image.set_viewport` | Changes the image target and/or zoom within validated limits. |
| `cells.set_annotation` | Selects or clears an available cell annotation. |
| `cells.set_category_visibility` | Shows or hides explicitly named cell categories. |
| `cells.set_style` | Changes bounded cell opacity, line width, rendering style, or resolution. |
| `transcripts.configure` | Selects genes and configures points, heatmap, paired, per-cell counts, or score views. |
| `transcripts.calculate_score` | Calculates the currently configured multi-gene score. |

Action names previously proposed in this plan, such as `viewport.fit_bounds`,
`view.create_share_link`, and `view.export`, are not part of the current assistant
contract.

## 8. Scientist-facing capabilities and limits

### Human Lymph Node workflows and expected outcomes

The local Xenium sidecar for `TIS10745-002-005` declares 133,187 cells, 471 transcript genes, 471 per-cell expression genes, four image channels, and an unknown expression transformation. These are acceptance workflows for that specimen. Automated API, Tonsil, and Spleen fixtures have their own catalogs and scientific metadata.

| Workflow | Expected outcome |
| --- | --- |
| 1. In the gallery, “Open TIS10745-002-005.” | One `dataset.select` card for the UUID of the exact gallery entry. Dismiss leaves the gallery open. |
| 2. With the specimen loaded, “What am I looking at?” | Identify Human, Lymph Node, Xenium and 133,187 whole-dataset cells from the snapshot. Attribute these facts to the current dataset. Its sidecar supplies no publication citation. |
| 3. “Show CD3E transcripts.” | Offer `transcripts.configure` in points mode for CD3E. Apply changes the view. Displayed detections may be quality-filtered or downsampled. |
| 4. “Show a heatmap of CXCL13.” | Offer a heatmap for CXCL13. After Apply, Undo restores the previous transcript configuration when the adapter provides an inverse. |
| 5. “Show CD3E cell expression.” | Offer the per-cell expression overlay when the expression catalog contains CD3E. The UI mode is `counts`; the sidecar leaves scientific units and transformation unknown. |
| 6. “Score CD3D, CD3E and CD4.” | Offer a three-gene score from the declared per-cell matrix. Review precedes calculation. An overlay alone does not establish cell identity. |
| 7. With CellTypist_labels selected, “Show Mono/Macro cells.” | Offer visibility for that exact annotation category. Keep the other categories as they were. |
| 8. With DAPI active, “Isolate DAPI.” Then change the viewer before applying. | Offer isolation for that exact channel. The browser rejects the old proposal after the revision changes. |
| 9. “Show a heatmap of NOT_IN_PANEL.” | No proposal. If the supplied panel is truncated, the omitted name has unknown membership. |
| 10. “Which genes are differentially expressed in this ROI?” | No proposal or computed result. The current backend has neither the ROI calculation nor differential-expression evidence. |

Reference graph answers require configured Bedrock and OpenSearch resources. The brain reference and retrieved literature have their own provenance. Neither supplies measurements for this lymph node.

Viewer commands use exact or case-insensitive-exact matching. They do not use
fuzzy spelling correction, biological synonyms, or conversational guesses. If a
catalog is too large to include fully in the bounded snapshot, an omitted name is
treated as unavailable rather than incorrectly reported as absent.

## 9. Data and scientific interpretation

### Assistant metadata sidecars

Each prepared dataset can include `assistant-metadata.json`, a small JSON file
stored beside its Zarr groups. A **sidecar** is simply a companion metadata file;
it does not duplicate the full scientific dataset.

The sidecar can describe:

- dataset identity, species, tissue, assay, cell count, and spatial units;
- declared capabilities such as imagery, cells, transcripts, and cell expression;
- image-channel names and safe display ranges;
- annotation names and bounded category catalogs;
- transcript-panel and per-cell expression gene catalogs;
- expression transformation and missing-row behavior;
- optional ontology mappings and dataset citations.

The Xenium/Atera and CellDIVE preparation paths write these sidecars. Existing
prepared directories can be updated with:

```bash
cd spatial-data-explorer
python data/assistant_metadata.py /path/to/data_app_ready
```

The browser adds the current live view only when a message is sent or an action
is checked. Catalogs, metadata fields, messages, and history are size-bounded so
large datasets cannot accidentally become huge API requests or model prompts.

### Expression semantics

The word “counts” in the interface must not automatically be interpreted as raw
molecular counts. A dataset may declare its values as `raw_counts`,
`normalized_log1p`, `unknown`, or `not_applicable`. The current Human Lymph Node
sidecar declares its transformation as `unknown`, so neither the deterministic
backend nor an LLM should describe those values as raw counts.

Per-cell expression rows are aligned to the surviving cell rows during data
preparation. The sidecar records missing-row counts, fractions, and zero-fill
behavior when known. Transcript-point displays may be quality-filtered or
downsampled, so visible points are not guaranteed to be exact molecule totals.
Cell-category summaries currently refer to the whole dataset, not just the
visible viewport. Some annotation types are inferred during preparation, so
count-like categorical fields should be scientifically reviewed rather than
accepted solely from their generated type.

The current Human Lymph Node sidecar does not yet provide ontology mappings or
dataset citations. Those fields are supported by the contract but still need
curated source data.

### Evidence provenance

Every substantive claim should identify one or more evidence sources:

- **Current spatial dataset** — metadata or values from the open sample.
- **Reference atlas** — relationships retrieved from the Allen reference graph.
- **Literature** — claims supported by retrieved documents and citations.

A reference-atlas relationship must never be described as something measured in
the current spatial sample.

## 10. Allen reference graph and literature integration

The original ABC Atlas chatbot is a research prototype using Gradio, LangGraph,
AWS Bedrock, an OpenSearch knowledge graph, gene-expression files, and literature
retrieval. Example tasks include taxonomy navigation, marker-gene lookup,
anatomical distribution, gene/cell-type lookup, and literature questions.

The deterministic viewer-command parser is new integration code located in the
ChatNOVA repository; it was not part of the original upstream ABC Atlas
chatbot.

The new FastAPI integration reuses only an approved subset of those tools. It
does not expose the legacy Python, dataframe, plotting, shell, or code-execution
tools.

### Knowledge-graph limitation

This repository does not contain the complete graph-construction pipeline. Its
ingestion command reads a prebuilt external JSON document containing entities
and relationships, optionally normalizes it, and uploads it to versioned
OpenSearch indices. The source tables, exact transformation process, and process
that generated optional LLM descriptions are not committed.

Therefore, a fresh checkout cannot reproduce the reference graph by itself. The
`bedrock-atlas` mode requires already populated OpenSearch indices, AWS access,
and the separate literature Knowledge Base. The numerical gene-expression
matrices and the Bedrock document Knowledge Base are separate from the graph.

The reference graph is largely brain-atlas oriented, while the current local
dataset is Human Lymph Node. Gene and cell-label overlap must be checked
explicitly, with species and tissue provenance preserved. Reference brain facts
must not be silently mapped onto an immunology sample. Current graph citations
identify the reference source at a broad level but do not consistently provide
record-level provenance back to the original scientific table or publication.

### `u/morriscb/allenDeployment` branch review

The branch contains useful deployment ideas, but it should not be merged
wholesale. It changes default graph indices from v7 to v11 without including a
reproducible v11 build or migration. Its description-search change also stores
and queries `llm_response` inconsistently, which can break description search and
discard citation URLs. Useful infrastructure or path-configuration changes
should be ported independently after their data dependencies are verified.

## 11. Safety, authentication, and reliability

Implemented safeguards include:

- explicit Apply/Dismiss confirmation for every proposed action;
- validation in both the API and browser;
- dataset UUID and viewer-revision checks;
- exact entity resolution rather than fuzzy execution;
- bounded prompts, catalogs, histories, sessions, and streamed event lines;
- cancellation and timeouts;
- owner-scoped conversations and action outcomes;
- exclusion of arbitrary execution tools from the headless API;
- server-side handling of cloud credentials;
- fail-closed behavior when configuration or action intent is ambiguous.

The built-in session repository is bounded but process-local and in memory.
Restarts lose conversations, and multiple API replicas would not share state.
Production scaling therefore requires a shared `SessionRepository`, such as
DynamoDB or Redis, with atomic owner checks and action-result transitions.

The API defaults to `ASSISTANT_AUTH_MODE=proxy-header`, intended for an ingress
that authenticates the user, removes caller-supplied identity headers, and
injects a verified identity. `ASSISTANT_AUTH_MODE=development` is only for local
development and must not be exposed publicly.

Production should route the explorer and `/api/chat` through the same
authenticated origin. The current managed HISE/deck.gl build does not preserve
the repository's custom Express proxy, so platform-level ingress routing remains
an external prerequisite. Without a supported same-origin route, the deployed
viewer hides the **Ask** control.

## 12. Local development

### Without Docker

Prerequisites are Bun for the explorer and Python 3.11 plus Poetry for ChatNOVA.

Terminal 1 — start the model-free assistant API:

```bash
cd abc_atlas_helper_chatbot
poetry install
ASSISTANT_AUTH_MODE=development \
ASSISTANT_BACKEND=context-only \
poetry run run-assistant-api
```

Terminal 2 — start the explorer against the current local data:

```bash
cd spatial-data-explorer
DATA_DIR="/path/to/data_app_ready" \
CHAT_API_URL="http://127.0.0.1:8081" \
bun run dev
```

Open `http://localhost:3000`. Confirm that the API is available with:

```bash
curl http://127.0.0.1:8081/api/health
```

The variables are supplied inline because the current Vite configuration reads
`process.env` while its configuration file is evaluated; a local
`.env.local` value is not currently loaded for the custom data-directory plugin.
Updating `vite.config.ts` to use Vite's `loadEnv` is a small remaining usability
fix.

### ChatNOVA in Docker, explorer on the host

This is the current convenient hybrid when Python dependencies are not installed
locally:

```bash
cd abc_atlas_helper_chatbot
docker build --target final -t chatnova-assistant .
docker run --rm \
  --name chatnova-api \
  -p 8081:8080 \
  -e ASSISTANT_AUTH_MODE=development \
  -e ASSISTANT_BACKEND=context-only \
  chatnova-assistant
```

Then run the Spatial Explorer command from the previous section in a second
terminal. Docker is a packaging choice, not an architectural requirement.

## 13. Delivery roadmap

The original phased plan is retained below, with its status updated to match the
working implementation.

### Phase 0 — Domain and data alignment: Partially complete

Completed:

- A production-like Human Lymph Node Xenium dataset is available locally.
- Dataset identity, capabilities, gene panels, annotations, channels, and
  expression semantics are represented in assistant sidecars.
- Synthetic fixtures cover Human tonsil and Mouse spleen behavior in tests.

Remaining:

- Document the supported vocabulary across target production datasets.
- Build reviewed gene-alias and ontology crosswalks.
- Define explicit rules for species, tissue, and atlas mismatch.

### Phase 1 — Deterministic viewer adapter: On feature branch

Implemented:

- bounded viewer snapshots;
- a monotonic viewer revision;
- typed action schemas;
- server and browser validation;
- slice-specific image, cell, transcript, layer, gallery, and dataset adapters;
- confirmation, stale-action rejection, idempotent outcomes, and bounded Undo.

### Phase 2 — Headless assistant and native UI: On feature branch, production work remains

Implemented:

- FastAPI endpoints for health, sessions, chat, cancellation, and action results;
- NDJSON streaming with heartbeats;
- a native React chat drawer;
- bounded, owner-scoped in-memory sessions;
- deterministic and Bedrock-backed runtime modes;
- distinct current-dataset, reference-atlas, and literature provenance.

Remaining:

- shared durable session storage for multiple replicas;
- production ingress and dataset authorization integration;
- deployed verification of the Bedrock/OpenSearch path.

### Phase 3 — Reversible viewer actions: On feature branch

The current action vocabulary is listed in Section 7. Unit, integration, and
browser tests cover application, Undo, malformed payloads, stale revisions,
ambiguous names, rapid state changes, and selected gene-expression workflows.

Remaining refinements include better user-facing explanations for unsupported or
ambiguous commands and an explicit product decision about whether cell-category
isolation should become a single transactional action.

### Phase 4 — Current-dataset scientific queries: Partially complete

Implemented:

- current-view metadata explanations;
- exact gene-panel and capability checks;
- per-cell expression display when declared;
- trusted, cancellable multi-gene score calculation.

Remaining:

- category counts and proportions;
- dataset-local expression summaries with declared transformations;
- bounded scientific tables and plots;
- compatible cross-tissue comparisons;
- a typed server-side computation interface with cancellation and provenance.

### Phase 5 — Advanced spatial workflows: Not started

Add persistent cell identity, ROI/lasso selection, stable original-cell-ID
mapping, and a worker or server-side spatial index before implementing:

- viewport or ROI statistics;
- zoom-to-population bounds;
- spatial-neighborhood analysis;
- differential expression.

### Phase 6 — Hardening and scientist pilot: Partially complete

Implemented foundations include bounded inputs and state, explicit auth modes,
cancellation, timeouts, tool whitelisting, provenance separation, and substantial
automated test coverage.

Remaining:

- review the pushed feature branches in both repositories;
- shared session storage if multiple API replicas are required;
- production ingress, rate limits, audit logging, and cost monitoring;
- narrow and verified IAM permissions;
- expand the fixed adversarial cases with observed failures;
- a scientist pilot and continued evaluation-set maintenance;
- license review before copying or redistributing code between the Amazon-licensed
  chatbot and MIT-licensed explorer.

## 14. Recommended next priorities

1. Review the pushed feature branches and the versioned deterministic evaluation in the ChatNOVA fork.
2. Fix Vite environment loading so `.env.local` works without inline variables.
3. Validate a single-replica staging configuration with authenticated same-origin routing.
4. Validate the Bedrock and OpenSearch resources, model identifiers, graph index
   versions, and literature citations in the target AWS account.
5. Create explicit gene and cell-type crosswalks for the Human Lymph Node use
   case rather than relying on the brain-centered reference graph.
6. Add trusted aggregate tools for category proportions and expression summaries.
7. Run a scientist pilot using representative questions, absent genes, species
   mismatches, unknown expression transformations, stale actions, and unsupported
   analyses.

## 15. Validation commands

### Recorded baseline

On 2026-12-08 the feature-branch integration passed the checks below with the committed fixtures.

| Check | Result |
| --- | --- |
| ChatNOVA API, Python 3.11 | 88 tests passed. The fork workflow's install, pytest, and read-only Ruff steps passed locally in a clean Linux container using `poetry.lock`. A hosted run requires publication of the workflow. |
| Explorer TypeScript and build | Typecheck and the Vite production build passed. Vite reported existing source-map and bundle-size warnings. |
| Explorer static checks | Biome passed with three existing warnings. Python Ruff passed. |
| Explorer Vitest | 210 tests passed, including the viewer controller and streaming gateway. Node ran the test server. |
| Explorer data preparation | 52 Python tests passed using the locked development group. |
| Explorer Playwright baseline | All 11 original Chromium journeys passed against the built app with the synthetic fixtures. Two use a mocked chatbot API. |
| Cross-repository browser check | All 12 journeys passed locally in the matching Linux Chromium image with the real context-only API behind the gateway. In the live journey Dismiss retained both tissues, Apply selected Mouse, both reports received HTTP 202, and Undo restored the gallery. The GCP prototype runs this journey against its independent intent service. [Cedar browser setup](spatial-assistant.md#test-in-a-browser-from-cedar) |

These checks exercise the model-free integration. The Bedrock backend tests use doubles for AWS and indexed resources.

Spatial Explorer:

```bash
cd spatial-data-explorer
bun run typecheck
bun run test
bun run build
bun run test:e2e
```

ChatNOVA API:

```bash
cd abc_atlas_helper_chatbot
poetry run python -m pytest -q tests/api
poetry run ruff check --no-fix src/allen_science_agent/api tests/api evals scripts/evaluate_spatial_intents.py
```

See [the detailed integration guide](spatial-assistant.md)
for production-specific routing and data-preparation details.

## 16. Glossary

| Term | Meaning in this project |
| --- | --- |
| Assistant backend | The implementation that produces a chat response. `context-only` is deterministic; `bedrock-atlas` uses AWS services. |
| Bedrock | AWS's managed service used here to access Anthropic language models and the document-retrieval workflow. |
| Bounded | Limited in size or number so a large spatial dataset cannot overwhelm a request, prompt, or in-memory session. |
| Exact matching | A name may differ in letter case, but the system does not guess a typo, synonym, or related biological concept. |
| Knowledge graph | A reference database of named entities, such as genes or cell types, connected by explicit relationships. |
| NDJSON | A streaming format in which every line is one complete JSON event. |
| Ontology crosswalk | An explicit, reviewed mapping between a dataset's local labels and standardized biological concepts. |
| OpenSearch | The indexed AWS store used for the reference-atlas entities and relationships. |
| Provenance | A statement of where evidence came from: the current dataset, a reference atlas, or literature. |
| ROI | Region of interest: a scientist-selected spatial area used for local analysis. |
| Sidecar | A small metadata file stored next to a larger prepared dataset. |
| Typed action | A predefined, schema-validated viewer command instead of executable code or an arbitrary state patch. |
| Viewer revision | A counter used to reject an action created from an outdated visualization state. |
| Viewer snapshot | A bounded description of the dataset and visualization state at one moment. |
| Web Worker | Browser code running away from the main user-interface thread so a calculation does not freeze interaction. |
| Zarr | A chunked storage format used to load large scientific arrays efficiently. |
