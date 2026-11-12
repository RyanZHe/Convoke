# Convoke

A local conversation workspace for Codex, Claude, Cursor, and Antigravity ACP.

- Ask: one response from the selected local runtime, with its model and thinking settings.
- Compare: independent answers from at least two selected local runtimes.
- Synthesize: automatically choose the strongest catalog model per enabled provider (Cursor uses its best Grok), then combine their answers with Claude Fable, independently of chat picker settings. Requires enabled Claude with Fable available, plus an available Grok model when Cursor is enabled.
- Discuss: a group chat between you and at least two selected runtimes. Agents take the floor one at a time and reply only when they have something to add; `@alias` or `@all` requires a reply, from you or from another agent. You can send messages while agents are replying. Agents pause after eight consecutive messages.
- Subagents: in Ask, Claude Opus or Fable and Codex Sol or Astra can hand self-contained tasks to independent subagents on Gemini (through Antigravity ACP) or Grok (through Cursor), when those providers are enabled. The lead calls a `spawn_subagent` tool that Convoke serves for that turn only, on a private loopback URL; each subagent gets only the task text, runs in a fresh session with no files, commands, or conversation, may search the web when Web search is on, and uses its provider's strongest model unless the lead names one. Running subagents appear beside the lead, and each delegation is recorded in the lead's activity. A turn can start at most six subagents. Because subagents cannot change files or run commands, Convoke retries them, unlike lead turns: a rate limit, overload, or busy provider is retried twice (after 5 and 20 seconds); a model out of quota gives way to the next model of its family (unless the lead named the model), and a provider whose models are all out of quota is skipped for the rest of the turn; token-limit and timeout failures are not retried. The lead is told what happened and what to do next, such as using the other provider or splitting the task. CLI compatibility connections do not offer subagents.
- Attach a project folder for read-only or editing work in Ask with Codex or Claude, either from a local path or by cloning a Git repository into Convoke’s managed projects directory.
- See which agents answered a conversation, in order: a strip above the thread and an Agent switches timeline in the right panel collapse runs of prompts answered by the same agent, and a divider marks each switch, including into Compare, Synthesize, or Discuss.
- Organize conversations into sidebar folders. Deleting a folder keeps its conversations and returns them to the ungrouped list. A conversation that works in a Git repository is filed under a folder named after that repository (created if needed) unless you have already put it in a folder; moving it by hand keeps your choice.
- Keep conversation history, archive and restore chats, or delete local conversations.

Chats have no persistent personas, fixed discussion rounds, or persona task delegation. Discuss participants are provider runtimes chosen per conversation, and mentions use provider names. All chats offer the same modes. Reactions and threaded replies in Discuss are planned, not built. Runtime settings and provider sign-in remain local.

User-created conversations, sidebar folders, project folders, comparison preferences, and runtime settings are preserved. New workspaces start empty; legacy Product Lab, Manager, and Builder starter conversations and their local history are removed once. Loading stored state removes obsolete persona configuration and participant metadata.

Google support uses the official Antigravity ACP runtime, separate provider sign-in in Settings, and models supplied by the account. Gemini CLI is discovery-only.

Native provider adapters share a capability and session contract. Ask retains separate provider memory across restarts; Compare, Synthesize, and Discuss use fresh sessions. CLI compatibility is explicit and stateless. Failed native turns are not retried automatically. Task queues, schedules, and budget orchestration remain outside the current product.
