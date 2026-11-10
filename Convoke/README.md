# Convoke Workspace — working starter

A chat-first proof of concept for a general-purpose AI team workspace **intended to become a thin experience layer over a Paperclip fork**. This local starter is **not a cloned/forked Paperclip repository**; direct access to clone it was unavailable in the build environment. It does not pretend offline chat messages are AI responses.

## What works

- **Agent status** shows local Codex, Claude Code, Cursor and other supported installations, workspace availability, executable paths, and last scan time. It refreshes on entry, manually, and every 30 seconds while visible. Sign-in and running/busy state are not checked. Use Settings to change saved availability and paths.
- Archive conversations and restore them from the Archived list. Delete conversations with confirmation to remove local history and task links; external Paperclip tasks remain. Active replies must finish first.
- Create persistent direct/group rooms with stable Manager, Builder and Researcher identities.
- Send and persist messages and `@mention` participants. The composer offers **Discuss** in group conversations and **Ask**, **Compare**, and **Synthesize** in direct ones.
- Choose **Auto**, **Codex**, **Claude Code**, or **Cursor Agent** below the composer. Ask runs through the selected installed CLI with its existing authentication. No OpenRouter key or fallback is used. Auto chooses the first installed and enabled CLI in that order; explicit choices never silently switch providers.
- The composer model chip opens a four-stop **Light / Standard / High / Ultra** slider. Presets choose a discovered model and thinking level from enabled agents; when a matching family is unavailable, Codex or Claude uses its configured default model with the preset thinking level. Project chats exclude Cursor. The picker displays the actual selection, saves agent, model, and thinking choices per chat, and offers the original agent, model, thinking, and Cursor speed controls under **Custom**. Compare retains its per-agent controls.
- Compare shows the agents included in the comparison, with controls to add available agents and remove participants. Selections are saved locally per chat and require at least two available agents. Only the selected agents run, and their answers appear side by side as they finish. Each active agent has a named typing indicator. Synthesize compares all enabled chat agents and asks the selected CLI for a synthesis. These modes use your provider accounts and usage limits.
- Compare provides a model selector for each agent, plus custom model IDs. Codex choices come from its local model catalog, Claude offers Sonnet/Opus/Haiku aliases, and Cursor choices come from `--list-models` when available, filtered to the $30 Premium included-quota families: Grok 4.7, Grok 4.6, Grok 4.5, and Composer 2.5 (including available variants). This plan filter follows https://cursor.com/docs/models-and-pricing; the CLI catalog itself does not report quota eligibility. Saved models outside this list, custom IDs, and the CLI default are marked as having variable billing; third-party models require separate prepaid credit. The included weekly pool is shared with Grok. The selected model is passed to that agent's CLI with `--model`. Comparison agents and model choices are saved with each chat. Settings provides the default **Chat model** for each agent.
- Replies show the model reported by the CLI. If only the requested model is known, it is marked **selected**. If neither is known, the label reads **CLI default (not disclosed)**; historical messages do not infer a model from current settings.
- The header controls collapse or reopen either side panel, and the workspace saves their visibility preferences. Comparison panels expand into the released space. On compact windows, the right panel opens as a drawer with its own close button.
- **Plan usage** in the chat header shows subscription quota windows and reset times, independently of panel visibility. Codex uses its read-only app-server account/rate-limit interface. Claude reads the OAuth usage API using its existing Claude Code sign-in, including session, weekly, and model-specific quotas when reported. Cursor reads its account dashboard API using the local desktop or Agent CLI sign-in, including monthly included usage, Auto/API-model breakdowns, and legacy request allowances when reported. All three refresh independently while visible, after replies, or manually; background reads are cached for one minute. Missing percentages never become zero. Temporary Claude/Cursor failures retain measurements only for the same account/credential and mark them stale; sign-in errors clear old measurements. Tokens are never used to estimate subscription quota.
- Group conversations use **Discuss** only: each teammate in the room replies in turn through the selected local agent (an @mention narrows it to those teammates). Ask, Compare, and Synthesize are offered in direct conversations, which default to **Ask**. The server enforces this: group rooms accept only `discuss` (and the API-only `delegate`); other modes return 400. Requests that omit `mode` follow the same defaults.
- The server API still supports Paperclip delegation (`mode: "delegate"`), but the composer no longer offers it.
- Open **Settings** to discover locally installed agent runtimes: Codex, Claude Code, Gemini CLI, Cursor Agent, and OpenCode. Cursor and Antigravity desktop installations are listed separately. Discovery scans PATH and common installation locations, including Windows npm shims and desktop-managed Codex binaries. Rescan after installing a runtime or provide an absolute executable path for a custom location. Enable/disable preferences and path overrides persist locally.
- Runtime discovery only inspects file metadata; it never launches agents or reads their credentials. Submitting a chat launches the selected CLI; the CLI handles its own credentials. Sign in in a terminal before chatting (`codex login`, `claude` then `/login`, or `agent login`). Cursor's desktop app alone is not its Agent CLI. Gemini, OpenCode, and Antigravity remain discovery-only. WSL installations are not scanned. Restart the server if its inherited PATH changes.
- **Project folder.** Attach a folder to a conversation from the chip beside Web search or the right panel (the desktop app offers a folder dialog; in a browser, type the path). **Ask** and **Discuss** replies then run inside that folder with Codex or Claude Code, and the thread shows the work as it happens: what the agent says, each file it reads or edits, each command and its output. The finished reply keeps a collapsed record of those steps and the files changed. **Stop** ends a running reply; changes already made stay in the folder.
  - Access is per conversation and starts as **Read-only**: Codex runs in its `read-only` sandbox, and Claude Code gets only Read, Glob, and Grep. **Can edit** lets the agent change files and run commands without asking each time: Codex runs in its `workspace-write` sandbox, and Claude Code adds Edit, Write, and Bash with file edits auto-accepted. Claude Code's file tools are confined to the folder (`--restricted`), but **commands it runs through Bash are not sandboxed** and can reach anything your account can. Use Can edit only on folders and requests you trust; file contents and web pages can carry instructions aimed at the agent.
  - Cursor Agent cannot work in a project folder, because its only way to write files (`--force`) also lifts every limit on commands. Compare and Synthesize stay conversational and do not use the folder. User and project settings files and MCP servers are not loaded. On Windows, Convoke passes Codex `windows.sandbox=unelevated`, since ignoring user configuration would otherwise leave it with no sandbox and every command refused.
  - Each reply starts a new agent session with the recent conversation as context; the agent does not remember files it read in an earlier turn. Project replies may run for 20 minutes. There is no diff view, undo, or per-action approval yet: review changes with your own tools, and prefer a git repository with a clean working tree.
- Without a project folder, chat runs from an isolated temporary directory with bounded output, a three-minute timeout per reply, cancellation on disconnect/exit, and at most three concurrent CLI processes. Codex uses a read-only sandbox and ignores user configuration; Claude has built-in tools, MCP configuration, and skills disabled; Cursor uses Ask mode. These are conversational adapters, not a repository editing workflow. Recent attributed messages are supplied for context on each turn; chats don't resume unrelated CLI sessions. CLI model defaults apply. The CLI may still contact its hosted provider; this is not offline model inference.

## Run

Requires Node.js >= 22. Development uses Electron; packaged apps include their own runtime.

```bash
cd Convoke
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

Subscription usage follows the account API approach documented by [CodexBar for Claude](https://github.com/steipete/CodexBar/blob/main/docs/claude.md) and [Cursor](https://github.com/steipete/CodexBar/blob/main/docs/cursor.md). Usage readers access existing local sign-in credentials only on the backend and send them only to their provider's HTTPS endpoints, with redirects disabled. Credentials and account identifiers are not sent to the renderer or saved in conversation storage. Claude uses `CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`), or an explicit `CLAUDE_CODE_OAUTH_TOKEN` override; usage requires the `user:profile` scope. Expired Claude access tokens are renewed automatically through the provider OAuth refresh endpoint when a refresh token is present. A rejected access token gets one renewal attempt. Rotated credentials are saved atomically back to the selected Claude Code profile, preserving unrelated credential fields and existing permissions; concurrent Convoke renewals are combined and a newer CLI login is not overwritten when detected. Explicit environment-token overrides are never renewed. Revoked or nonrenewable sessions still require claude auth login. This file-based Claude source does not import macOS Keychain credentials.

Cursor's desktop `User/globalStorage/state.vscdb` is opened read-only under `%APPDATA%/Cursor` on Windows, `~/Library/Application Support/Cursor` on macOS, or `$XDG_CONFIG_HOME/Cursor` (default `~/.config/Cursor`) on Linux. The CLI fallback reads `%APPDATA%/cursor/auth.json` or `$XDG_CONFIG_HOME/cursor/auth.json` (default `~/.config/cursor/auth.json`). Expired JWTs are rejected locally. The Windows desktop app can decrypt Cursor safe-storage tokens through Electron; encrypted tokens unavailable to the reader require the CLI sign-in fallback. Browser cookies are not imported. These provider account endpoints may change independently of the CLI; failed reads show recovery instructions.

```bash
export PAPERCLIP_BASE_URL='http://127.0.0.1:3100'
export PAPERCLIP_API_KEY='...'
export PAPERCLIP_COMPANY_ID='...'
export PAPERCLIP_AGENT_BUILDER_ID='...'
npm start
```

In a group conversation, send a message and every teammate replies in turn, or type `@Builder` to hear only from Builder. In a direct conversation, use **Ask**. Teammate personas use your selected CLI; replies show which CLI answered. Choose **Compare** for independently attributed local-agent results, or **Synthesize** for a combined answer. Chat requests run only when an explicit mode is submitted; read-only model and plan usage checks can run as the interface refreshes.

CLI adapter references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude Code CLI](https://code.claude.com/docs/en/cli-reference), and [Cursor CLI parameters](https://cursor.com/docs/cli/reference/parameters).

## CI/CD

The [GitHub Actions workflow](../.github/workflows/ci.yml) runs on branch pushes,
pull requests, and manual dispatches. It installs from the lockfile and runs
`npm test` on Windows, macOS, and Linux with Node 24, plus Linux with Node 22.
After tests pass, Windows and macOS runners execute `npm run test:desktop` and
build Windows x64 NSIS and macOS arm64/x64 DMG/ZIP installers. Download these
from the workflow run's artifacts (retained for 14 days). Desktop smoke tests
run on the runner's native architecture; the macOS x64 package also needs a
manual check on Intel hardware before distribution.

To publish a release, first commit the desired app changes and workflow, then
update the version and lockfile together from `Convoke/`:

```bash
npm version 0.1.1 --no-git-tag-version
git add package.json package-lock.json
git commit -m "Release 0.1.1"
git tag v0.1.1
git push origin HEAD
git push origin v0.1.1
```

Use the actual release version in place of `0.1.1`. The tag must match both
package files. A tag push repeats all checks and builds, then publishes a GitHub
Release with installers, generated release notes, and `SHA256SUMS`. Tags such as
`v0.2.0-beta.1` create prereleases. Branch pushes, PRs, and manual runs upload
artifacts without publishing a release. If a release already exists, publication
fails rather than replacing its assets; use a new version for changed binaries.

Enable GitHub Actions in the repository and allow the official `actions/*`
actions. Publishing uses the built-in `GITHUB_TOKEN` with `contents: write` only
in the release job; no personal token, provider login, or deployment secret is
needed. Builds are unsigned and macOS builds are not notarized; configure signing
and notarization before distributing trusted production installers. This pipeline
distributes the local desktop app through GitHub Releases. The web development
server remains local. Actions are pinned to commit SHAs, with weekly Dependabot
updates. Repository branch protection can require the test and desktop checks.

## Constraints

- Local single-user development prototype only. No auth, access-control lists, or production database. Live progress is polled from the local server several times a second rather than pushed. Bind only to loopback; do not expose it publicly.
- No automatic scheduling/execution of created Paperclip issues is claimed. Paperclip owns execution and its credentials/permissions.
- Paperclip live workflows require real credentials and a running Paperclip instance.
- For production, move `Conversation`, `Participant`, `Message`, `DiscussionRun`, `ModelRun` and `WorkLink` into the fork's Postgres/Drizzle schema; reuse its auth middleware and server utilities.

Product design and build plan: [docs/PRODUCT.md](docs/PRODUCT.md).
