# Convoke

A local conversation workspace for Codex, Claude, Cursor, and Antigravity ACP.

- Ask: one response from the selected local runtime, with its model and thinking settings.
- Compare: independent answers from at least two selected local runtimes.
- Synthesize: automatically choose the strongest catalog model per enabled provider (Cursor uses its best Grok), then combine their answers with Claude Fable, independently of chat picker settings. Requires enabled Claude with Fable available, plus an available Grok model when Cursor is enabled.
- Attach a project folder for read-only or editing work in Ask with Codex or Claude.
- Keep conversation history, archive and restore chats, or delete local conversations.

Chats have no persistent personas, participant roster, mention routing, discussion rounds, or persona task delegation. All chats offer the same modes. Runtime settings and provider sign-in remain local.

User-created conversations, project folders, comparison preferences, and runtime settings are preserved. New workspaces start empty; legacy Product Lab, Manager, and Builder starter conversations and their local history are removed once. Loading stored state removes obsolete persona configuration and participant metadata.

Google support uses the official Antigravity ACP runtime, separate provider sign-in in Settings, and models supplied by the account. Gemini CLI is discovery-only.

Native provider adapters share a capability and session contract. Ask retains separate provider memory across restarts; Compare and Synthesize remain independent. CLI compatibility is explicit and stateless. Failed native turns are not retried automatically. Task queues, autonomous delegation, schedules, and budget orchestration remain outside the current product.
