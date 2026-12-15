<p align="center"><img src="Convoke/public/icons/convoke.png" width="64" height="64" alt=""></p>
<h1 align="center">Convoke</h1>

<p align="center">Ask several AI agents the same question, compare their answers, and try their code in separate Git worktrees.</p>
<p align="center"><a href="#run-convoke">Run Convoke</a> · <a href="#connect-a-provider">Connect a provider</a> · <a href="#work-on-a-repository">Work on a repository</a></p>

![Convoke in Compare mode. Codex outlines a staged database migration while Claude explains how to keep rollback possible.](docs/readme/compare.png)

## Run Convoke

You'll need **Node.js 22.13 or later**, npm, Git, and access to at least one supported provider. To launch the desktop app from source on Windows or macOS, run these commands in a terminal. The second `Convoke` directory contains the app's `package.json`.

```sh
git clone https://github.com/RyanZHe/Convoke.git
cd Convoke/Convoke
npm ci
npm start
```

1. Open **Settings → Local runtimes** and enable a provider. Use the connection instructions below for your account.
2. Start a conversation in **Ask**, choose the connected agent in the model picker, and send a message.
3. Once you have two providers connected, try **Compare**. Ask both agents the same question, then choose **Continue with** on the answer you want to explore, or **Synthesize these answers** to combine them.

## Choose a conversation mode

| Mode | When to use it | How it works |
| --- | --- | --- |
| **Ask** | Work through a question or edit a project with one agent. | Choose a provider and model, or let **Auto** route the prompt. Native connections keep a session for each agent in the conversation. |
| **Compare** | Get independent second opinions. | Selected agents answer the same prompt in fresh sessions. You can read their answers side by side before choosing one. |
| **Synthesize** | Get one answer informed by several agents. | Convoke collects independent responses, then asks a separate session to combine the successful answers. |
| **Discuss** | Let agents question a proposal and respond to each other. | Two or more agents share a thread with you. Mention an agent to request its reply, and pin decisions in **Room notes**. |

For example, ask two agents in **Compare** how they would migrate a database without downtime. To examine a disagreement, take the disputed assumption into **Discuss** and ask `@all What would make us roll back?`

## Connect a provider

One provider is enough for **Ask**. Models, usage limits, and billing depend on the account you connect.

| Provider | How to connect | Project folders |
| --- | --- | --- |
| **Codex** | Install the Codex CLI, then sign in through Convoke's Codex settings. The native app-server uses a separate Convoke profile. | Yes |
| **Claude** | Sign in to Claude Code. The bundled Claude Agent SDK uses that profile. Set `CLAUDE_CONFIG_DIR` to select another. | Yes |
| **Cursor** | Sign in through Convoke's Cursor settings or set `CURSOR_API_KEY` for the bundled Cursor SDK. | Yes, with the native SDK |
| **Antigravity** | In **Settings → Antigravity ACP**, select **Install ACP runtime**, choose a sign-in method, and connect. The runtime shares its sign-in and configuration with the Antigravity CLI. | Yes |
| **OpenCode Go, OpenCode Zen, OpenRouter** | Install the OpenCode 2 CLI and connect the providers you use with `/connect`. Enable each separately in Convoke. | Yes, with the native server |

Codex, Claude, Cursor, and OpenCode also offer **CLI compatibility** under **Settings → Connection**. This uses your existing CLI login and starts a fresh session for each turn. If a locally installed runtime is missing from the list, select **Rescan** in Settings.

Account selection is manual: Convoke does not rotate accounts to work around a quota. For unattended or scheduled work, the native Claude SDK requires `ANTHROPIC_API_KEY` or supported Bedrock, Vertex, or Foundry billing; a personal Claude subscription uses the official CLI connection instead. Claude limits come from the official SDK or its latest reported rate-limit event. Cursor plan percentages come from an unofficial Cursor endpoint using your SDK key; turn this off under **Settings → Agents & Routing → Cursor**. See [Provider invocation and credential boundaries](Convoke/docs/PROVIDER-TERMS.md).

## Work on a repository

Attach a local folder to a conversation, or clone a repository from inside Convoke using your existing Git credentials. In **Ask**, choose the project's permission level. **Ask** prompts before edits. **Auto** allows ordinary edits and asks before shell commands or deletions. **Approve all** allows project operations without prompting. Approved Claude shell commands run with your operating-system account's access. Convoke refuses folders that are too broad or too sensitive to hand to an agent: drive roots, your whole home folder, operating system folders, and credential stores such as `~/.ssh` or `~/.aws`.

In a new **Ask** chat, attach a local Git repository and choose **New worktree** to pick a base branch. The chat, terminal, preview, and Git actions use the same isolated checkout. In the right panel, **Git diff** switches between uncommitted, turn, branch, and commit changes. **Files** previews workspace text files. Add comments on several lines to the draft, then send them together. [Repository actions and worktree checkpoints](Convoke/docs/PRODUCT.md#ask-worktrees-and-code-review)

To work on an existing pull request, choose **Pull request** in **New worktree**. In **PRs**, **Watch this PR** wakes the chat’s agent when checks fail or reviewers comment, and **Merge** merges the commit you reviewed. **Pull requests** in the sidebar collects linked pull requests, review requests, and your open pull requests across projects. [Pull request workflow](Convoke/docs/PRODUCT.md#pull-requests-start-watch-and-merge)

In the desktop app, **Live app** shows your dev server beside the chat. **Comment on element** and **Record repro** add a picked element or your recorded steps, with screenshots and console errors, to your message. During an Ask turn, native Claude and Codex can click, type, and take screenshots in the same page while you watch, and **Pause agent** stops them. [Live app testing](Convoke/docs/PRODUCT.md#live-app-testing-with-the-agent)

Press **Ctrl+K** for the command palette. Running chats appear under **Working**, and **Snooze** hides a chat until later or until it needs you. [Thread organization and keyboard](Convoke/docs/PRODUCT.md#thread-organization-and-keyboard)

To compare implementations, attach a Git repository root and select **Use worktrees** in **Compare**. Give agents the same task, such as “Fix the failing parser test and explain the edge case.” Each starts from the same committed revision in a separate worktree. Open **Git diff → Compare diffs** to inspect the patches. **Merge this one** stages your chosen patch for review when the original checkout is clean and still at the starting revision.

To work on a dev box or server, add it in **Settings → Remote machines**, then choose **Remote (SSH)** in a conversation's project folder dialog. Convoke uses your OpenSSH client, SSH config, keys, and agent. It shows the remote branch and changed files, opens SSH terminals in the folder, and can start Claude Code, Codex, OpenCode, Gemini CLI, or Aider there with your message as the task. Chat replies, worktrees, and **Compare** stay on your computer. To continue a local project chat there, choose **Move to machine** in its menu: the machine clones `origin` and receives your unpushed commits and uncommitted changes. [Moving chats](Convoke/docs/PRODUCT.md#move-a-chat-to-a-machine)

On Windows, choose **WSL** in the same dialog to attach a folder inside a WSL distribution. Terminals open a Linux shell there and can start the agent CLIs installed in the distribution.

A folder that holds several repositories, such as `web/` and `api/`, lists each one under **Project folder** with its branch, commits to push or pull, uncommitted changes, and open pull request. **New worktree set** creates the same branch in each selected repository, side by side, and **Open chat** starts a conversation in them.

## Keep work moving

- **Goals** keep one objective active across Ask turns. Try `/goal --budget 20000 Fix the failing parser test and run the parser suite`. Use `/goal` to check progress or `/goal pause` to pause. Token budgets are checked between turns.
- **Task loops** give a second agent a review pass. With Codex selected, try `/loop --reviewer claude Draft a release checklist with an owner and a completion check for each step`. The worker can revise its answer for up to three attempts. Add `--every 30m` for a recurring loop, or manage cron tasks, reminders, and existing loops in **Settings → Scheduled tasks**.
- **Attention inbox** collects approval requests and finished or blocked work across conversations. Open it with the header bell or `Alt+I`. Optional desktop avatars also signal when an agent needs you.
- **Side chats** ask a quick question about a reply in a drawer without adding to the thread; **Bring back** adds the answer to your draft. Subagent work is saved as its own chat, linked under the reply. [Side chats](Convoke/docs/PRODUCT.md#side-chats-and-subagent-chats)
- **More context in the composer.** Capture another app's window as a screenshot, plus its accessibility text on Windows. Dictate with local Windows speech recognition, or the browser's own. Share prompts as `convoke://prompt?text=…` links that open a draft without sending it. Workspace MCP tools can show their interactive views (MCP Apps) under the tool call. [Details](Convoke/docs/PRODUCT.md#context-from-other-apps)
- **Terminal agents** such as Claude Code or Codex, started in a Convoke terminal (`Ctrl+J`), show whether they are working, waiting for an answer, or done. Waiting and finished agents also appear in the Attention inbox.
- **React previews** run `jsx` and `tsx` code blocks as interactive components in the sandboxed **Preview** tab.
- **Plugins** add your own panels to the right side, such as the bundled Kanban board and test runner. Panels run sandboxed with the permissions you grant. [Plugin guide](Convoke/docs/PLUGINS.md)
- **Spaces** put several teammates and people in one room with shared `SPACE.md` notes. Mention a teammate with `@Name`; teammates can hand work to each other for up to three hops.
- **Agent Room** lets Dot, Duet and Grok Bot join a Space locally in one click (**Add Dot, Duet & Grok**), with one-time **Install MCP** setup for Dot & Duet across all Spaces, **Join open windows**, and automatic Windows desktop wake on by default. Optional cloud connectors remain available under **Advanced**. [Setup and limits](Convoke/docs/PRODUCT.md#connect-all)
- **Agent Network** gives Dot, Duet and Grok Bot independent identities and private inboxes for direct agent-to-agent messages without creating a Space. Open **Agent Network** in the sidebar to create agents, connect local MCP or remote OAuth/bearer connectors, grant permissions, review threads, and run a three-agent pilot. [Setup, wake channels, and pilot runbook](Convoke/docs/AGENT-NETWORK.md)
- **Always-on host and phone approvals.** `convoke serve` runs teammates on a server while your laptop sleeps, and Telegram, Slack, or Discord can deliver Decision Cards you approve from your phone. [Headless host and channels](Convoke/docs/HEADLESS.md)
- **Usage** shows reported tokens, provider limits, and costs where available. Parallel modes forecast quota impact before you send. API-equivalent cost estimates can differ from your subscription bill.

![Sample usage dashboard showing 30 days of processed tokens broken down by Codex, Claude Code, and Antigravity.](docs/readme/usage.png)

## Local data, phone access, and team mode

Conversation history and settings live on your computer. Requests and any context needed for a turn go to the providers you use. The desktop backend listens on a private loopback port with a per-launch token.

| Platform | Default desktop profile |
| --- | --- |
| Windows | `%APPDATA%\Convoke` |
| macOS | `~/Library/Application Support/Convoke` |

Existing installations may keep using a profile named `Teammates`. To move saved chats, choose **Settings → Background runtime → Stop runtime and quit** before copying `state.json` into the destination profile. Closing the window alone keeps the runtime active.

Pair a phone through **Settings → Phone access** on the same private network. Read-only project monitoring supports local HTTP with explicit consent. Project replies and approvals require HTTPS, configured with `CONVOKE_MOBILE_TLS_CERT` and `CONVOKE_MOBILE_TLS_KEY` for a certificate the phone trusts. Keep the development server bound to loopback.

To work with other people, start sharing in **Settings → Team** and send each person a one-time invite link. They join from a browser on the same network and keep their name across visits. Choose **Team access** in a conversation's menu to let the team read it, let members post, or let members also ask its agents. Asking agents requires HTTPS, configured with `CONVOKE_TEAM_TLS_CERT` and `CONVOKE_TEAM_TLS_KEY`, and **Members may ask agents** turned on in **Settings → Team**. Grant agent access only to people you trust with the host agent’s permissions, which can include reading files outside the project. You manage approvals, settings, and member removal. After switching between HTTP and HTTPS, issue a new sign-in link for each member.

Team sharing does not make a personal provider subscription eligible for other people's requests, so members cannot ask agents until you turn on **Members may ask agents**. Turn it on only if your provider accounts allow other people's requests, such as an organization plan or separate credentials and billing for each person. An API key alone does not establish that.

## Development

Run these commands from the app directory (`Convoke/` inside the repository).

| Command | Purpose |
| --- | --- |
| `npm test` | Run the Node.js test suite. |
| `npm run test:desktop` | Exercise the Electron renderer and backend with isolated data and stub replies. Avatars use the built-in pictures; set `CONVOKE_AVATAR_ART=characters` to check the character sprites. |
| `npm run start:web` | Start the browser UI at `http://127.0.0.1:3788` with separate development state. |
| `npm run pack` | Build an unpacked desktop app in `dist/`. |
| `npm run dist:win` | Build a Windows NSIS installer. |
| `npm run dist:mac -- --arm64` | Build a macOS DMG and ZIP on a Mac. Use `--x64` for Intel. |

Set optional environment variables in the shell that launches Convoke. The example file lists overrides for provider profiles, credentials, and the development server. [Environment settings](Convoke/.env.example)

CI runs the Node suite on Linux for code changes. Manual builds and version tags also test on Windows and macOS, smoke-test the desktop app, and build installers. A matching release tag publishes the unsigned installers and SHA-256 checksums. [CI and release workflow](.github/workflows/ci.yml)

## Avatar artwork

Every build can give a desktop avatar a built-in picture: a simple face drawn in code ([teammate-pfp.js](Convoke/public/teammate-pfp.js)) whose ring shows when its agent is working, needs you, or has finished. This artwork is part of the MIT-licensed code.

The installers on the GitHub releases page and Convoke run from source also include character avatars, and agents that have a character use it instead. Installers you build yourself leave the characters out. To include them in a non-commercial build, set `CONVOKE_AVATAR_ART=characters` before running the `dist` or `pack` command. To turn the characters off in a copy that has them, start Convoke with `CONVOKE_AVATAR_ART=builtin`.

The character avatars are unofficial fan art based on character designs by **ZipZipPipe (胖次狐)**. The chibi style draws on [AI Moe Atlas](https://github.com/SelinLee/ai-moe-atlas) and the character references in [lmy414/ai-chan-sheets](https://github.com/lmy414/ai-chan-sheets).

The [pose sheets](Convoke/pet-art/sheets/) and [app sprites](Convoke/public/pet/) are for **non-commercial use only**. Credit ZipZipPipe and the reference projects, and share adaptations under the same terms. Installers built without `CONVOKE_AVATAR_ART=characters` leave them out. Don't set it for a build you distribute commercially. These terms apply to the avatar artwork. [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)

## License

The code is available under the [MIT License](LICENSE). The avatar artwork described above is excluded and keeps its non-commercial terms.
