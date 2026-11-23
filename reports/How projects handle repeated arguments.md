# How four group chats handle repetition

If one bot says the cache is stale and another replies that cached data is out of date, **both messages can appear in AgentPipe, ChatMeld, and Sugabots**. The difference is what gives the second bot a turn in the first place. Poe documents how people call another bot into the conversation. Its public material leaves the handling of repetitive drafts unspecified.

## AgentPipe gives another agent a turn

In AgentPipe v0.7.0, free-form mode lets an agent speak when someone else sent the last message. The debate preset encourages different answers by assigning an optimist, a realist, and a pessimist. If the pessimist echoes the optimist, the stock orchestrator still appends and displays the reply. [Speaker selection](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L955-L991) · [Debate preset](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/debate.yaml#L3-L30) · [Reply handling](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L845-L930)

## ChatMeld asks for a reaction

An automatic selector picks a speaker from the recent conversation, giving priority to someone addressed by name. The chosen persona gives a short reaction from its perspective. The app stores a nonempty reply after cleaning up its formatting. A paraphrase qualifies. By default, seven AI messages trigger a check-in with the user. [Prompts](https://github.com/balazspiller/ChatMeld/blob/main/src/lib/prompts.ts) · [Reply handling and check-in](https://github.com/balazspiller/ChatMeld/blob/main/src/hooks/useChatConductor.ts) · [Default settings](https://github.com/balazspiller/ChatMeld/blob/main/src/store/settingsStore.ts)

## Sugabots breaks the automatic reply chain

In a shared pod, a human can call bots by mentioning them or replying to one. An ordinary bot message gives nobody else a turn. A bot that needs a colleague can send a brief in a child thread. If a person calls two bots and both express the same idea, their answers can still stream into the chat. [Turn routing](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/floor/floor.ts#L25-L108) · [Collaboration](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/context.ts#L298-L309) · [Reply streaming](https://github.com/nitrictech/sugabots/blob/c3ff6086f1e265b84ec50a2bc655181d2a5389ae/packages/core/src/conversations/turns/turn.steps.ts#L739-L757)

## Poe puts the next bot within reach

Poe suggests bots based on the conversation, and a person can bring one in with an `@mention` to compare answers. Its separate group chats with other people default to direct mentions and offer an **Automatic Replies** setting. Neither public description establishes whether Poe detects a paraphrase once the selected bot has drafted it. [Poe’s multi-bot announcement](https://www.linkedin.com/posts/poe-platform_today-we-are-adding-an-important-new-capability-activity-7185665832264314880-zt2q) · [Poe’s group-chat FAQ](https://help.poe.com/hc/en-us/articles/19944206309524-Poe-FAQs)
