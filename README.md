# 🔥 Hotspot Studio

**Local-first, zero-LLM-API-Key market hotspot radar & signal governance workbench.**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Zero LLM API Key](https://img.shields.io/badge/LLM_API_Key-Zero_Required-orange.svg)](#zero-api-key-prepare--commit-compilation)

Hotspot Studio is built around a single **One Core, Multi-Surface** architecture: one deterministic TypeScript + Node 22 built-in `node:sqlite` (WAL) governance core powering **five surfaces** out of the box:

- **CLI (`hotspot-studio`)** — scriptable management, idempotent `init`, structured `--json` errors with self-healing hints.
- **MCP Server (`hotspot-studio-mcp`)** — tiered `--mode=readonly|agent|app` stdio server for Claude Code, Cursor, Codex, Antigravity, or any MCP client.
- **Agent Skill (`skills/hotspot-studio-workflow/SKILL.md`)** — standardized workflow instructions for AI agents to run zero-key `Prepare + Commit` report compilation.
- **Standalone Local Web UI (`hotspot-studio ui`)** — zero-extra-dependency local HTTP + SSE server serving the 4-tab React 19 workbench in any browser (`http://127.0.0.1:4321`).
- **Orca Desktop Plugin (`orca-plugin.json`)** — Manifest v2 `trusted-worker` integration with persistent 4-tab panel, dedicated wide-screen Markdown report viewer (`.hsreport.md`), status bar summary, companion bot dispatch, and automation sync.

### What's New in v1.1.0
- **Wide-Screen Markdown Report Viewer**: Dedicated Orca custom editor (`report-viewer`, `.hsreport.md`) with offline GFM rendering (`marked` + `DOMPurify`), high-contrast dark/light link typography, collapsible source-health coverage bar, evidence drawer, and inline `USER_NOTES` editing — stays in your focused workspace (via `.git/info/exclude`) without switching projects or chats.
- **Card-First Reports Hub & Batch Channel Push**: Switch between **Compact** (default) and **Detailed** card views, select multiple reports, and push through a unified channel-picker modal with explicit delivery history, force-resend, and manual quiet-hours/threshold override.
- **Human-First Readability Gate**: `prepare_run_context` ships `editorial_rules` (`v2-human-first`), and `commit_report` enforces a self-healing readability gate blocking leaked `sig_xxx` IDs, raw slug/delta tags, and crawler diagnostics inside summaries.
- **Single-Responsibility Directions, Custom Templates & Multi-Direction Tasks**: Directions manage scope/sources/analysis focus (versioned), Templates manage output form (tone, density, required blocks, Markdown skeleton, built-in + custom CRUD), and Tasks assemble multiple directions + one template with Cron presets, toggle, and delete.

---

## Why Hotspot Studio?

```text
Upstream Skills (Hot-Pluggable)             Deterministic Core (SQLite WAL)               Multi-Surface Outputs
┌────────────────────────────┐             ┌─────────────────────────────────┐           ┌──────────────────────────┐
│ • Built-in Login-Free RSS  │  Envelope   │ • Multi-Version Directions      │           │ • Standalone Web UI      │
│ • DeepXiv CLI (Optional)   │ ──────────► │   (v1 → v2 Diff & Rollback)     │ ────────► │ • CLI (--json)           │
│ • last30days-cn (Optional) │             │ • Dedupe & Cross-Source Score   │           │ • MCP Server (3 modes)   │
│ • Horizon / Agent-Reach    │             │ • Delta Tagging (new/rising)    │           │ • Feishu / Webhook Cards │
└────────────────────────────┘             │ • Zero-Key Prepare + Commit     │           │ • Local Markdown Archive │
                                           │ • 0600 Secret Vault & Audit Log │           │ • Orca Desktop Plugin    │
                                           └─────────────────────────────────┘           └──────────────────────────┘
```

### Zero-API-Key `Prepare + Commit` Compilation
Hotspot Studio never asks you for a separate paid LLM API key inside the backend process:
1. **Deterministic Ingestion & Convergence**: Collects signals from built-in RSS/CLI adapters (or `ingest_skill_output`), fingerprints & deduplicates items, scores cross-source resonance, and computes period-over-period delta tags (`new`, `rising`, `steady`, `cooling`).
2. **`prepare_run_context(run_id)`**: Produces a locked direction version snapshot, clustered evidence, source health disclosure, and a strict `valid_signal_ids` whitelist + `prep_token`.
3. **`commit_report(...)`**: Your existing AI coding/chat client (Claude Code, Cursor, Codex, Antigravity, or Orca Bot) acts as the reasoning engine and commits the final report. The core **hard-validates** every cited signal ID against `valid_signal_ids`, scans for leaked secrets, and preserves human `USER_NOTES` read-only.

---

## 3-Minute Quick Start

Requires **Node.js >= 22.0.0** (uses built-in `node:sqlite`, zero native compilation required).

```bash
# 1. Clone and install dependencies
git clone https://github.com/zhoujianjie1988/hotspot-studio.git
cd hotspot-studio
npm install

# 2. Build both backend TypeScript and the single-file React 19 UI bundle
npm run build:all

# 3. Initialize an isolated demo workspace (zero API key, zero webhook required)
node bin/hotspot-studio-cli.mjs init
# (or if globally linked via `npm link`: hotspot-studio init)

# 4. Launch the Standalone Local Web UI (binds strictly to 127.0.0.1:4321)
node bin/hotspot-studio-cli.mjs ui --open
# (alias: `hotspot-studio serve --port 4321 --open`)
```

What `hotspot-studio init` sets up (idempotently — **never overwrites existing data**):
- Enables the zero-dependency `builtin-rss-hotlist` skill.
- Creates a `local_markdown` archive channel (no Webhook needed).
- Creates a login-free public RSS demo direction (`ai-tech-demo`: Hacker News, GitHub Blog, Lobsters).
- Creates a ready-to-run reporting task you can trigger from the Web UI or CLI (`hotspot-studio task trigger <task_id> --json`).

### Optional Global CLI Link
```bash
npm link
hotspot-studio init
hotspot-studio ui --open
```

---

## Standalone Local Web UI (`hotspot-studio ui`)

```bash
hotspot-studio ui \
  --port 4321 \
  --host 127.0.0.1 \
  --data-home ~/.hotspot-studio/data \
  --open
```

- **Routes**:
  - `GET /` — Single-file 4-tab React 19 workbench (`Cache-Control: no-store`).
  - `GET /api/health` — Non-sensitive health & counter check JSON.
  - `POST /api/rpc` — Dispatches Hotspot Studio tools (`studio_get_overview`, `direction_*`, `task_*`, `skill_*`, `app_channel_*`, `report_*`, `delivery_*`, `switchDataHome`) with defense-in-depth secret redaction.
  - `GET /api/events` — Lightweight SSE stream for real-time updates without polling storms.
- **Dual-Runtime Auto-Detection**: The exact same UI bundle seamlessly runs inside **Orca Desktop** (`window.orca`) and in **any standalone browser** (`/api/rpc` + `/api/events`), persisting active tab and non-secret form drafts across reloads while gracefully degrading Orca-only Bot/Automation buttons.

---

## MCP Server Configuration

Hotspot Studio exposes a standard stdio MCP server (`bin/hotspot-studio-mcp.mjs`) with three permission tiers:
- `--mode=readonly` — Read overview, directions, runs, signals, reports, logs, and visual cards.
- `--mode=agent` (recommended for AI assistants) — Adds direction/task/skill management, `task_trigger`, `ingest_skill_output`, `prepare_run_context`, `commit_report`, and approved delivery.
- `--mode=app` — Full administrative access including webhook channel configuration and direction rollback.

Replace `/path/to/hotspot-studio` with your cloned repository path (or use `hotspot-studio-mcp` directly after `npm link`).

### Claude Code
```bash
claude mcp add hotspot_studio -- node /path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs --mode=agent
```
Or in project `.mcp.json`:
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### OpenAI Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.hotspot_studio]
command = "node"
args = ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
```

### Antigravity (`mcp_config.json`)
```json
{
  "mcpServers": {
    "hotspot_studio": {
      "command": "node",
      "args": ["/path/to/hotspot-studio/bin/hotspot-studio-mcp.mjs", "--mode=agent"]
    }
  }
}
```

### Orca Desktop Plugin
Hotspot Studio ships with `orca-plugin.json`, `plugin.json`, and `.mcp.json` ready for Orca Manifest v2:
```bash
orca plugin validate /path/to/hotspot-studio
orca plugin dev load /path/to/hotspot-studio
```

---

## Optional Hot-Pluggable Upstream Skills

Hotspot Studio follows a strict **hot-plug protocol**: third-party source code is **never bundled** into this repository. Register external tools via the Web UI (*Tab 4 → Upstream Skills*) or CLI (`hotspot-studio skill register ...`), and converge their findings via standard signal envelopes (`ingest_skill_output` or CLI adapter).

| Skill / Tool | Adapter Type | Coverage & Strengths | Auth Requirement | Upstream Project |
| :--- | :--- | :--- | :--- | :--- |
| `builtin-rss-hotlist` | `builtin_rss` (Built-in) | Login-free RSS/Atom & public JSON hotlists (HN, GitHub Blog, 36Kr, Lobsters, custom feeds) | None | Included in Hotspot Studio |
| `last30days-skill-cn` | `agent_skill` / `cli` | Chinese cross-platform 30-day topic discussions & daily hotlists across major platforms | None / Optional | [Jesseovo/last30days-skill-cn](https://github.com/Jesseovo/last30days-skill-cn) |
| `horizon` | `cli` / `agent_skill` | Overseas tech & AI radar across Hacker News, GitHub, Reddit, and curated feeds | Optional | Community Horizon Skill |
| `deepxiv` | `cli` | arXiv / bioRxiv / medRxiv papers & vertical scientific/research indices | Optional API key | `deepxiv-sdk` CLI |
| `agent-reach` | `agent_skill` / `cli` | On-demand multi-platform web/social reading via isolated agent CLI | Per-platform | Community Agent-Reach Skill |

---

## Scheduling & Automation

### 1. Orca Automations (Built-In)
In Orca plugin mode, click **Sync to Orca Automation** on any cron task in *Tab 3 → Reporting Tasks* to sync the cron expression directly into Orca's native scheduler.

### 2. Local `cron` (Linux / macOS)
```cron
# Trigger morning collection every day at 08:30
30 8 * * * /usr/local/bin/node /path/to/hotspot-studio/bin/hotspot-studio-cli.mjs task trigger <task_id> --json >> ~/.hotspot-studio/cron.log 2>&1
```

### 3. macOS `launchd` (`~/Library/LaunchAgents/com.hotspot-studio.morning.plist`)
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hotspot-studio.morning</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/hotspot-studio/bin/hotspot-studio-cli.mjs</string>
    <string>task</string><string>trigger</string><string>YOUR_TASK_ID</string><string>--json</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>30</integer></dict>
</dict>
</plist>
```

### 4. GitHub Actions (Scheduled Collection + Artifact Export)
```yaml
name: Hotspot Daily Collect
on:
  schedule:
    - cron: "30 0 * * *" # 08:30 UTC+8
  workflow_dispatch:
jobs:
  collect:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npm ci && npm run build
      - run: |
          DATA_DIR="${RUNNER_TEMP}/hotspot-data"
          node bin/hotspot-studio-cli.mjs init --data-home "$DATA_DIR" --json
          TASK_ID=$(node bin/hotspot-studio-cli.mjs task list --data-home "$DATA_DIR" --json | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.data[0].id)")
          node bin/hotspot-studio-cli.mjs task trigger "$TASK_ID" --data-home "$DATA_DIR" --json
```

---

## Security & Governance Boundaries

- **Loopback-Only Web UI by Default**: `hotspot-studio ui` binds strictly to `127.0.0.1` (never defaults to `0.0.0.0`). Every request validates `Host`, `Origin`, and `Sec-Fetch-Site` headers to prevent cross-site CSRF and DNS-rebinding attacks.
- **`0600` Isolated Secret Vault**: Webhook URLs, Feishu HMAC signing secrets, and optional API keys are stored exclusively under `~/.hotspot-studio/secrets/secrets.json` (directory `0700`, file `0600`) — never inside SQLite, Git repositories, browser storage, or exported Markdown. List APIs and HTTP RPC responses strictly mask endpoints and redact stored secrets.
- **Anti-Hallucination `valid_signal_ids` Gate**: `commit_report` rejects any fabricated or out-of-whitelist signal ID with structured self-healing error guidance.
- **Immutable History & `USER_NOTES` Protection**: Editing a direction creates a new version (`v1 → v2`, diffable & rollback-safe); re-running a task creates a new immutable `run_id`; human `USER_NOTES` are strictly read-only to AI commits.
- **Repository Write Guard**: Startup path validation rejects unexpanded environment placeholders, symlink traversals, and any `HOTSPOT_STUDIO_DATA_HOME` located inside a `.git` repository worktree.
- **Delivery Safety Gates**: Supports `review_required` (explicit human approval before push) vs `auto`, quiet hours, score/count silence thresholds, Feishu 24 KB payload guard, idempotency locks, and single-record retry.

---

## Development & Verification

```bash
npm run typecheck      # Type-check backend TypeScript
npm run typecheck:ui   # Type-check React 19 UI
npm run build:all      # Build backend + single-file UI bundle
npm test               # Run full node:test suite (isolated temp dirs)
```

## License

[MIT](./LICENSE) © 2026 zhoujianjie1988
