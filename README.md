# Convoke Workspace — working starter

A local workspace for chatting with Codex, Claude, Cursor, Antigravity ACP, OpenCode Go, OpenCode Zen, and OpenRouter, comparing their answers, and working in project folders.

## Goals

In Ask, send `/goal <objective>` to keep one objective active in the conversation. Include a finish line the worker can check. Use `/goal` for status, `/goal pause`, `/goal resume`, or `/goal clear`. Stop pauses the goal. For a token budget use `/goal --budget 20000 <objective>`. Usage is checked between turns, so a final call can exceed the budget. Missing usage pauses further budgeted work.

Convoke saves the objective, worker settings, project path, turn count and reported usage. When the room is idle it starts a fresh worker call with the objective and recent conversation history, using Ask project permissions. The worker reports its evidence and whether to continue, complete or stop for a blocker. A continuation with no reported tool activity pauses the goal. Archived rooms wait. After restart, idle active goals continue and interrupted turns pause for inspection.

## Task loops

In Ask, send `/loop` followed by a task and any acceptance criteria. For example, `/loop Turn the notes above into a release checklist. Give each step an owner and a completion check.` The selected provider does the work. To have another agent review each attempt, use e.g. `/loop --reviewer claude Write a release checklist with owners` with Codex selected. The reviewer receives the goal, recent chat context, and proposed answer. Reviewer choices are `codex`, `claude`, `cursor`, `antigravity`, `opencode-go`, `opencode-zen`, and `openrouter`. Omitting the flag uses a fresh session of the worker for review. If the reviewer requests changes, the next attempt receives the previous answer and feedback. The loop stops on acceptance, a repeated answer, cancellation, or three attempts. The worker can use an attached project with the same permissions as Ask. The reviewer evaluates the reported work in chat. If a required capability or user input is missing, the reviewer can end the loop with the worker?s blocker report. Runs are kept in memory until they finish.

To run a loop on an interval, send `/loop --every 30m --reviewer claude Summarize outstanding work in this project` in Ask. Use whole minutes (`m`), hours (`h`), or days (`d`). The first run is due after one interval. Each chat holds one schedule; another `--every` command replaces it. Use `/loop --schedule` for its task and next due time, or `/loop --unschedule` to stop future runs. Schedules persist across restarts. Convoke must be running to execute them. Busy and archived chats wait, and missed intervals result in a single overdue run. Changing the attached folder disables the schedule at dispatch.

## What works

- **Ask** uses the selected provider's native session. Each conversation keeps separate memory for each provider. The first turn includes saved conversation history; later turns send new messages and relevant replies from other providers without replaying the agent's own previous answer.
- **Auto** (in the model picker) routes each Ask message by category of work: debugging, coding, legal, health, finance, economics, strategy, research, writing, quick question, or general. The draft is classified locally as you type, with no model call. Each category weighs quality, speed and price differently, and harder requests lean further toward quality and a higher thinking level. Quality uses that category's [Artificial Analysis](https://artificialanalysis.ai/) score where one exists, otherwise the Intelligence Index. Candidates are the enabled agents' available catalog models that have scores. Auto also factors in each provider's quota pacing (preferring providers below pace and steering away from providers burning above pace or near a quota window limit, using the windows that apply to each model). Under **Settings > Local runtimes > Available models**, you can choose which models each provider exposes (such as restricting Cursor to Grok and Composer models), which limits Auto routing, model pickers, Synthesize, and subagents to that list. Project folders allow only Codex and Claude, Web search allows only agents that support it, and agents with exhausted quota are skipped. Add a free Artificial Analysis Data API key under **Settings > Auto routing**, or set `ARTIFICIAL_ANALYSIS_API_KEY`. Scores refresh at most daily and stay on this computer, and the key is never sent to the app window. Without scores, Auto falls back to choosing a Light, Standard, High or Ultra preset. For routine coding, Auto shortlists models scoring at least 90% of the strongest eligible coding score, using the engineering index when coding scores are unavailable. It protects scarce quota windows, then chooses the lowest known benchmark price. In project chats, if the same named test still fails after two recorded edits, Auto raises Codex or Claude thinking one level on the same eligible model and shows why in the picker.
- **Free only** in the Ask picker routes text and text attachments to enabled OpenRouter `:free` models. If the free quota runs out or the request needs project access, images, or web search, the picker explains why the message cannot be sent.
- **Compare** runs selected agents independently in fresh sessions; completed Compare replies offer **Continue with &lt;Agent&gt;** (to carry that reply into Ask) and **Synthesize these answers** (to synthesize those answers on demand). **Synthesize** refreshes the account catalogs and uses the strongest advertised model from each enabled provider, with Cursor restricted to its best Grok model. Gemini prefers Neon, then Argon, then Hydrogen over legacy Pro/Flash. It combines available answers in a separate session, preferring Claude's strongest model (Fable when advertised). Explicit quota or model-access failures automatically try other advertised models; Claude tries Fable, then Opus, Sonnet, and Haiku when advertised, before switching providers. If the final provider is unavailable, another successful participant synthesizes the answer. Antigravity reply timeouts try the next advertised model; startup and sign-in timeouts skip model fallback. If all attempts fail, that participant remains available for an individual retry. Unavailable participants remain visible as errors and are excluded from the final inputs; at least one successful answer is required. Other failures still require retry. It ignores the chat picker and saved model defaults. New turns refresh selection; retries retain successful choices with fallback when needed. Unrecognized families retain provider catalog order; missing catalogs require a model refresh or sign-in. Neither changes Ask memory. Agent selection, model choices, and conversation history remain local.
- **Discuss** is a group chat between you and at least two selected agents. Agents take turns and speak when they have something to add. Use `@codex`, `@claude`, `@cursor`, `@antigravity`, `@opencode-go`, `@opencode-zen`, `@openrouter` or `@all` to require a reply, or reply directly to an agent’s message. You can react with emojis and send messages while agents are replying. After eight agent messages, use **Continue discussion** or send another message. Each room saves its participants, models, and thinking settings. Use **Room notes** to pin a brief above the thread. Agents get the current notes on every turn and can append decisions. Native agents resume their own Discuss sessions across restarts, separate from Ask. CLI compatibility uses the notes and recent messages in each fresh session.
- **Per-conversation concurrency, queueing, attention inbox & live streaming:** Running turns are scoped to each conversation rather than locking the whole app (queueing extra parallel provider slots instead of failing), so you can start new chats or switch between conversations while an agent is replying. In Ask, Compare, and Synthesize, messages submitted while a conversation is running can be queued and edited before dispatch. Progress and replies stream live over Server-Sent Events (`/api/events`) with automatic polling fallback. The **Attention inbox** (header bell icon or `Alt+I`, plus a sidebar alert and conversation status dots) gathers pending approval requests (with inline Allow/Deny), failed turns, paused discussions (with inline Continue), blocked/completed goals, ready worktrees, and unread finished background runs in one list, paired with configurable desktop notifications under **Settings > Desktop notifications**.
- **Usage forecasts for parallel runs:** Before sending in **Compare**, **Synthesize**, or **Discuss**, a compact inline forecast strip estimates each provider's quota impact (for example `~4.5% of 5-hour` and `2×` for Claude in Synthesize), projected window usage, API-equivalent cost when available, and warnings when a run may push a provider above pace or near its limit. Click **Details** for per-agent projected bars and reset times; estimates automatically calibrate from observed before/after quota changes on completed runs.
- **Session clarity, tool plans, compaction & undo:** Ask replies indicate whether native session memory was resumed or started fresh, live agent plans/checklists render in the activity timeline without resetting expanded tool outputs, long threads can be summarized via **Compact conversation** (keeping a full backup branch), and deleting a turn/error supports 30-second **Undo**.
- **Rich visuals, large pastes & reading comfort:** Charts support multi-series + titles, Mermaid diagrams follow Dark/Light theme changes live and open in a zoomable SVG lightbox, large text pastes (>6 KB or 80+ lines) convert into previewable `.txt` attachments, conversations show day dividers (`Today`, `Yesterday`), and Settings includes configurable reading width and font size alongside stacked actionable toasts and Markdown/rich-text copy & slugified export.
- Native sessions survive app restarts. Changing provider credentials, connection type, web access, or the attached project's path/access starts a fresh session with saved conversation history. Switching models uses each provider's native per-turn controls. If credentials change during a running turn, its session is not attached to the newly observed account.
- **Reset agent memory** starts fresh provider sessions on the next Ask, using the conversation's saved messages. Reset is unavailable while the conversation is running. Deleting a conversation clears its session mappings and managed workspaces; archiving preserves them. Provider-managed transcripts may remain in the provider's own profile.
- Text, exposed thinking, and supported tool activity stream into the conversation. Replies show reported model metadata, requested model choices, and available usage. Long answers/activity are bounded for storage. Encrypted reasoning is not displayed.
- The model picker offers presets, explicit provider/model choices, and thinking settings where supported. Native model catalogs are queried without submitting a generation prompt. Availability and billing depend on the connected provider account; a model's presence is not a subscription-quota guarantee.
- Provider capabilities are declared centrally and returned in state/runtime APIs. The backend checks project and web-search capabilities before executing. No native failure silently retries through a CLI, switches providers, or replays a tool-capable turn. A failed or cancelled native turn invalidates its session mapping; the next explicit request starts from saved messages.
- Conversation archive/restore, sidebar folders for organizing chats, panel layout, project selection, status, and settings remain available. Deleting a sidebar folder keeps its conversations and ungroups them. Attaching a Git repository as the project folder files the chat under a sidebar folder named after the repository (its origin remote, or the work tree's directory), unless you already placed it in a folder. The right panel can be resized by dragging its left edge (double-click resets it) and switches between **Workspace** and **Git diff**, which shows the attached project folder's uncommitted changes against `HEAD` (staged, unstaged, and untracked text files) and refreshes while agents are working. Chats have no persistent personas, autonomous task assignment, or business-management workflow.

## Desktop avatars

In the desktop app, each enabled chat agent has a small character standing on your desktop, outside the Convoke window, so you can see what your agents are doing while you work elsewhere.

| Agent | Character |
| --- | --- |
| Codex | GPT, a white dragon girl |
| Claude | Claude, with long orange hair and a sunburst flower |
| Antigravity | Gemini, a star cat girl |
| Cursor | Grok, a blonde vampire girl |

- **Moods:** an avatar works while its agent is replying, raises a hand and shows "Needs you!" when an approval request is waiting, cheers when a reply finishes, looks upset when one fails, and dozes off after five minutes without activity. A reply you stop yourself gets no reaction. Hover over an avatar for the conversation it is talking about.
- **Controls:** drag an avatar anywhere, on any display; click to pet it; double-click to open Convoke on the conversation its agent last worked in; right-click for size, **Line up avatars**, and **Hide avatars**. The space around a character does not block clicks. On Linux the whole avatar window takes clicks.
- **Interactions:** nearby free avatars encourage working agents, draw attention to approvals, celebrate completed replies, and offer comfort after failures. Drag an avatar near another to exchange greetings; pet one and a neighbor may ask for attention. Short gestures use the existing artwork without moving the windows. Only neighbors on the same display participate, with a 12-second cooldown; working, approval and result poses take priority.
- **Agent-chosen expressions:** while avatars are on, each agent may end a reply with a hidden line such as `<!--avatar look=cheer move=wiggle mark=🎉 say="Nailed it!" to=@codex-->`. Convoke removes it from the reply and the avatar shows that look (one of the eight drawn poses: calm, wave, focused, alert, cheer, upset, happy, sleepy), move (hop, nod, shake, wiggle, sway, bob, droop, squish), emoji and short bubble instead of the plain "Done!". `to` turns it toward another agent's avatar, which answers with its own pose and emoji, on any display and even while working; in Discuss, an @mention does the same. Unknown values are ignored, the bubble is capped at 24 characters, and an approval request still takes priority. A failed reply always shows the failed pose.
- **Settings:** **Settings > Desktop avatars** turns them on or off, toggles interactions and agent-chosen expressions, sets the size, and lines them up again along the bottom-right of the primary display. Interactions and agent-chosen expressions can also be toggled from an avatar's right-click menu. Avatars are on by default, follow the agents enabled in Settings, and close with the main window.

Avatars do not walk.

### Avatar artwork and licence

The avatars are fan art, not official characters, and Convoke is not affiliated with or endorsed by OpenAI, Anthropic, Google, xAI, or Cursor.

- The character designs are by **ZipZipPipe (胖次狐)**, who publishes them for non-commercial use with credit.
- The chibi style follows the turnarounds collected in [AI Moe Atlas](https://github.com/SelinLee/ai-moe-atlas), and the designs were referenced from [lmy414/ai-chan-sheets](https://github.com/lmy414/ai-chan-sheets), whose completion work is licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
- The pose sheets in `Convoke/pet-art/sheets/` were generated with image models from those references. `Convoke/pet-art/build-sprites.py` cuts them into the sprite strips in `Convoke/public/pet/`.

These images are derivatives of those designs, so they carry the same terms: **non-commercial use only**, keep the credit to ZipZipPipe and the sources above, and share adapted versions under CC BY-NC-SA 4.0. This applies to the artwork in `pet-art/` and `public/pet/`, not to Convoke's code. Do not sell Convoke, or use it commercially, with this artwork included; replace the files in `public/pet/` with your own art first.

## Native provider connections

| Provider | Default connection | Authentication | Project access |
| --- | --- | --- | --- |
| Codex | Codex app-server over stdio JSON-RPC | Separate Convoke sign-in in Settings | Ask / Auto / Approve all |
| Claude | Official Claude Agent SDK | Existing Claude Code sign-in, `CLAUDE_CONFIG_DIR`, or explicit environment credentials | Ask / Auto / Approve all |
| Cursor | Official Cursor SDK | Separate SDK sign-in in Settings, or `CURSOR_API_KEY` | Conversational only |
| Antigravity | Official Google ACP runtime | Same sign-in as the Antigravity CLI | Conversational only |

**Settings > Connection** offers **Native integration** or explicit **CLI compatibility** for Codex, Claude, and Cursor. Compatibility mode uses existing CLI authentication and fresh sessions. There is no automatic fallback. Codex still needs its executable installed; Claude and Cursor SDKs are bundled. Cursor SDK does not use the selected Agent CLI executable. Gemini CLI remains discovery-only. WSL installations are not scanned.

**OpenCode Go, OpenCode Zen, and OpenRouter** are three separate agents. All three run through the installed OpenCode 2 CLI and use its existing provider sign-ins. Enable each one you use in **Settings**. Each agent appears on its own in the Agent picker, in Compare and Discuss, and in Usage. Its model list shows only that provider’s models: 18 for OpenCode Go, 5 for OpenCode Zen, and 13 for OpenRouter. When you have not picked a model, Convoke uses Kimi K3.1 Pro for OpenCode Go, Muse Spark 1.3 for OpenCode Zen, and the free Gemma 4 31B for OpenRouter. To use a different default, set the model in that agent’s Settings card. A model ID entered without a provider prefix is sent to that agent’s provider. Use [OpenCode’s `/connect` command](https://opencode.ai/docs/cli/providers/) to connect the providers you use. Each Convoke turn runs in a fresh chat session with local tools disabled. OpenCode archives the session in its own history. Settings saved for the earlier single OpenCode agent carry over to all three agents.

**OpenCode usage** appears in **Usage → Limits** under two headings. **OpenCode Go** shows the Go 5-hour, weekly, and monthly limits. **OpenCode Zen** shows any budgets set for the active workspace in the OpenCode console. OpenCode uses its existing CLI sign-in for this check. Convoke records the tokens and cost reported for individual replies from each agent in **Usage → Tokens** and **Usage → Cost**. [OpenCode Go usage limits](https://opencode.ai/docs/console/go/#usage)

**OpenRouter usage** shows the daily free-model request allowance and any credit limits or budgets on your OpenRouter key in **Usage → Limits**. OpenRouter reports usage only for an API key. Convoke reads the key you connected in OpenCode, sends it only to OpenRouter, and does not store it. Your OpenRouter credit balance is not shown because OpenRouter requires a management key to read it. [OpenRouter limits](https://openrouter.ai/docs/api-reference/limits)

For native Codex and Cursor, open Settings and use **Sign in**; complete the displayed browser link on the computer running Convoke. Sign out removes the provider's saved login. A Cursor environment API key still overrides SDK browser sign-in. Revoke a Cursor SDK-minted key from the provider dashboard if needed; local sign-out only forgets it.

Provider data lives under `providers/` beside `state.json`, overridden by `CONVOKE_PROVIDER_HOME`. Codex uses a private `codex-home` and file-backed native authentication, without borrowing or copying an existing CLI refresh token. Its managed profile marks working directories untrusted to exclude project configuration. Cursor uses a private SDK credential file and a separate local session store per conversation. Claude sessions use the chosen Claude profile; settings, skills, plugins, and MCP servers are disabled for these SDK queries. SDKs run in child processes with their own environment and process-tree cancellation. Credentials and native session handles are not returned in conversation state.

**Project folder:** attach a local folder, or clone a Git repository into Convoke’s managed `projects` directory beside `state.json`, for Ask with Codex or Claude. Cloning needs Git on PATH and uses your existing credentials; clones are shallow and are left on disk when you detach. New projects default to **Auto**, which allows reads and ordinary file edits and asks before shell commands or file deletions. **Ask** also asks before edits. **Approve all** allows project operations without prompting. Previously read-only projects stay read-only until you select a mode. Use a native connection for Ask and Auto. Codex uses its sandbox for project operations. Claude uses restricted file tools. **Claude Bash commands are not sandboxed and can reach anything your account can.** In Compare, Synthesize, or Discuss, select **Use worktrees** with a Git repository root attached. Codex and Claude start from the same committed revision in separate local branches. Synthesize combines their diffs in another worktree. In **Git diff**, select a candidate and choose **Compare diffs** or **Merge this one**. Merging stages the candidate in a clean project at the original revision. With edit access you can stage, unstage, revert files, commit staged changes, and push a feature branch to origin and open a PR with an authenticated GitHub CLI. **Stage all** includes added, modified, and deleted files. **Commit and push** commits staged changes and pushes the selected branch to origin. Leave the message blank in either commit dialog to generate one from a preview of the staged diff using an enabled agent. If a push fails after the commit, use **Push branch** to retry. Line comments start a follow-up Ask in the selected checkout. Worktrees remain on disk for later review. Cursor SDK has an empty virtual filesystem and an empty tool allowlist for chat. Antigravity client file/terminal operations and permission requests remain unavailable.

Web search is supported for Codex, Claude, and Antigravity. Antigravity asks before each web search or page fetch: an approval card appears above the composer with the agent's offered choices (allow once, allow for this chat, deny) and Cancel. The turn deadline pauses while Convoke waits for approval. Unanswered requests expire after ten minutes or when the turn stops or ends. Other providers' approval/question callbacks are not exposed in Convoke; their unhandled requests are denied. Cursor's SDK offers no approval callback, so Cursor stays without web search. Native adapters manage their own context compaction. Chat turns have bounded output, three-minute deadlines (20 minutes for project work), and at most four concurrent runs. Cancelled turns may have partial project changes; there is no file undo.

**Plan usage:** native Codex reads the account connected to Convoke's private app-server profile. Claude uses its existing OAuth usage reader. Native Cursor reads dashboard percentages (including bonus usage) using the connected SDK key or overriding `CURSOR_API_KEY`; CLI compatibility retains its separate dashboard reader. **Antigravity CLI** reads the model-pool limits and reset times from `agy -p /usage --output-format json` on stable CLI version 1.1.11 or newer. Sign in to `agy` in a terminal or in Convoke's Antigravity settings to use this meter; both use the same CLI sign-in. Quota readings refresh every minute or through Refresh, and native account changes clear cached readings. These account endpoints may be unavailable or change; Convoke shows unavailable or marks a retained same-account reading as stale. Credentials stay on the backend, and token counts are not converted to remaining subscription allowance.

**Token usage and cost:** open **Token usage & cost** in the sidebar for rolling 24-hour, 7-, 30-, 90-, and 365-day or all-time totals. The dashboard includes provider filters, Cost/Tokens views, a daily chart with keyboard-accessible inspection, cache savings, a token-type bar, Model/Day breakdowns, and conversation totals. Chart days use UTC. Unpriced rows explain whether the model identity, token counts, model split, or applicable rate is missing. Each chat also shows its all-time summary in the right panel. Completed calls, including title generation, comparisons, synthesis and subagents, are stored locally in a usage ledger; deleting messages or chats retains overall usage, and branching does not duplicate it. Existing messages are imported when saved usage is available. Provider-reported USD costs take priority. Known models get automatic API-equivalent estimates from a bundled LiteLLM price snapshot (plus Cursor's published Composer 2.5 and Grok 4.7 rates); opening Usage refreshes the catalog at most daily, while Refresh requests an update. Failed refreshes retain saved/bundled rates. **Model pricing overrides** lets you replace defaults with exact agent/model rates in USD per million input, output, cache-read and cache-write tokens; remove the override and save to restore automatic rates. Known Cursor display names and speed variants resolve to their published rates. New Claude replies save each model separately and subtract resumed-session usage baselines to avoid counting earlier turns again. Older combined-model records cannot be split retrospectively. Antigravity context occupancy alone is not a billable token report. Unknown models, ambiguous aliases, and consumed cache classes without rates stay unpriced. The page shows catalog freshness and each row's pricing source. Long-context tiers use the recorded call input total, which may span multiple requests; estimates exclude tool and subscription fees. Changing rates recalculates historical estimates. Missing costs and token reports are labeled unavailable rather than zero; failed/cancelled calls without a completed report and unavailable historical usage cannot be reconstructed. These costs do not represent remaining subscription allowance or necessarily match a subscription bill.

**Images in chat:** Markdown images display inline, for example `![Preview](https://example.com/image.png)`. In a chat with an attached project folder, agents can also show local images with `![Preview](charts/preview.png)` or an absolute path inside that folder (use `<...>` around paths containing spaces). PNG, JPEG, GIF, WebP, AVIF, BMP and ICO files up to 20 MB are served from the attached folder; paths and symlinks outside it are blocked. Embedded raster data images also work. Images fit within the message, and missing or unsupported images show fallback text. This supports displaying images in messages; image uploads and model vision inputs are not included.

## Google Antigravity setup

Convoke runs Google's official, unmodified Antigravity CLI (`agy acp --sandbox`) and talks ACP JSON-RPC over stdio, using only documented flags, settings and environment variables. Convoke never reads or uses the runtime's OAuth tokens. The runtime shares everything with `agy` in a terminal: its settings in `~/.gemini/antigravity-cli/settings.json`, your global rules, skills, MCP servers, hooks and plugins, and its Google sign-in in the operating system's credential store. **Sign out** therefore also signs that CLI out, and hooks and MCP servers you configured for the CLI also run in Convoke's Antigravity sessions. Convoke records its own sign-ins only to tell when the account changes.

1. Open **Settings > Antigravity ACP > Install ACP runtime**. Convoke downloads the platform archive from Google using the official [ACP Registry](https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json), verifies its SHA-256, and installs only the runtime pair. A manual installation needs both matching executables beside each other; save the ACP executable's absolute path under Custom executable path.
2. Select a sign-in method. Google account is the default. Gemini Enterprise needs a GCP project and location, which Convoke saves under `gcp` in the CLI settings. Gemini API key accepts a key and sets `"modelProvider": "gemini"` in the CLI settings (choosing another method removes it). Agent Platform / Vertex AI needs a project and location and uses Application Default Credentials (`gcloud auth application-default login`). Convoke changes no other CLI settings. Save changed sign-in settings before connecting.
3. Choose **Sign in with Google** or **Connect**. Open the displayed Google link. If the Antigravity page shows an authorization code, paste the code. For a browser on another machine, paste the full loopback return URL into the return URL field. It is accepted only for the current sign-in state and exact loopback callback address.
4. Wait for account access and models to be verified, then select **Antigravity** in chat. **Refresh models** rechecks access; **Sign out** asks the native agent to clear the selected authentication method.

Convoke keeps the runtime it installs, its sign-in settings and keys in `~/.convoke/antigravity` (`CONVOKE_ANTIGRAVITY_HOME` overrides it), outside conversation storage. Keys are not returned to the renderer; inherited Google API keys do not override the selected method. Setup progress continues while Settings is closed; Cancel setup ends a pending installation or sign-in. Ask resumes an ACP session per conversation; Compare and Synthesize use fresh sessions, with client file/terminal operations unavailable, local tools disabled through session metadata, and permission requests denied. Antigravity project-folder access, multiple profiles, and explicit thinking-level controls are not yet implemented.

## Run

Requires Node.js >= 22.13. Development uses Electron; packaged apps include their own runtime.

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

Chat uses the selected CLI's own authentication. Optional server settings are listed in `Convoke/.env.example`.

Subscription usage follows the account API approach documented by [CodexBar for Claude](https://github.com/steipete/CodexBar/blob/main/docs/claude.md) and [Cursor](https://github.com/steipete/CodexBar/blob/main/docs/cursor.md). Usage readers access existing local sign-in credentials only on the backend and send them only to their provider's HTTPS endpoints, with redirects disabled. Credentials and account identifiers are not sent to the renderer or saved in conversation storage. Claude uses `CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`), or an explicit `CLAUDE_CODE_OAUTH_TOKEN` override; usage requires the `user:profile` scope. Expired Claude access tokens are renewed automatically through the provider OAuth refresh endpoint when a refresh token is present. A rejected access token gets one renewal attempt. Rotated credentials are saved atomically back to the selected Claude profile, preserving unrelated credential fields and existing permissions; concurrent Convoke renewals are combined and a newer CLI login is not overwritten when detected. Explicit environment-token overrides are never renewed. Revoked or nonrenewable sessions still require claude auth login. This file-based Claude source does not import macOS Keychain credentials.

Cursor's desktop `User/globalStorage/state.vscdb` is opened read-only under `%APPDATA%/Cursor` on Windows, `~/Library/Application Support/Cursor` on macOS, or `$XDG_CONFIG_HOME/Cursor` (default `~/.config/Cursor`) on Linux. The CLI fallback reads `%APPDATA%/cursor/auth.json` or `$XDG_CONFIG_HOME/cursor/auth.json` (default `~/.config/cursor/auth.json`). Expired JWTs are rejected locally. The Windows desktop app can decrypt Cursor safe-storage tokens through Electron; encrypted tokens unavailable to the reader require the CLI sign-in fallback. Browser cookies are not imported. These provider account endpoints may change independently of the CLI; failed reads show recovery instructions.

```bash
cd Convoke
npm start
```

Choose a local agent to answer directly with **Ask**, **Compare** for independently attributed results, **Synthesize** for a combined answer, or **Discuss** for a group chat between agents. Existing conversations retain their history and project folders. Persona settings, fixed discussion rounds, and persona task delegation have been removed; Discuss addresses agents by provider name.

Provider references: [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude CLI](https://code.claude.com/docs/en/cli-reference), [Cursor CLI parameters](https://cursor.com/docs/cli/reference/parameters), and [T3 Code's Antigravity ACP setup](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-antigravity.md).

## CI/CD

The [GitHub Actions workflow](.github/workflows/ci.yml) runs on branch pushes,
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

- Local single-user development prototype only. No auth, access-control lists, or production database. Live progress streams over Server-Sent Events (`/api/events`) with automatic fallback polling. Bind only to loopback; do not expose it publicly.

Product design and build plan: [Convoke/docs/PRODUCT.md](Convoke/docs/PRODUCT.md).

Native interface references: [Codex app-server](https://learn.chatgpt.com/docs/app-server), [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript), and [Cursor SDK](https://cursor.com/docs/sdk/typescript).

## Message tools

Long messages and code blocks have Show more / Show less controls. Select text in an agent reply to reveal a floating Quote / Copy toolbar (or right-click for Quote selection). Press `Ctrl+F` (or `⌘+F`) to find and step through matches inside the open conversation, `Alt+1–4` to switch modes, `Ctrl/⌘+Shift+M` to toggle the model picker, or `↑` in an empty composer to edit your last prompt. Star any message to list it in the right panel's Workspace tab; stars are saved on the server.

Fenced `mermaid` blocks render diagrams inline using a locally installed Mermaid library ([rendering API](https://mermaid.js.org/config/usage)). Fenced `chart` blocks accept JSON for simple bar or line charts:

```chart
{"type":"bar","title":"Requests","labels":["Mon","Tue","Wed"],"values":[12,18,9]}
```

Charts support up to 100 numeric points, including negative values. The original source remains available under View source; invalid diagrams and charts keep their source visible.
