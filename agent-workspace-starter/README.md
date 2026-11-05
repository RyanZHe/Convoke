# Convoke Workspace — working starter

A chat-first proof of concept for a general-purpose AI team workspace **intended to become a thin experience layer over a Paperclip fork**. This local starter is **not a cloned/forked Paperclip repository**; direct access to clone it was unavailable in the build environment. It does not pretend offline chat messages are AI responses.

## What works

- **Agent status** shows local Codex, Claude Code, Cursor and other supported installations, workspace availability, executable paths, and last scan time. It refreshes on entry, manually, and every 30 seconds while visible. Sign-in and running/busy state are not checked. Use Settings to change saved availability and paths.
- Create persistent direct/group rooms with stable Manager, Builder and Researcher identities.
- Send and persist messages, `@mention` participants, and target bounded discussion rounds (max 3 agents).
- Choose **Auto**, **Codex**, **Claude Code**, or **Cursor Agent** below the composer. Ask and Discuss run through the selected installed CLI with its existing authentication. No OpenRouter key or fallback is used. Auto chooses the first installed and enabled CLI in that order; explicit choices never silently switch providers.
- Compare shows the agents included in the comparison, with controls to add available agents and remove participants. Selections are saved locally per chat and require at least two available agents. Only the selected agents run, and their answers appear side by side as they finish. Each active agent has a named typing indicator. Synthesize compares all enabled chat agents and asks the selected CLI for a synthesis. These modes use your provider accounts and usage limits.
- Compare provides a model selector for each agent, plus custom model IDs. Codex choices come from its local model catalog, Claude offers Sonnet/Opus/Haiku aliases, and Cursor choices come from `--list-models` when available. The selected model is passed to that agent's CLI with `--model`. Comparison agents and model choices are saved with each chat. Settings provides the default **Chat model** for each agent.
- Replies show the model reported by the CLI. If only the requested model is known, it is marked **selected**. If neither is known, the label reads **CLI default (not disclosed)**; historical messages do not infer a model from current settings.
- The header controls collapse or reopen either side panel, and the workspace saves their visibility preferences. Comparison panels expand into the released space. On compact windows, the right panel opens as a drawer with its own close button.
- **Plan usage** in the chat header shows subscription quota windows and reset times, independently of panel visibility. Codex uses the read-only app-server account/rate-limit interface with its existing sign-in; results refresh while the app is visible, after replies, or manually. Claude captures rate-limit events from streamed replies, including limit-reached reports, and retains the last reported snapshot. Cursor quota data is marked unavailable through this adapter. Missing percentages are never displayed as zero, and failed Codex refreshes mark previous readings as stale. Token counts are not used to estimate subscription quotas.
- With a Paperclip token/company/assignee ID: explicitly create an assigned issue and refresh its status.
- Inspect which tasks were created from which conversations.
- Open **Settings** to discover locally installed agent runtimes: Codex, Claude Code, Gemini CLI, Cursor Agent, and OpenCode. Cursor and Antigravity desktop installations are listed separately. Discovery scans PATH and common installation locations, including Windows npm shims and desktop-managed Codex binaries. Rescan after installing a runtime or provide an absolute executable path for a custom location. Enable/disable preferences and path overrides persist locally.
- Runtime discovery only inspects file metadata; it never launches agents or reads their credentials. Submitting a chat launches the selected CLI; the CLI handles its own credentials. Sign in in a terminal before chatting (`codex login`, `claude` then `/login`, or `agent login`). Cursor's desktop app alone is not its Agent CLI. Gemini, OpenCode, and Antigravity remain discovery-only. WSL installations are not scanned. Restart the server if its inherited PATH changes.
- Chat runs from an isolated temporary directory with bounded output, a three-minute timeout per reply, cancellation on disconnect/exit, and at most three concurrent CLI processes. Codex uses a read-only sandbox and ignores user configuration; Claude has built-in tools, MCP configuration, and skills disabled; Cursor uses Ask mode. These are conversational adapters, not a repository editing workflow. Recent attributed messages are supplied for context on each turn; chats don't resume unrelated CLI sessions. CLI model defaults apply. The CLI may still contact its hosted provider; this is not offline model inference.

## Run

Requires Node.js >= 22. Development uses Electron; packaged apps include their own runtime.

```bash
cd agent-workspace-starter
npm ci
npm test
npm start
# Opens the Convoke desktop window
```

The Windows/macOS desktop app uses Electron with native window controls, application menus, standard editing shortcuts, single-instance handling, and macOS Dock reactivation. The interface uses HTML/CSS inside a sandboxed renderer. Its backend starts and stops with the app on a private, randomly assigned loopback port; a per-launch token restricts access to the desktop session. No separate server or browser is required.

Desktop conversations and settings live in Electron's user-data directory (`%APPDATA%/Convoke` on Windows; `~/Library/Application Support/Convoke` on macOS). Existing installations continue using their previous `Teammates` profile directory to preserve chats, settings, and browser preferences through the rename. On the first development launch, the existing `.local/state.json` is copied there if present. Installed builds do not bundle development data or credentials. To transfer an existing workspace to another machine, copy `state.json` into that machine's app data directory while the app is closed.

Use `npm run test:desktop` to check the real desktop renderer and API connection with isolated test data and stub CLI replies. `npm run pack` creates an unpacked application in `dist/`; `npm run dist:win` creates a Windows installer. On a Mac, `npm run dist:mac -- --arm64` or `--x64` creates a DMG and ZIP for that architecture. Distribution signing/notarization requires your own platform certificates; these are unsigned development builds. Build and verify macOS releases on macOS.

For browser-based development, `npm run start:web` still serves `http://127.0.0.1:3788`. Its `.local/state.json` is separate from desktop storage after the initial copy.

Copy `.env.example` values into your shell environment if you want Paperclip integration. Chat uses the selected CLI's own authentication. Never put API keys into frontend files or commit them.

```bash
export PAPERCLIP_BASE_URL='http://127.0.0.1:3100'
export PAPERCLIP_API_KEY='...'
export PAPERCLIP_COMPANY_ID='...'
export PAPERCLIP_AGENT_BUILDER_ID='...'
npm start
```

In the UI, type `@Builder` and choose **Discuss** to ask just Builder; without a mention all group participants respond, capped at 3. All teammate personas in Ask/Discuss use your selected CLI; replies show which CLI answered. Choose **Compare** for independently attributed local-agent results, **Synthesize** for a combined answer, and **Delegate** to create a task in Paperclip (selectable assignee). Chat requests run only when an explicit mode is submitted; read-only model and plan usage checks can run as the interface refreshes.

CLI adapter references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude Code CLI](https://code.claude.com/docs/en/cli-reference), and [Cursor CLI parameters](https://cursor.com/docs/cli/reference/parameters).

## Constraints

- Local single-user development prototype only. No auth, access-control lists, live event streaming, or production database. Bind only to loopback; do not expose it publicly.
- No automatic scheduling/execution of created Paperclip issues is claimed. Paperclip owns execution and its credentials/permissions.
- Paperclip live workflows require real credentials and a running Paperclip instance.
- For production, move `Conversation`, `Participant`, `Message`, `DiscussionRun`, `ModelRun` and `WorkLink` into the fork's Postgres/Drizzle schema; reuse its auth middleware and server utilities.

Product design and build plan: [docs/PRODUCT.md](docs/PRODUCT.md).
