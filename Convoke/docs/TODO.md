# Convoke Feature TODO

Missing features and improvements identified by comparing Convoke against current multi-agent and local workspace tools (Orca, Conductor, Alma, Herdr, and Raft).

## High Priority — Core Coding & Multi-Agent Workflow

- [x] **Live project preview per worktree**
  - Open **Live app** from a candidate’s **Git diff** in the desktop app. Start each dev server from its worktree terminal, then load its loopback URL. **Compare** shows both running implementations side by side on separate ports. See [PRODUCT.md](PRODUCT.md).

- [x] **PR follow-through after creation**
  - PRs opened or found through **Open PR** stay linked to the conversation. The **PRs** tab refreshes CI and review status and lets users review and send failed GitHub Actions log excerpts or review comments to an agent in the original checkout.

- [x] **User-configured MCP servers & Skills**
  - Register Streamable HTTP servers with explicit tool names and reusable skill instructions in **Settings**. Select them for a project or override the selection in a conversation. Skills work across providers, and native Claude and Codex can share the MCP toolset in Compare.

- [x] **Candidate verification in Compare worktrees**
  - **Git diff → Compare diffs → Verify candidates** runs the same shell command in each candidate worktree and shows its outcome, exit code, and output beside the diff.

- [x] **Merge recovery when base branch has moved**
  - **Save recovery branch** captures committed and uncommitted candidate changes on a new local branch for later integration, including when the attached checkout has local changes or has advanced.

## Medium Priority — Persistence, Automation & Reuse

- [ ] **Detached background daemon**
  - *Current gap:* Electron embeds the HTTP server in-process ([desktop/main.js](../desktop/main.js)), closing the app kills all terminal PTYs ([src/terminals.js](../src/terminals.js)), and `/loop --every` schedules only fire while the app is open ([src/loop-schedule.js](../src/loop-schedule.js)).
  - *Goal:* Separate the runtime/server into a lightweight local background daemon so active runs, terminals, and schedules survive closing or updating the UI, with clean desktop/web/mobile reattach.

- [ ] **Mobile project monitoring & IM approval relays**
  - *Current gap:* Phone access is limited to project-free Ask conversations over the same LAN subnet ([src/mobile-chat.js](../src/mobile-chat.js), [src/mobile-lan.js](../src/mobile-lan.js)).
  - *Goal:* Start with read-only project run status and completion/approval alerts on mobile, then add approve/reply controls and optional Telegram/Discord/Slack relays for blocked agents.

- [ ] **Cross-conversation memory**
  - *Current gap:* Context is scoped to a single thread/provider session (plus per-room **Room notes** in Discuss).
  - *Goal:* Add a local persistent memory store (user preferences, repository conventions, recurring decisions) with semantic retrieval injected into Ask/Compare/Discuss turns, plus a UI to inspect and edit saved memories.

- [ ] **Prompt Apps & saved prompt templates**
  - *Current gap:* Convoke has model presets ([public/model-presets.js](../public/model-presets.js)) and prompt improvement, but no reusable user-saved workflows.
  - *Goal:* Support saved prompt templates with typed input fields that can pin a mode (Ask / Compare / Synthesize), model preset, and skills.

- [ ] **Richer scheduled tasks & management UI**
  - *Current gap:* Scheduling is limited to interval-only `/loop --every <interval>` slash commands ([src/loop-schedule.js](../src/loop-schedule.js)).
  - *Goal:* Support calendar/cron schedules (e.g., daily digests), one-shot reminders, and a dedicated panel to view, pause, and run scheduled tasks.

- [ ] **JSON CLI & local socket API for agent orchestration**
  - *Current gap:* Subagents are tool-less text calls with no file or shell access ([src/subagents.js](../src/subagents.js), [PRODUCT.md](PRODUCT.md)), and external scripts cannot drive Convoke.
  - *Goal:* Expose a structured JSON CLI / local API so scripts or lead agents can programmatically launch Compare/Discuss runs, spawn full worktree-backed coding subagents, inspect state, and wait for completion.

## Lower Priority — Remote, Terminal & Platform Expansion

- [ ] **SSH-backed remote projects & unified multi-machine sidebar**
  - *Current gap:* Project attachment, worktrees, and terminals are local-only.
  - *Goal:* Connect remote dev boxes or VPS instances over SSH so remote repos, terminals, and agents appear in the same sidebar and Attention Inbox as local workspaces.

- [ ] **Terminal-pane agent state detection**
  - *Current gap:* The terminal drawer runs up to 6 raw shells per chat ([src/terminals.js](../src/terminals.js)) with no visibility into CLI agents running inside them.
  - *Goal:* Detect `working` / `blocked` / `done` states for CLI coding agents (Claude Code, Codex, OpenCode, etc.) launched in Convoke terminals and surface them in the Attention Inbox.

- [ ] **React / JSX interactive artifact preview**
  - *Current gap:* Sandboxed artifact preview supports HTML, SVG, charts, and Mermaid ([PRODUCT.md](PRODUCT.md)).
  - *Goal:* Add live React/JSX component rendering so UI prototypes generated during Compare can be interacted with directly.

- [ ] **Plugin hooks for custom right-side panels**
  - *Current gap:* Right-hand workspace panels (diff, preview, research, terminal) are hardcoded.
  - *Goal:* Expose a lightweight plugin API for custom panels (e.g., Kanban board, custom test runner, notification relays).

- [ ] **Shared multi-user + multi-agent channels (team mode)**
  - *Current gap:* Convoke is strictly single-user and local.
  - *Goal:* Shared rooms for multiple people and agents with durable identities (defer until core single-developer coding workflow items above are complete).
