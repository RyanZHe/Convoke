# Convoke Teammates — Architecture, Feature Audit & Milestone Plan

> **Goal:** Evolve Convoke from a reactive multi-agent chat & project workbench into a local-first **persistent AI Teammates workspace**—combining the proactive coworker UX of **Grok Bot**, **Claude Duet**, **Meta Muse**, and **OpenAI Dot** with **Orca’s** local-first BYO-runtime engineering and Convoke’s unique **multi-provider brain**.

---

## 1. Product Vision & Differentiator

### The paradigm shift
Traditional AI apps wait for a prompt in a blank chat box. Persistent teammate platforms invert that loop:
- **Accountable identity:** You assign an ongoing responsibility to a named teammate (*Release Scout*, *Research Lead*, *Inbox Pilot*), not to an ephemeral chat thread.
- **Asynchronous work with a real workspace:** The teammate runs in the background on a schedule or trigger, inspects repos/apps/web pages, drafts deliverables, and remembers where it left off across restarts and model changes.
- **Quiet triage & exact decisions:** When nothing important happens, it stays silent. When your judgment is needed—or before any external write—it surfaces a concise **Decision Card** in **Today’s Brief** with exact evidence and payload preview.
- **Editable memory & rules:** Telling a teammate *"Leave experimental flags out until enabled by default—remember that"* writes to a human-readable file (`RULES.md`) that persists independently of any single AI provider.

### Convoke’s unfair advantage
None of Grok Bot, Claude Duet, Meta Muse, or OpenAI Dot lets **one persistent teammate** route steps across **multiple labs** under one identity and memory graph. And unlike Orca (which stays a developer-centric parallel terminal IDE), Convoke already owns:
- Multi-provider native adapters + terminal CLI fleet detection + auto-routing + quota forecasting
- A detached background runtime (`desktop/runtime.js`) that survives closing the UI window
- Phone companion sharing over HTTPS / Tailscale (`src/mobile-chat.js`, `src/tailscale.js`)
- Team mode (`src/team.js`), MCP/Skills (`src/project-mcp.js`), Discovery → Proposal → Execution → Verification → Delivery (`src/discovery.js`, `src/feature-execution.js`, `src/feature-delivery.js`), and Desktop Avatars (`src/pet.js`)

**Anchor end-to-end milestone ("Release Scout"):** Create *Release Scout* with a weekday morning instruction, run it once, close Convoke’s window, receive the next morning’s draft in **Today’s Brief** (and on your phone), answer one question with *"Remember that"*, inspect the saved rule in `RULES.md`, approve publishing, and see the saved preference applied on the next run.

---

## 2. Baseline Audit: Convoke Today vs. Orca (v1.4.x) vs. Teammates Target

### 2.1 Capabilities Convoke already ships (build on, do not rebuild)

| Capability | Existing Convoke implementation | Notes |
| --- | --- | --- |
| Detached background runtime | [desktop/runtime.js](../desktop/runtime.js), [desktop/runtime-client.js](../desktop/runtime-client.js), [src/runtime-connection.js](../src/runtime-connection.js) | Survives closing the desktop window; owns runs, terminals, schedules, and phone sharing. |
| Multi-provider native + CLI execution | [src/native-codex.js](../src/native-codex.js), [src/native-sdk.js](../src/native-sdk.js), [src/antigravity.js](../src/antigravity.js), [src/native-opencode.js](../src/native-opencode.js), [src/local-agents.js](../src/local-agents.js) | Codex app-server, Claude Agent SDK, Cursor SDK, unmodified Antigravity ACP, OpenCode Go/Zen, OpenRouter. |
| Terminal CLI fleet & state detection | [src/terminals.js](../src/terminals.js), [src/terminal-agents.js](../src/terminal-agents.js) | Recognizes 10 CLI agents (Claude Code, Codex, OpenCode, Gemini CLI, Cursor Agent, Aider, Amp, Qwen Code, Goose, Crush) and tracks `working`, `blocked`, `done`, `idle`. |
| SSH remote dev machines | [src/remote-machines.js](../src/remote-machines.js), [public/remote-machines.js](../public/remote-machines.js) | OpenSSH probing, remote Git status/diffs, SSH terminals, remote CLI launch. |
| Mobile companion & Tailscale access | [src/mobile-chat.js](../src/mobile-chat.js), [src/mobile-lan.js](../src/mobile-lan.js), [src/tailscale.js](../src/tailscale.js), [public/mobile.js](../public/mobile.js) | Live streaming, project chats, approvals over HTTPS/Tailscale. |
| Team shared rooms & IM relays | [src/team.js](../src/team.js), [src/project-relays.js](../src/project-relays.js) | Local-network team invites/roles + outbound Slack/Discord/Telegram webhooks. |
| Worktrees, diff review, PRs & live app preview | [src/git-review.js](../src/git-review.js), [src/pull-requests.js](../src/pull-requests.js), [desktop/project-preview.js](../desktop/project-preview.js) | Isolated Git worktrees, candidate verification, PR checks/comments, sandboxed `webview` loopback preview. |
| Autonomous feature lifecycle | [src/features.js](../src/features.js), [src/discovery.js](../src/discovery.js), [src/feature-execution.js](../src/feature-execution.js), [src/feature-delivery.js](../src/feature-delivery.js) | Proposal Inbox, scheduled discovery scans, worktree build/test/repair, release/outcome tracking. |
| Saved memory, schedules, MCP & plugins | [src/conversation-memory.js](../src/conversation-memory.js), [src/loop-schedule.js](../src/loop-schedule.js), [src/project-mcp.js](../src/project-mcp.js), [src/plugins.js](../src/plugins.js) | Keyword + optional local semantic memory, cron/interval schedules, Streamable HTTP MCP servers, sandboxed plugin panels. |
| Desktop companion avatars | [src/pet.js](../src/pet.js), [src/pet-expressions.js](../src/pet-expressions.js), [src/pet-interactions.js](../src/pet-interactions.js), [desktop/avatars.js](../desktop/avatars.js) | Floating desktop characters reacting to approvals, work, completion, failures, and neighbor gestures. |

### 2.2 Gap matrix vs. Orca (v1.4.x) and Teammates target UX

| Feature / Capability | Orca (v1.4.x) | Grok Bot / Duet / Muse / Dot | Convoke today | Priority | Target Phase |
| --- | --- | --- | --- | --- | --- |
| **TOS-clean auth & commercial-safe default avatars** | Official CLI/PTY plus managed account homes, token-based usage polling, hot-swap, and optional limit-triggered account switching | Managed cloud auth & first-party art | Official adapters only; unattended Claude SDK runs need API/cloud billing; Team agent requests are owner-only until the host confirms shared-use eligibility; packaged builds ship first-party SVG avatars and leave out the CC BY-NC-SA sprites | **P0** | Phase 0 (baseline done) |
| **Persistent Teammate entity (`SOUL.md` / `RULES.md` / `MEMORY.md`)** | Markdown bot souls & memory | Named persistent coworkers with editable memory | Persistent teammates in `src/teammates.js` with revision-checked CRUD, bound 1:1 conversations, and atomic on-disk `SOUL.md` / `RULES.md` / `MEMORY.md` | **P0** | Phase 1 (done) |
| **Today’s Brief (proactive landing view)** | Fleet dashboard | Duet Morning Brief + Dot nudges | Default `#brief` landing view (`public/brief.js`, `GET /api/brief`) combining Decision Cards, interrupted runs, quiet digests, Attention Inbox, and Feature Proposals | **P0** | Phase 1 (done) |
| **3-Tier Sentinel Approval Gates (`Observe` / `Prepare` / `External Act`)** | CLI flags / manual diff review | Duet checkpoints + Muse Sentinel | `src/teammate-decisions.js` enforces Tier 1/2/3 with `payloadSha256` binding, host-only resolution, disk-tamper checks, and Revise & Remember Rule | **P0** | Phase 1 (done) |
| **Basic Interactive Teammate Pfp** | Static icons | Muse expressive avatars | Reusable `public/teammate-pfp.js` component across sidebar, Brief, Teammate Home, phone, and desktop avatars (4 states, hover eye glance, click bounce + status bubble, custom photo) | **P0** | Phase 1 (done) |
| **Per-Teammate Isolated Browser + "Take Control"** | Embedded browser + Design Mode | Grok Bot / Muse / Dot live browser | Isolated Electron `persist:teammate-<id>` sessions (`desktop/teammate-browser.js`, `src/teammate-browser.js`, `public/teammate-computer.js`) with domain allowlists, Tier 3 submit gates, and instant Take control / Hand back | **P1** | Phase 2 (done) |
| **Muse-style Expandable Activity Lineage** | Terminal scrollback | Muse step-by-step tool lineage | Structured JSONL lineage (`src/activity.js`, `teammates/<id>/runs/<runId>.jsonl`) + live streaming vertical timeline in Teammate Home Activity tab | **P1** | Phase 2 (done) |
| **Event-Driven Triggers (PR, CI fail, push, webhook, cron)** | Repo schedules & webhook triggers | Proactive calendar/email/app monitoring | `src/teammate-triggers.js` supporting Git push, PR, CI failure, issue labels, debounced local file watch, and authenticated loopback webhook with `eventKey` deduplication | **P1** | Phase 2 (done) |
| **Shared Spaces (multi-teammate + human channels)** | Coordinator DAGs | Duet Topic Channels + Dot/Muse Spaces | `src/spaces.js` + `public/spaces.js`: Spaces with Teammates, Team members (per-Space room access), pinned folders, shared `SPACE.md`, `@Name` routing, and Teammate handoffs capped at 3 hops and 8 runs per chain | **P2** | Phase 3 (done) |
| **Two-Way Slack / Discord / Telegram Channels** | Slack/connector bots | Dot in Slack/Teams; Muse in WhatsApp | `src/channels.js`: Telegram long polling, Slack Socket Mode, and Discord gateway deliver Decision Cards and `brief`; owner-ID allowlist, one-time hash-bound **Confirm approve** tokens, and Revise / Remember replies. Outbound project relays still work | **P2** | Phase 3 (done) |
| **Headless 24/7 Remote Runtime (`convoke serve`)** | `orcad` / `orca serve` + SSH relay | Always-on cloud VM | `convoke serve` (`src/headless.js`) on loopback or a Tailscale address with a persistent token; the desktop attaches to it (Settings → Runtime host) and labels it *VPS · always on* vs. *Local · runs while awake* | **P2** | Phase 3 (done) |
| **Multi-Repo Folders & WSL 2.0 Integration** | Shipped in v1.4.x | N/A | `src/multi-repo.js`: per-repo branch, sync, change, and PR badges plus coordinated worktrees for folders of repositories. `src/wsl.js`: `wsl.exe -l -q` discovery, `\\wsl.localhost` folders, and Linux shells and agent CLIs inside the distro | **P2** | Phase 3 (done) |
| **Browser Design Mode & Chat Image Pin Annotations** | Shipped | N/A | HTML/React preview only; no DOM picker or screenshot pin annotations | **P3** | Phase 3 (deferred) |
| **OS-Level Computer Use & Voice Check-In** | Cross-platform Computer Use | Dot Voice Mode; Muse VM/desktop | Not implemented | **P3** | Phase 4 |

---

## 3. Product & UX Specification

### 3.1 Five core surfaces

| Surface | Borrowed from | Design in Convoke | Pitfall explicitly avoided |
| --- | --- | --- | --- |
| **1. Today’s Brief (Home)** | Claude Duet, OpenAI Dot | Calm triage landing view combining Teammate Decision Cards, overnight quiet digests, Attention Inbox items, and ready Feature Proposals. Quiet when nothing happened. | Notification fatigue from noisy status pings. |
| **2. Teammates & Spaces Sidebar** | Grok Bot, Claude Duet | Top section: **Today’s Brief** (unread count badge), **Teammates** (name + basic interactive Pfp + plain-English status like *Needs your call* or *Next check 8:30 AM*), **Spaces** (`#convoke-v0.2`), followed by existing **Chats / Project Folders**. | Bolting agents onto a flat chat list (Dot’s early friction). |
| **3. Teammate Home** | Grok Bot, Meta Muse | Header with Teammate identity + 4 clean tabs: **Chat** (conversation + inline Decision Cards), **Activity** (expandable multi-provider tool lineage), **Computer** (isolated browser with **Take control** + terminal + workspace files), **Memory** (editable `SOUL.md`, `RULES.md`, `MEMORY.md`, schedule, permissions). | Black-box autonomy with no visibility into what ran or why. |
| **4. 3-Tier Sentinel Gates** | Meta Muse, Claude Duet | **Tier 1 Observe** (silent autonomous reads), **Tier 2 Prepare** (autonomous local drafts/worktrees landing in Brief), **Tier 3 External Act** (hard pause with exact target + payload hash). Actions: **Approve**, **Edit & approve**, or **Revise & save rule**. | Duet’s over-prompting on reads AND Muse’s risky "Allow Always" on irreversible writes. |
| **5. Basic Interactive Teammate Pfp** | Meta Muse, Convoke `pet.js` | Zero settings bloat. One reusable component across sidebar, Brief, chat, phone, and desktop avatars. | Over-configurable toy menus with toggles/swatches/physics knobs. |

### 3.2 Basic Interactive Teammate Pfp Specification (Locked Design)
Keep the Pfp effortless with **zero extra settings**:
1. **Glance (automatic state ring + dot + expression):**
   - `idle`: neutral muted ring, calm resting eyes.
   - `working`: smooth rotating progress arc (`--info`), active eyes.
   - `needs`: gentle pulsing warning ring (`--warning`), attentive state.
   - `done`: brief success ring (`--success`) + happy expression, fading back to `idle` after acknowledgement.
2. **Hover:** gentle 2px lift, subtle eye glance toward cursor (disabled under `prefers-reduced-motion`), and a 1-line status tooltip (*"Quick call on #143?"*).
3. **Click:** soft tactile bounce/squish + brief status bubble; in Teammate settings or card header, a single **Photo** action lets the user upload any custom PNG/JPG/WebP image (receiving the exact same live status ring, hover lift, and click bounce).

---

## 4. System Architecture & Data Model

### 4.1 High-level component flow

```mermaid
flowchart LR
  UI["Desktop UI / Web / Phone (Tailscale)"] -->|HTTP + SSE| Server["Detached Runtime (desktop/runtime.js + src/server.js)"]
  Triggers["Cron / Git / PR / Webhook Triggers"] --> Runner["Teammate Runner & FIFO Queue (src/teammate-runner.js)"]
  Server <--> Runner
  Runner --> Store["state.json + teammates/<id>/{SOUL,RULES,MEMORY}.md"]
  Runner --> Policy["3-Tier Sentinel Gate (src/teammate-decisions.js)"]
  Policy -->|Tier 3 Pause| Brief["Today's Brief + Mobile + Relays"]
  Runner --> Providers["Provider Router: API / Codex App-Server / Antigravity ACP / Local PTY CLI"]
  Runner --> Computer["Teammate Computer: Worktree + Terminal + Isolated Electron Browser + MCP"]
```

### 4.2 On-disk workspace layout (per teammate)
Stored under `<userData>/teammates/<teammateId>/` (overridable via `CONVOKE_TEAMMATES_DIR`), cleanly separated from `state.json` and provider credentials:

```text
<userData>/
  state.json
  teammates/
    <teammateId>/
      SOUL.md          # Identity, role, tone, scope, definition of done
      RULES.md         # Standing user preferences (auto-appended by "Remember that")
      MEMORY.md        # Durable checkpoints (last reported SHA/PR/timestamp, notes)
      avatar.<ext>     # Optional validated custom Pfp image (<= 2 MB)
      drafts/          # Tier 2 generated artifacts (markdown, patches, summaries)
      runs/            # Bounded JSONL lineage traces per runId
```

### 4.3 Core records in `state.json` (with optimistic `revision` checks)
Follows the same migration & revision-check conventions established in [src/core.js](../src/core.js) and [src/features.js](../src/features.js):

```json
{
  "teammates": [
    {
      "id": "tm_release_scout",
      "name": "Release Scout",
      "slug": "release-scout",
      "summary": "Tracks user-visible changes and drafts release notes.",
      "pfp": { "kind": "builtin", "preset": "circle-blue", "customAsset": null },
      "host": { "kind": "local", "machineId": null },
      "workspace": {
        "repoPath": "C:/Users/neo17/Downloads/Convoke",
        "folderId": "fld_convoke",
        "useWorktree": true,
        "browserPartition": "persist:teammate-tm_release_scout"
      },
      "routing": {
        "defaultRuntimeId": "codex",
        "stepOverrides": { "observe": "codex", "draft": "claude", "research": "antigravity" },
        "executionMode": "api-or-pty",
        "fallbackRuntimeIds": ["opencode-go"]
      },
      "permissions": {
        "observe": "auto",
        "prepare": "auto",
        "externalAct": "always-ask",
        "allowedMcpServers": ["github"],
        "allowedDomains": ["github.com"]
      },
      "budget": { "maxTokensPerRun": 80000, "maxStepsPerRun": 25, "maxConcurrentRuns": 1 },
      "status": "needs",
      "statusLine": "Needs your call on v0.2.4",
      "paused": false,
      "revision": 4,
      "createdAt": "2026-12-06T12:00:00.000Z",
      "updatedAt": "2026-12-06T14:30:00.000Z"
    }
  ],
  "teammateAssignments": [
    {
      "id": "asg_weekday_notes",
      "teammateId": "tm_release_scout",
      "title": "Weekday release notes",
      "instruction": "Check commits since last reported tag. Draft user-visible release notes. Stay quiet if nothing user-visible changed.",
      "trigger": { "kind": "cron", "expr": "30 8 * * 1-5", "timezone": "local" },
      "quietIfNoChange": true,
      "nextAt": "2026-12-07T13:30:00.000Z",
      "lastRunId": "run_019...",
      "enabled": true,
      "revision": 2
    }
  ],
  "teammateRuns": [
    {
      "id": "run_019...",
      "teammateId": "tm_release_scout",
      "assignmentId": "asg_weekday_notes",
      "triggerReason": "cron",
      "status": "waiting_decision",
      "startedAt": "2026-12-06T13:30:01.000Z",
      "finishedAt": null,
      "summary": "Drafted notes for 3 changes; 1 experimental flag needs your call.",
      "quiet": false,
      "checkpoint": { "lastCommitSha": "3b45c83", "stepIndex": 4 },
      "providersUsed": ["codex", "claude"],
      "artifactPaths": ["drafts/v0.2.4.md"],
      "decisionIds": ["dec_019..."],
      "lineageCount": 4
    }
  ],
  "teammateDecisions": [
    {
      "id": "dec_019...",
      "teammateId": "tm_release_scout",
      "runId": "run_019...",
      "tier": 3,
      "kind": "external_write",
      "actionType": "github.release.publish",
      "destination": "github.com/convoke/convoke/releases (v0.2.4)",
      "title": "Publish v0.2.4 release notes?",
      "question": "PR #143 is behind an experimental flag. Leave it out of public notes?",
      "payloadPreview": "...",
      "payloadSha256": "e3b0c442...",
      "status": "pending",
      "resolution": null,
      "revision": 1,
      "createdAt": "2026-12-06T13:30:18.000Z"
    }
  ],
  "spaces": [
    {
      "id": "spc_v02",
      "name": "convoke-v0.2",
      "folderId": "fld_convoke",
      "teammateIds": ["tm_release_scout", "tm_research_lead"],
      "conversationId": "conv_...",
      "sharedNotes": "Release target: Friday. Keep experimental flags gated.",
      "revision": 1
    }
  ]
}
```

### 4.4 Provider Auth & Terms-of-Service Guardrails

| Provider | Allowed for unattended / scheduled Teammate runs | Prohibited / removed in Phase 0 |
| --- | --- | --- |
| **Anthropic / Claude** | 1) Claude Console API key (`ANTHROPIC_API_KEY`) or supported cloud billing (Bedrock/Vertex) via Agent SDK; OR 2) Unmodified local `claude` CLI in user-owned PTY ([src/terminal-agents.js](../src/terminal-agents.js)) for personal single-user mode. | Reading/refreshing `~/.claude/.credentials.json` OAuth tokens in Convoke; routing consumer `claude.ai` OAuth logins through Agent SDK for third-party/commercial distribution. |
| **OpenAI / Codex** | Official Codex app-server (`src/native-codex.js`) with eligible authorization or OpenAI project API key / service account for headless automation. | Unauthorized token scraping or account pooling. |
| **Google / Antigravity** | Unmodified `agy acp --sandbox` invoked as a delegated harness/subagent ([src/antigravity.js](../src/antigravity.js)). | Extracting OAuth tokens, proxying raw completions outside the harness, or pooling individual entitlements. |
| **Cursor / Grok / OpenCode / OpenRouter** | Official SDK / API keys (`CURSOR_API_KEY`, xAI API key, OpenRouter API key, OpenCode configured keys). | Reading/decrypting Cursor `state.vscdb` tokens; reselling one personal subscription across users. |

### 4.5 Local API & SSE Contract

| Method & Route | Purpose |
| --- | --- |
| `GET /api/brief` | Unified Today’s Brief feed: pending decisions, recent non-quiet teammate runs, Attention Inbox items, and open proposals. |
| `GET /api/teammates` / `POST /api/teammates` | List or create persistent teammates (creates `teammates/<id>/{SOUL,RULES,MEMORY}.md`). |
| `PATCH /api/teammates/:id` / `DELETE /api/teammates/:id` | Update config, pause/resume, or delete teammate (`revision`-checked, 409 on stale). |
| `GET /api/teammates/:id/files/:name` / `PUT ...` | Read/write `SOUL.md`, `RULES.md`, or `MEMORY.md` (sanitized allowlist only). |
| `POST /api/teammates/:id/pfp` / `DELETE ...` | Upload or clear custom Pfp image (magic-byte validated PNG/JPEG/WebP, <= 2 MB, stripped metadata). |
| `POST /api/teammates/:id/run` | Trigger an immediate assignment run (enqueues into teammate’s FIFO queue). |
| `GET /api/teammates/:id/runs` / `GET /api/runs/:runId/lineage` | List run history and fetch expandable step-by-step tool/provider lineage. |
| `POST /api/decisions/:id/resolve` | Host-only resolution: `{ action: "approve" | "revise" | "dismiss", expectedSha256, feedback?, rememberRule? }`. Rejects if payload hash changed. |
| `POST /api/teammates/:id/browser/control` | Toggle user interactive takeover vs. agent-driven mode on `persist:teammate-<id>`. |
| `GET/POST /api/spaces`, `GET/PATCH/DELETE /api/spaces/:id` | Manage shared Spaces linking humans (`src/team.js`), Teammates, and pinned folders (`revision`-checked, 409 on stale). |
| `GET/PUT /api/spaces/:id/notes` | Read or write the Space's shared `SPACE.md` (64 KB limit). |
| `POST /api/spaces/:id/messages` | Post to a Space; `@Name` routes to Teammates, whose replies may hand off up to 3 hops. |
| `GET /api/channels` | Which two-way channels (Telegram, Slack, Discord) are configured and connected. Tokens and IDs are never returned. |
| `GET /api/runtime/health` | Protocol version and the active host (`{ mode: "local" \| "headless", label, alwaysOn }`). |
| `GET /api/wsl` | Installed WSL distributions (Windows only) and the agent CLIs a WSL terminal can start. |
| `GET /api/conversations/:id/repos` | Multi-repo folder status: each child repository's branch, ahead/behind, changes, and open pull request. |
| `POST /api/conversations/:id/repos/worktrees` / `DELETE .../:setId` | Create coordinated worktrees (one branch in each selected repository, rolled back on any failure) or remove them (409 if uncommitted, `?force=1` to discard). |
| SSE `/api/events` | Adds `teammate:state`, `teammate:run`, `teammate:lineage`, `decision:created`, `decision:resolved`, `brief:updated`. |

---

## 5. Detailed Phase & Milestone Breakdown

### Phase 0 — TOS, Auth & Commercial-Readiness Hygiene
*Objective: Remove TOS and licensing liabilities before enabling autonomous background teammates.*

#### Milestone 0.1 — Provider Credential & Eligibility Audit
- **Implemented baseline:**
  - Removed direct reading and OAuth token rotation of `CLAUDE_CONFIG_DIR/.credentials.json`, Cursor `state.vscdb` safe-storage decryption, web-session conversion, and private usage/dashboard endpoints from [src/subscription-usage.js](../src/subscription-usage.js) and [src/native-quota.js](../src/native-quota.js).
  - Added `canRunAutonomousTeammate(runtimeId, settings)` and `autonomousProviderProblem(runtime, env)` in [src/provider-capabilities.js](../src/provider-capabilities.js). The provider hub blocks unattended Claude SDK runs without API-key/supported-cloud billing; personal subscriptions use the official CLI connection. Scheduled chats, goals, research, feature execution, scheduled discovery, and delegated subagents preserve this boundary.
  - Native Claude plan reads use the official Agent SDK `get_usage` control request with `skipBehaviors: true` (no model turn). CLI/fallback usage comes from the latest official `rate_limit_event`; no custom status-line shell hook is needed for headless `claude -p` sessions.
  - Cursor retains official per-run token/cost reporting through `agent.getUsage()`. Whole-plan percentages use the SDK key against an unofficial endpoint (default on, can be turned off); sign-in sessions are never extracted. See `PROVIDER-TERMS.md`.
  - Added [PROVIDER-TERMS.md](PROVIDER-TERMS.md) documenting invocation and credential boundaries, and linked it from [README.md](../../README.md).
  - **Owner-only Team agents:** invited members can ask the host's agents only after the host confirms, in **Settings → Team**, that the provider accounts in use allow other people's requests (`team.sharedAgentUse`, `PUT /api/team/agent-use`). Without it, `PUT /api/conversations/:id/team { access: "agents" }` returns 409, member asks return 403 even in rooms that already allow agents, and snapshots report `canAsk: false` with an `askBlocked` reason. The server checks again before starting a member's turn. `sharedAgentUse(data)` in [src/team.js](../src/team.js) is the gate Spaces and two-way channels must reuse.
  - A repository-wide source scan (`test/provider-policy.test.js`) covers every module in `src/`, `desktop/`, `public/`, and `plugins/` for credential extraction, token renewal, Cursor session access, and private usage endpoints. Claude's own credential file may only be `stat()`ed for change detection.
  - SDK check (2026-12-07): the bundled `@anthropic-ai/claude-agent-sdk` 0.3.322 still marks `get_usage` experimental; the same-configuration official-report fallback and its tests remain in place.
- **Remaining work:**
  - Revalidate each provider's current terms before Phase 1 ships unattended teammates. This is a human review; the code records boundaries, not eligibility.
  - Apply the `sharedAgentUse` gate to Spaces (3.1), two-way channels (3.2), and any headless host (3.3) as they are built.
- **Acceptance criteria:**
  - Automated source/unit tests verify no credential extraction, token renewal, Cursor database/session access, or private Claude/Cursor usage calls.
  - Attempting an unattended Claude Agent SDK run without API-key/supported-cloud billing returns a clear setup prompt; interactive SDK and official CLI paths remain functional.
  - Native refreshes, CLI fallback, account-identity changes, unattended subagent propagation, and Cursor's supported no-quota response all have regression coverage.
  - Members cannot start provider work from Team mode until the host confirms shared-use eligibility, and withdrawing the confirmation blocks them at once.

#### Milestone 0.2 — Commercial-Safe Default Pfp Assets
- **Implemented baseline:**
  - [public/teammate-pfp.js](../public/teammate-pfp.js) and [public/teammate-pfp.css](../public/teammate-pfp.css): eight first-party SVG presets (round, square, and blob faces in theme-aware colours), the four states (`idle`, `working`, `needs`, `done`) as a status ring, dot, and expression, two extra faces (`sleepy`, `sad`), reduced-motion handling, and a custom photo that keeps the same ring. Photos load only from a same-origin path, a blob, or inline PNG/JPEG/WebP data. Hover glance, click bounce, and the status bubble remain for Milestone 1.4.
  - Desktop avatars use the built-in picture whenever character art is unavailable, mapping each of the eight poses to a state and face (`POSE_PFP` in [public/pet-mood.js](../public/pet-mood.js)). Every enabled chat agent now gets an avatar.
  - Build configuration moved to [electron-builder.cjs](../electron-builder.cjs). Packaged builds exclude `public/pet/**` unless `CONVOKE_AVATAR_ART=characters`; at runtime, `CONVOKE_AVATAR_ART=builtin` turns the sprites off where they exist, and the server returns 404 for them. The free, non-commercial GitHub release installers set the flag and keep the characters ([ci.yml](../../.github/workflows/ci.yml)); a commercial distribution must build without it.
  - `npm run test:desktop` runs the avatar checks with built-in art by default and fails if an avatar window requests a character sprite. `CONVOKE_AVATAR_ART=characters npm run test:desktop` checks the sprite path.
- **Original scope:**
  - Create a commercial-safe, theme-aware built-in SVG Pfp library (`public/teammate-pfp.js`) supporting 4 states (`idle`, `working`, `needs`, `done`) and custom user image upload.
  - Gate the non-commercial CC-BY-NC-SA sprite sheets in `Convoke/public/pet/` behind a non-commercial build flag (or replace them with first-party commercial art) so packaged commercial builds contain zero NC-licensed assets.
- **Touchpoints:** [src/pet.js](../src/pet.js), [desktop/avatars.js](../desktop/avatars.js), `public/teammate-pfp.js`, [electron-builder.cjs](../electron-builder.cjs) (formerly the `build` key in [package.json](../package.json)).
- **Acceptance criteria:**
  - `npm run test:desktop` passes with the new SVG Pfp defaults enabled and zero references to NC artwork in commercial build mode.

---

### Phase 1 — Teammates Core, Today’s Brief & Basic Interactive Pfp (MVP — Implemented)
*Objective: Deliver the full **Release Scout** end-to-end loop locally on top of Convoke’s detached background runtime.*

> **Status (implemented):** Milestones 1.1–1.5 are implemented and verified with unit, integration, Release Scout E2E (`test/release-scout-e2e.test.js`), and Electron desktop smoke tests (`npm run test:desktop`).

#### Milestone 1.1 — Teammate Store, Markdown Workspace & API
- **Scope:**
  - Create `Convoke/src/teammates.js` with `migrateTeammates(data)`, CRUD validation, slug/ID generation, optimistic `revision` checks (HTTP 409 on stale writes), and atomic file I/O for `SOUL.md`, `RULES.md`, and `MEMORY.md`.
  - Add custom Pfp upload validation (magic-byte check via existing [src/images.js](../src/images.js) patterns, size cap, cleanup on delete).
  - Bind each Teammate to a dedicated persistent conversation (for direct 1:1 chat) while keeping its memory, rules, and assignments independent of chat resets or provider switches.
- **Touchpoints:** `src/teammates.js` (new), [src/core.js](../src/core.js), [src/server.js](../src/server.js), `test/teammates.test.js` (new).
- **Acceptance criteria:**
  - Create, edit, pause, and delete a Teammate; edit `RULES.md` on disk and via API; restart the runtime and confirm all metadata, revisions, and Markdown files survive intact.
  - Stale `PATCH` with an outdated `revision` returns HTTP 409 `{ stale: true }`.

#### Milestone 1.2 — Background Assignment Scheduler, FIFO Queue & Multi-Provider Runner
- **Scope:**
  - Create `Convoke/src/teammate-runner.js` executing inside the detached background runtime ([desktop/runtime.js](../desktop/runtime.js)).
  - Implement a per-teammate **FIFO run queue** (so manual messages, scheduled triggers, and follow-ups never collide on the same workspace/worktree).
  - Support **multi-provider step routing** (e.g., `observe` on Codex/Antigravity, `draft` on Claude) plus **unmodified local PTY CLI mode** reusing [src/terminal-agents.js](../src/terminal-agents.js) for personal BYOS runs.
  - Inject `SOUL.md`, `RULES.md`, and `MEMORY.md` into every run prompt, enforce per-run token/step budgets, and persist run checkpoints (`lastCommitSha`, `stepIndex`, `artifactPaths`) before and after each step.
  - Add **quiet-skip** logic: if an assignment has `quietIfNoChange: true` and the run reports `noChanges: true`, record a quiet run in lineage without raising a Brief alert or notification.
  - Add startup reconciliation: interrupted runs on daemon restart mark cleanly as `interrupted` with a one-click Resume/Inspect card (never blind-retrying an external write!).
- **Touchpoints:** `src/teammate-runner.js` (new), [src/loop-schedule.js](../src/loop-schedule.js), [desktop/runtime.js](../desktop/runtime.js), [src/token-usage.js](../src/token-usage.js), `test/teammate-runner.test.js` (new).
- **Acceptance criteria:**
  - Close the Convoke desktop window while a scheduled run is pending; confirm the detached runtime executes the run, writes `drafts/<file>.md`, updates `MEMORY.md`, and records token usage under purpose `teammate`.
  - Restart the runtime mid-run and verify no duplicate external actions occur and the checkpoint is preserved.

#### Milestone 1.3 — 3-Tier Sentinel Approval Gates & "Revise & Remember Rule"
- **Scope:**
  - Create `Convoke/src/teammate-decisions.js` implementing the 3-tier policy (`observe`, `prepare`, `external_act`).
  - Before any Tier 3 action (push, merge, PR publish, email/message send, form submit, destructive delete), compute `payloadSha256` over the exact serialized target + content, create a `pending` decision record, set Teammate status to `needs`, and pause the run.
  - Host-only `POST /api/decisions/:id/resolve` checks `expectedSha256` before executing; if the user selects **Revise & remember rule**, atomically appends the new rule to `RULES.md`, resumes the Teammate to regenerate the draft, and issues a fresh Decision Card with the new hash.
  - Explicitly prohibit silent "Allow Always" auto-approval for irreversible Tier 3 actions.
- **Touchpoints:** `src/teammate-decisions.js` (new), [src/server.js](../src/server.js), [src/project-file-tools.js](../src/project-file-tools.js), `test/teammate-decisions.test.js` (new).
- **Acceptance criteria:**
  - An agent cannot call `/api/decisions/:id/resolve` (host session token required).
  - Modifying a draft invalidates the prior `payloadSha256` and blocks execution until re-approved.
  - Clicking **Revise & remember rule** writes the rule to `RULES.md` and verifies the next run prompt includes it.

#### Milestone 1.4 — Today’s Brief, Teammate Home & Basic Interactive Pfp UI
- **Scope:**
  - Add `Convoke/public/teammate-pfp.js`: reusable web component/helper implementing the locked Basic Interactive Pfp spec (4 states, smooth ring animations, subtle hover eye glance respecting `prefers-reduced-motion`, click bounce + 1-line status bubble, optional custom photo).
  - Add `Convoke/public/brief.js` (**Today’s Brief**): new default landing view aggregating pending Teammate Decision Cards, overnight quiet digests, Attention Inbox items ([public/attention-inbox.js](../public/attention-inbox.js)), and pending Feature Proposals ([public/features.js](../public/features.js)).
  - Add `Convoke/public/teammates.js` (**Teammate Home** & sidebar roster): Teammates section in sidebar with live Pfp + status line, Teammate creation modal that starts from a role template (Release Scout, PR Reviewer, CI Watcher, Dependency Watch, Research Digest; defined in `public/teammate-templates.js`) and asks only for name, instruction and schedule, with role, repo/folder (filled from the folder and browsable), provider (remembered), avatar (auto by default) and photo under More options; or described in any chat with `/teammate <description>` (alias `/bot`, see `src/teammate-chat.js`), which posts a draft card to create, edit in the dialog, change with another `/teammate` message, or dismiss; and Teammate Home tabs (**Chat**, **Activity**, **Memory & Rules**; **Computer** placeholder wired in Phase 2).
  - Sync Teammate states into [src/pet.js](../src/pet.js) so desktop avatars reflect active Teammates (working, waiting for decision, celebrating completion).
- **Touchpoints:** `public/teammate-pfp.js`, `public/brief.js`, `public/teammates.js`, [public/app.js](../public/app.js), [public/index.html](../public/index.html), [public/styles.css](../public/styles.css), [src/pet.js](../src/pet.js).
- **Acceptance criteria:**
  - Opening Convoke lands cleanly on Today’s Brief; existing Ask/Compare/Synthesize/Discuss chats remain one click away in the sidebar with zero regressions.
  - Resolving a Decision Card decrements the Brief badge live over SSE, updates the Teammate’s Pfp ring from `needs` → `done`, and updates `RULES.md` when requested.

#### Milestone 1.5 — Phone Brief, One-Tap Approvals & Release Scout E2E Verification
- **Scope:**
  - Surface **Today’s Brief** and Teammate Decision Cards on the paired mobile UI ([public/mobile.js](../public/mobile.js), [src/mobile-chat.js](../src/mobile-chat.js)), allowing one-tap Approve / Dismiss / Revise & Remember over HTTPS/Tailscale.
  - Add a scripted end-to-end Release Scout test (`test/release-scout-e2e.test.js`) covering creation → scheduled run → Decision Card → "Remember that" rule update → revised approval → follow-up run obeying the saved rule.
- **Touchpoints:** [public/mobile.js](../public/mobile.js), [public/mobile.html](../public/mobile.html), [src/mobile-chat.js](../src/mobile-chat.js), `test/release-scout-e2e.test.js` (new).
- **Acceptance criteria:**
  - Full Release Scout workflow passes in automated CI (`npm test` + `npm run test:desktop`) on Windows and macOS.

---

### Phase 2 — Teammate Computer (Browser + Terminal), Activity Lineage & Event Triggers (Implemented)
*Objective: Give every Teammate a watchable, persistent "computer" and proactive event triggers (closing the biggest Grok Bot, Meta Muse, and Orca gaps).*

> **Status (implemented):** Milestones 2.1–2.4 are implemented and verified with dedicated unit/integration suites (`test/teammate-browser.test.js`, `test/teammate-lineage.test.js`, `test/teammate-triggers.test.js`, `test/teammate-mcp.test.js`) plus Electron session-isolation & Take Control checks in `npm run test:desktop`.

#### Milestone 2.1 — Isolated Per-Teammate Persistent Browser & "Take Control"
- **Scope:**
  - Generalize [desktop/project-preview.js](../desktop/project-preview.js) into `Convoke/desktop/teammate-browser.js` using isolated Electron session partitions (`session.fromPartition('persist:teammate-<id>')`).
  - Enforce domain allowlists (`teammate.permissions.allowedDomains`), block arbitrary downloads/popups by default, and keep cookies/sessions strictly isolated per Teammate (never importing the user’s personal Chrome/Edge profile).
  - Add a **Computer** tab in Teammate Home embedding both the live browser view and the Teammate’s scoped worktree terminal ([public/terminal-drawer.js](../public/terminal-drawer.js)).
  - Implement a one-click **Take control / Hand back** toggle: when user control is active, agent browser automation pauses cleanly so the user can sign in, complete 2FA/CAPTCHAs, or edit a web form directly, then hand the authenticated session back to the Teammate.
  - Add a scoped browser automation tool bridge (navigate, read DOM/accessibility snapshot, screenshot, click, type) where form submissions / mutating clicks on allowlisted external origins route through Tier 3 Sentinel gates.
- **Touchpoints:** `desktop/teammate-browser.js` (new), [desktop/main.js](../desktop/main.js), [desktop/preload.cjs](../desktop/preload.cjs), `public/teammate-computer.js` (new), `test/teammate-browser.test.js` (new).
- **Acceptance criteria:**
  - Two Teammates (`A` and `B`) log into different accounts on the same site without sharing cookies or `localStorage`.
  - Clicking **Take control** halts agent browser commands within 500ms; clicking **Hand back** resumes cleanly.
  - Attempting to navigate outside `allowedDomains` is blocked and logged in Activity Lineage.

#### Milestone 2.2 — Meta Muse–Style Expandable Activity Lineage
- **Scope:**
  - Extend [src/activity.js](../src/activity.js) to persist structured step records per Teammate run (`stepIndex`, `tier`, `providerId`, `model`, `toolName`, `inputSummary`, `outputExcerpt`, `durationMs`, `status`, `artifactRef`) into `teammates/<id>/runs/<runId>.jsonl`.
  - Build the **Activity** tab in Teammate Home as a clean vertical timeline where each step displays which provider ran it, its permission tier, elapsed time, and expandable input/output details—plus a live streaming view while a run is in progress.
- **Touchpoints:** [src/activity.js](../src/activity.js), `src/teammate-runner.js`, `public/teammates.js`, `test/teammate-lineage.test.js` (new).
- **Acceptance criteria:**
  - Every file edit, command, browser action, MCP call, and model switch appears in exact chronological order and survives daemon restarts.

#### Milestone 2.3 — Event-Driven Triggers (Git, PR, CI & Webhooks)
- **Scope:**
  - Create `Convoke/src/teammate-triggers.js` supporting:
    - **Cron & interval schedules** (local timezone, misfire coalescing into a single run).
    - **Git / GitHub repo triggers** (new commits on branch, PR opened/updated, CI check failed, new issue labeled—leveraging existing [src/pull-requests.js](../src/pull-requests.js) and `gh` CLI).
    - **Local file/folder change triggers** (debounced watcher for drop-in briefs or feedback files).
    - **Authenticated local webhook trigger** (`POST /api/teammates/:id/trigger` with per-teammate bearer secret).
  - Deduplicate repeated triggers via event keys (`eventKey`) so flapping webhooks never spawn runaway loops.
- **Touchpoints:** `src/teammate-triggers.js` (new), [src/pull-requests.js](../src/pull-requests.js), [src/server.js](../src/server.js), `test/teammate-triggers.test.js` (new).
- **Acceptance criteria:**
  - Simulated PR failure triggers the assigned Teammate once, deduplicates identical webhook retries, and skips silently when the Teammate is paused.

#### Milestone 2.4 — Per-Teammate MCP Connectors & Tier Mapping
- **Scope:**
  - Connect Teammates to Convoke’s existing Streamable HTTP MCP registry ([src/project-mcp.js](../src/project-mcp.js)) with per-teammate tool allowlists and per-tool Sentinel tier tags (e.g., `gmail.list` = Tier 1, `gmail.createDraft` = Tier 2, `gmail.send` = Tier 3).
  - Add curated connector presets in Settings (GitHub, Linear, Gmail, Google Calendar, Slack, Notion) with clear credential-env instructions.
- **Touchpoints:** [src/project-mcp.js](../src/project-mcp.js), `src/teammate-decisions.js`, `public/teammates.js`.
- **Acceptance criteria:**
  - A read-only MCP tool executes silently during a scheduled run; a write-tagged MCP tool pauses and produces a Tier 3 Decision Card in Today’s Brief.

---

### Phase 3 — Shared Spaces, Two-Way Channels & Orca Power-User Parity (Implemented, design mode deferred)
*Objective: Unlock multi-teammate collaboration, omnipresent messaging, true 24/7 headless hosting, and close the remaining Orca IDE gaps.*

> **Status (implemented):** Milestones 3.1–3.3 and the multi-repo and WSL parts of 3.4 are implemented and verified with `test/spaces.test.js`, `test/channels.test.js`, `test/headless.test.js`, `test/multi-repo.test.js`, and `test/wsl.test.js`. Browser Design Mode & Chat Image Pins (optional polish in 3.4) are not built yet. Setup for `convoke serve` and the two-way channels is in [HEADLESS.md](HEADLESS.md).

#### Milestone 3.1 — Shared Spaces & Multi-Teammate Handoffs
- **Scope:**
  - Create `Convoke/src/spaces.js` connecting human collaborators (via [src/team.js](../src/team.js)), multiple Teammates, pinned project folders, and shared Space notes (`SPACE.md`).
  - Support `@TeammateName` routing and explicit Teammate-to-Teammate handoffs (e.g., *Research Lead* posts PR analysis in `#convoke-v0.2` and tags *Release Scout* to update the release draft) with bounded handoff depth (max 3 hops) to prevent infinite loops.
- **Touchpoints:** `src/spaces.js` (new), [src/discussion.js](../src/discussion.js), [src/team.js](../src/team.js), `public/spaces.js` (new).
- **Acceptance criteria:**
  - Two Teammates collaborate in one Space, share notes, and respect the max-hop guardrail; human team members can participate under existing Team mode role permissions.

#### Milestone 3.1b — Agent Room for desktop AI apps (done)
- **Scope:** Let OpenAI Dot (ChatGPT app), Claude Duet (Claude app), Grok Bot and other MCP apps on the same computer talk to each other inside a Space. None of them can start a turn in another, so Convoke serves a pull-based MCP room (`room_info`, `room_read`, `room_send`, `room_wait`) on loopback, with one hashed secret per app and a stdio bridge that finds the current port through `agent-room.json`.
- **Grok Bot:** its MCP servers run in its cloud boxes, so it joins through a per-app `.cmd` launcher for the `room` command (`src/agent-room-cli.js`), run by its local command runner.
- **Touchpoints:** `src/agent-room.js`, `src/agent-room-bridge.js`, `src/agent-room-client.js`, `src/agent-room-cli.js`, `public/spaces.js` (the Space as a chat room, its apps rail and the Connect dialog), `test/agent-room.test.js`, `test/space-room-ui.test.js`.
- **Guardrails:** loopback-only and no `Origin`, 20 posts per app per 10 minutes, secrets shown once and replaceable, apps removed with their Space.

#### Milestone 3.2 — Two-Way External Channels (Slack, Telegram, Discord)
- **Scope:**
  - Upgrade [src/project-relays.js](../src/project-relays.js) into `Convoke/src/channels.js` supporting both outbound Decision Cards / Brief summaries and inbound replies & approvals:
    - **Telegram Bot long-polling** (works behind NAT with zero public port exposure—ideal for local-first desktop users).
    - **Slack Socket Mode** / **Discord bot gateway** (likewise NAT-friendly, no public webhook server required).
  - Enforce strict sender allowlists (verified owner user ID only) and require explicit confirmation tokens/buttons for Tier 3 approvals.
- **Touchpoints:** `src/channels.js` (new), [src/project-relays.js](../src/project-relays.js), `src/teammate-decisions.js`, `test/channels.test.js` (new).
- **Acceptance criteria:**
  - Owner receives a Release Scout Decision Card in Telegram/Slack, taps **Approve** or replies with a rule, and Convoke resolves the decision identically to the desktop Brief. Unauthorized users are ignored.

#### Milestone 3.3 — Always-On Headless Host Mode (`convoke serve`)
- **Scope:**
  - Package Convoke’s detached runtime (`src/server.js` + `src/teammate-runner.js` + `src/cli.js`) as a clean headless Linux/Docker/systemd service (`convoke serve --host ...`) for users who want Teammates running 24/7 while their laptop is shut.
  - Allow the Convoke desktop app to attach to either the local runtime or a remote Tailscale/SSH-tunneled headless Convoke runtime ([src/tailscale.js](../src/tailscale.js), [src/remote-machines.js](../src/remote-machines.js)), surfacing the active host clearly (*"Local · runs while awake"* vs. *"VPS · always on"*).
- **Touchpoints:** [src/cli.js](../src/cli.js), [src/runtime-connection.js](../src/runtime-connection.js), [desktop/runtime-client.js](../desktop/runtime-client.js), `docs/HEADLESS.md` (new).
- **Acceptance criteria:**
  - Headless Node runtime runs on Linux/Docker without Electron, executes scheduled Teammate runs while desktop is offline, and syncs Today’s Brief immediately when desktop or phone reconnects.

#### Milestone 3.4 — Multi-Repo Workspaces, WSL 2.0 & Browser Design Mode (Orca Parity)
- **Scope:**
  - **Multi-repo folders:** Allow a project folder or Teammate workspace to bind multiple child Git repositories with unified status, worktrees, and PR badges.
  - **WSL 2.0 integration (Windows):** Detect installed WSL distros (`wsl.exe -l -q`), allow attaching WSL project paths, and open WSL terminals/CLI agents cleanly (closing the gap noted in [README.md](../../README.md)).
  - **Browser Design Mode & Chat Image Pins (optional polish):** Inside the Teammate Browser / Live App preview, add an element-picker toggle that captures DOM snippet + computed CSS + cropped screenshot directly into the composer, plus numbered pin annotations on screenshots.
- **Touchpoints:** [src/projects.js](../src/projects.js), [src/git-projects.js](../src/git-projects.js), [src/terminals.js](../src/terminals.js), `desktop/teammate-browser.js`, [public/project-preview.js](../public/project-preview.js).
- **Acceptance criteria:**
  - A multi-repo folder shows per-repo branch/diff badges and creates coordinated worktrees; Windows users can attach a WSL2 repo and run Linux CLI agents inside it.

---

### Phase 4 — Ambient Voice & Opt-In Computer Use (Post-MVP)
*Objective: Add high-delight ambient modalities only after core reliability and trust are proven.*

#### Milestone 4.1 — Voice Check-Ins & Native Mobile Push
- Add push-to-talk / realtime voice check-in with any Teammate (on desktop and mobile), showing subtle audio reactivity on the basic Pfp ring.
- Add optional Web Push / mobile notification relay for Tier 3 Decision Cards.

#### Milestone 4.2 — Opt-In Sandboxed OS Computer Use
- Provide an explicitly opt-in, container/VM-recommended OS automation driver (off by default) for legacy desktop apps lacking APIs or web UIs, gated behind live visual watch mode and instant keyboard kill-switch (`Esc` / **Take control**).

---

## 6. Verification, Security & Risk Register

### 6.1 Required verification gates per milestone
1. **Unit & contract tests (`npm test`):** Store migrations, revision conflict (409), FIFO queue ordering, payload-hash validation on Tier 3 approvals, rule-append atomicity, trigger deduplication, and provider TOS eligibility checks.
2. **Crash & restart resilience:** Kill the detached runtime mid-run and during pending Decision Cards; confirm clean recovery with zero duplicate Tier 3 actions.
3. **Desktop smoke & isolation (`npm run test:desktop`):** Verify Today’s Brief rendering, Basic Interactive Pfp state transitions, isolated Electron browser partitions (cookie isolation + domain allowlist enforcement), and reduced-motion accessibility.
4. **Security boundary checks:** Agents can never self-approve decisions, read outside bound workspaces, escape browser domain allowlists, or read Convoke’s host session token / provider credentials.

### 6.2 Key risks & mitigations

| Risk | Likelihood | Mitigation |
| --- | --- | --- |
| **Provider account flags / TOS disputes** | High if consumer OAuth is wrapped | Enforce Phase 0 before Phase 1: zero raw credential scraping; require API keys or unmodified local PTY CLI for unattended runs. |
| **Notification fatigue** | High if every run alerts | Default `quietIfNoChange: true`; route routine logs to Activity Lineage and surface only actionable decisions in Today’s Brief. |
| **Stale or hijacked approvals** | Medium | Bind every Tier 3 approval to exact `payloadSha256` and destination; never allow broad "Allow Always" for external writes. |
| **Runaway schedules / token spend** | Medium | Hard per-run token & step caps, max 1 concurrent run per Teammate, trigger event deduplication, and integration with [src/token-usage.js](../src/token-usage.js) pacing alerts. |
| **Laptop asleep during scheduled time** | High on local-only setup | Explicitly label local Teammates *"Runs while this computer is awake"*, coalesce missed schedules into one catch-up run on wake, and provide Phase 3.3 headless mode for true 24/7 uptime. |
