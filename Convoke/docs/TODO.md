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

- [x] **Detached background daemon**
  - A separate local runtime owns runs, terminals, schedules, and phone sharing. Closing the desktop UI detaches it. The desktop, authenticated local web UI, and paired phones can reconnect to the same running workspace. A copied Windows runtime and terminal stayed active while the original UI archive was moved aside in a temporary build.

- [x] **Mobile project monitoring & IM approval relays**
  - Pair a phone for read-only project monitoring or enable HTTPS control for replies and approvals. Optional Telegram, Discord, and Slack relays report approval waits and completed runs for a selected project conversation.

- [x] **Cross-conversation memory**
  - **Saved memory** supports workspace-wide and project-specific entries, with keyword recall by default and semantic recall through an optional local embeddings endpoint.

- [x] **Prompt Apps & saved prompt templates**
  - Save templates with required typed fields, an Ask, Compare, or Synthesize mode, a model preset, and skills. Open **Templates** in chat to fill the fields, preview the prompt, and run it.

- [x] **Richer scheduled tasks & management UI**
  - **Scheduled tasks** in Settings manages cron tasks, one-shot reminders, and existing interval loops. View, pause, resume, run, or remove the schedule for a conversation.

- [x] **JSON CLI & local socket API for agent orchestration**
  - The authenticated Unix socket or Windows named pipe supports the JSON CLI for launching runs, starting isolated worktree agents in child conversations, inspecting state, and waiting by turn ID.

## Lower Priority — Remote, Terminal & Platform Expansion

- [x] **SSH-backed remote projects & unified multi-machine sidebar**
  - Add dev boxes in **Settings → Remote machines**. Convoke uses the computer's OpenSSH client, SSH config, keys, and agent. Attach a folder on a machine to a conversation to see its Git status and diff and open SSH terminals there, optionally starting Claude Code, Codex, OpenCode, Gemini CLI, or Aider with the message box text as its task. Remote conversations carry a machine badge, the sidebar filters by machine, and remote terminal agents appear in the Attention Inbox. Chat replies and worktrees stay local.

- [x] **Terminal-pane agent state detection**
  - Convoke follows CLI agents started in its terminals (Claude Code, Codex, OpenCode, Gemini CLI, Cursor Agent, Aider, Amp, Qwen Code, Goose, and Crush), whether typed or launched over SSH. It marks each terminal tab as working, waiting for an answer, or done. Waiting and finished agents appear in the Attention Inbox and desktop notifications, with a link to the terminal.

- [x] **React / JSX interactive artifact preview**
  - `jsx` and `tsx` code blocks, and JavaScript that uses React, open in **Preview** as live components. Convoke compiles them locally and runs them with a bundled React 18 in the sandboxed frame. Unknown imports render as labeled placeholders, and an optional Tailwind toggle loads the Tailwind CDN.

- [x] **Plugin hooks for custom right-side panels**
  - Folder plugins with a `convoke-plugin.json` manifest add right-side panels that run in sandboxed frames. The `window.convoke` bridge offers conversation context, messages, Attention Inbox items, composer insertion, toasts, storage, and confirmed project commands, each behind a permission granted when the plugin is turned on. Kanban and Test runner examples install from Settings. See [PLUGINS.md](PLUGINS.md).

- [x] **Shared multi-user + multi-agent channels (team mode)**
  - **Settings → Team** shares chosen conversations with people on the local network. Each person joins from a one-time invite and keeps a named identity in their browser. Per conversation, the team can read, members can post, or members can also ask the conversation's agents (HTTPS only). Agents see who wrote each message. The host sees teammate posts under their names and in the Attention Inbox, can revoke access, and keeps approvals and settings.
