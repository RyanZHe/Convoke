# Teammates Workspace — working starter

A chat-first proof of concept for a general-purpose AI team workspace **intended to become a thin experience layer over a Paperclip fork**. This local starter is **not a cloned/forked Paperclip repository**; direct access to clone it was unavailable in the build environment. It does not pretend offline chat messages are AI responses.

## What works

- Create persistent direct/group rooms with stable Manager, Builder and Researcher identities.
- Send and persist messages, `@mention` participants, and target bounded discussion rounds (max 3 agents).
- With an OpenRouter key: ask an agent, discuss with a group, compare 3 models, or invoke real `openrouter/fusion`.
- With a Paperclip token/company/assignee ID: explicitly create an assigned issue and refresh its status.
- Inspect which tasks were created from which conversations.
- Open **Settings** to discover locally installed agent runtimes: Codex, Claude Code, Gemini CLI, Cursor Agent, and OpenCode. Cursor and Antigravity desktop installations are listed separately. Discovery scans PATH and common installation locations, including Windows npm shims and desktop-managed Codex binaries. Rescan after installing a runtime or provide an absolute executable path for a custom location. Enable/disable preferences and path overrides persist locally.
- Runtime discovery only inspects file metadata; it never launches agents or reads their credentials. Detection does not verify authentication or connect local task execution. Chat still uses OpenRouter and delegation still uses Paperclip. WSL installations are not scanned. Restart the server if its inherited PATH changes.

## Run

Requires Node.js >= 20. Zero npm dependencies.

```bash
cd agent-workspace-starter
npm test
npm start
# http://127.0.0.1:3788
```

Copy `.env.example` values into your shell environment if you want live provider integration. Never put API keys into frontend files or commit them.

```bash
export OPENROUTER_API_KEY='...'
export PAPERCLIP_BASE_URL='http://127.0.0.1:3100'
export PAPERCLIP_API_KEY='...'
export PAPERCLIP_COMPANY_ID='...'
export PAPERCLIP_AGENT_BUILDER_ID='...'
npm start
```

In the UI, type `@Builder` and choose **Discuss** to ask just Builder; without a mention all group participants respond, capped at 3. Choose **Compare** for independently attributed LLM results, **Fusion** for the official OpenRouter Fusion router, and **Delegate** to create a task in Paperclip (selectable assignee). External calls run only when an explicit mode is submitted.

## Constraints

- Local single-user development prototype only. No auth, access-control lists, live event streaming, or production database. Bind only to loopback; do not expose it publicly.
- No automatic scheduling/execution of created Paperclip issues is claimed. Paperclip owns execution and its credentials/permissions.
- External live workflows are **not tested here** without real credentials and a running Paperclip instance.
- For production, move `Conversation`, `Participant`, `Message`, `DiscussionRun`, `ModelRun` and `WorkLink` into the fork's Postgres/Drizzle schema; reuse its auth middleware and server utilities.

Product design and build plan: [docs/PRODUCT.md](docs/PRODUCT.md).
