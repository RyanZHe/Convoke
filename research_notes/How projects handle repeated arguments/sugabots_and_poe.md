# Sugabots and Poe

## What does Sugabots do when a bot has spoken?

### Takeaway

Sugabots avoids the automatic chain in a shared pod. A human can call multiple bots, but an ordinary bot message gives nobody else a turn. When a bot needs help, a separate collaboration tool opens a child thread with a specific brief. [Turn routing](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/floor/floor.ts#L25-L48) · [Collaboration instructions](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/context.ts#L298-L309)

### Cited Findings

- In shared pod chats, a person's `@mentions` give those bots a turn. Replying directly to a bot can also trigger it. In a bot's own chat, the host normally answers, even if another agent is named. A message addressed only to people can leave the floor empty. [Routing implementation](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/floor/floor.ts#L78-L108)
- The host can request a colleague's input using `collaborate`. Its prompt says to use a standalone brief containing any context the other bot needs and to delegate work it needs another agent's help to answer. The host gets the answer back. Users can expand the nested exchange. [Runtime prompt](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/context.ts#L298-L309) · [What the exchange looks like](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/docs/content/conversations.mdx#L25-L38)
- Sugabots refuses self-calls, calling an agent already waiting higher up the chain, and asking the same recipient twice in one turn. Nesting is capped at two. [Runtime checks](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/tools/collaborate/collaborations.ts#L104-L132) · [Depth constant](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/tools/collaborate/collaborations.ts#L184-L187)
- Generated text accumulates in the reply while batches of text are published to live subscribers. This path compares timestamps and draft length to control publishing and persistence. It contains no comparison with earlier claims. [Text publication code](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/turn.steps.ts#L721-L765)

### Inferences

- This prevents a bot's ordinary comment from automatically soliciting additional replies. If a person names two bots and they give equivalent answers, neither turn routing nor the collaboration depth cap detects that equivalence. [Turn routing](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/floor/floor.ts#L78-L98) · [Reply handling](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/turn.steps.ts#L739-L757)

### Gaps

- Documentation says one other bot per turn, but code checks the pair `(turn, collaborator)` and explicitly says multiple distinct collaborators are allowed. The defensible statement is that the same bot cannot be asked twice in one turn. [Documentation](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/docs/content/conversations.mdx#L39-L46) · [Runtime rule](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/tools/collaborate/collaborations.ts#L235-L253)

## What does Poe expose to people using several bots?

### Takeaway

Poe's standard multi-bot comparison is user-directed. Its group-chat setting also lets a person control automatic replies. Its published documentation covers invoking models and sharing conversation context. [Poe's own multi-bot launch announcement](https://www.linkedin.com/posts/poe-platform_today-we-are-adding-an-important-new-capability-activity-7185665832264314880-zt2q) · [Poe Help Center](https://help.poe.com/hc/en-us/articles/19944206309524-Poe-FAQs)

### Cited Findings

- Poe describes suggesting bots based on the current query, letting the user compare their answers, and letting the user call any bot into the same conversation with `@`. Its example chains different assignments by having the user choose the bot for the next task. [Poe product announcement](https://www.linkedin.com/posts/poe-platform_today-we-are-adding-an-important-new-capability-activity-7185665832264314880-zt2q)
- In group chats with people, bots respond to direct mentions by default. The chat's Automatic Replies setting changes that. The help article identifies the member triggering a response as the one spending points. [Poe Help Center, “How does bot messaging work in group chat?”](https://help.poe.com/hc/en-us/articles/19944206309524-Poe-FAQs)
- Poe's server-bot guide says its multi-entity prompting option is enabled by default. Poe can pass additional prompting so the selected bot understands the prior multi-bot conversation. Custom developer bots can also call other bots through their own implementation. [Poe Creator Platform](https://creator.poe.com/docs/server-bots/server-bots-functional-guides)

### Inferences

- Bot recommendations and user-directed handoffs reduce unsolicited turns. They do not establish that Poe suppresses one bot's requested answer because another already made the same point. [Poe product announcement](https://www.linkedin.com/posts/poe-platform_today-we-are-adding-an-important-new-capability-activity-7185665832264314880-zt2q) · [Poe Help Center](https://help.poe.com/hc/en-us/articles/19944206309524-Poe-FAQs)

### Gaps

- I did not find a public, first-party description of a semantic filter for a selected bot's finished reply. The standard multi-bot feature and the separate configurable, multi-person group-chat Automatic Replies feature should not be conflated. [Poe multi-bot feature](https://www.linkedin.com/posts/poe-platform_today-we-are-adding-an-important-new-capability-activity-7185665832264314880-zt2q) · [Poe group-chat controls](https://help.poe.com/hc/en-us/articles/19944206309524-Poe-FAQs)
