# Convoke Feature TODO

Missing features and improvements identified by comparing Convoke against current multi-agent and local workspace tools (Orca, Conductor, Alma, Herdr, and Raft).

## High Priority — Core Coding & Multi-Agent Workflow

- [x] **Live project preview per worktree**
  - Open **Live app** from a candidate’s **Git diff** in the desktop app. Start each dev server from its worktree terminal, then load its loopback URL. **Compare** shows both running implementations side by side on separate ports. See [PRODUCT.md](PRODUCT.md).

- [ ] **PR follow-through after creation**
  - *Current gap:* `reviewAction` pushes and opens a PR via `gh`, then the in-app workflow stops at returning the URL ([src/git-review.js](../src/git-review.js)).
  - *Goal:* Keep opened PRs linked to their conversation, display live CI check and review status, and let users send a failing check log or review comment straight back to the agent with context.

- [ ] **User-configured MCP servers & Skills**
  - *Current gap:* MCP is used only internally for loopback project tools, TODOs, and subagents; external MCP servers, skills, and plugins are explicitly disabled ([src/sdk-worker.js](../src/sdk-worker.js), [src/project-mcp.js](../src/project-mcp.js)).
  - *Goal:* Add Settings UI to register external MCP servers and reusable project/domain Skills, toggleable per project or conversation so providers can be compared on the same toolset.

- [ ] **Candidate verification in Compare worktrees**
  - *Current gap:* Compare shows diffs side by side, but does not verify whether each candidate builds or passes tests.
  - *Goal:* Let users run the same build/test command across every candidate worktree and display pass/fail results and logs beside each diff.

- [ ] **Merge recovery when base branch has moved**
  - *Current gap:* **Merge this one** requires the root checkout to be clean and still at the original `tree.base` commit ([src/git-review.js](../src/git-review.js)).
  - *Goal:* Add a recovery path (three-way apply, rebase, or branch creation from the candidate worktree) when the original checkout is dirty or has advanced.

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
