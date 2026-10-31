# Teammates — Product Requirements & Implementation Plan

> Status: v0.1, October 30, 2026. This is a proposed **chat-first extension** to Paperclip, not an official Paperclip feature or a completed fork.

## Vision

A personal AI team workspace where humans collaborate with persistent AI teammates in direct and group conversations. Teammates execute work through Paperclip; the same conversation can also invoke multi-model comparisons and OpenRouter Fusion for deliberation. The interface feels like a contemporary messenger, not an org-chart administration console.

### Principles

1. **Conversation is the entry point.** Messages are easy; real work becomes an explicit task.
2. **Identity is separate from runtime.** `Builder` stays Builder whether a task uses Codex, Claude Code, Cursor, or Antigravity.
3. **Collaborate in public, execute with boundaries.** Group discussion shows who said what; tool execution has explicit permissions.
4. **Models are not teammates.** Compare/Fusion outputs are labeled as model outputs, not impersonated as agents.
5. **Bound everything.** Per-discussion turn limits, token/cost caps, timeouts, budget controls, and approval gates.
6. **Keep upstream Paperclip intact.** Use documented APIs first and maintain a narrow, replaceable interface layer.

## Personas and jobs

- Individual developer juggling projects, research, and personal work.
- Small technical team delegating implementation, QA, research, and operations to specialists.
- AI power user who uses multiple coding CLIs and LLM providers and wants one command center.

## Core entities

| Concept | Meaning | Persistence | Paperclip mapping |
|---|---|---|---|
| Teammate | Stable name, avatar, role, instructions, model/runtime policy | Durable | Agent ID / eventually identity wrapper |
| Conversation | Direct or group thread | Durable | New service for group; use Agent Chat for one-on-one when integrated |
| Member | Human or teammate in a conversation | Durable | Explicit participant ACL |
| Message | Authored turn, reply or event | Durable | Conversation store; optional issue link |
| Discussion round | Scheduled bounded set of teammates responding | Durable events | New coordinator, not fake issues |
| Model run | Independent model response or Fusion output | Durable provenance | OpenRouter/other provider, not agent |
| Work item | Delegated executable goal | Paperclip authoritative | Issue |
| Routine | Scheduled responsibility | Paperclip authoritative | Routine / heartbeat |
| Artifact | Completed output with provenance | Paperclip/linked storage | Work product or document |

## Interaction modes

### Direct Chat

Ask one persistent teammate to think, answer, or delegate work. Preserve history while refreshing provider session independently. Returning to Builder must reopen the same teammate identity.

### Group Chat

Add 2+ teammates to a shared room. `@Builder` requests Builder's input. Unmentioned messages can invoke a bounded round of all participants, preferably with a Manager closing summary in a later phase. The MVP has **at most three responding teammates per request**. Agent replies are attributable and visible; no agent can trigger another round automatically.

### Compare

Send the same prompt to independently configured models (default three); show answers separately, never represent them as teammates. Provider errors are visible per model.

### Fusion

Use OpenRouter's `openrouter/fusion` alias with `tool_choice: required` for actual multi-model deliberation, returning a synthesized response. OpenRouter internally handles the model panel/judge. **Do not claim that its panelists' raw answers are available**; deeper per-model visibility requires a separate custom workflow.

### Delegate

Create a real Paperclip issue with a selected assignee and context link. Show the resulting task ID/status; refresh status from Paperclip. Creating an issue is not the same as having executed it.

## UX information architecture

1. **Left rail:** Teammates (persistent DMs), rooms, + new room.
2. **Main:** Thread, sender attribution, mode selector, @mention, composer, tool/result cards.
3. **Optional right inspector:** Participants, linked Paperclip work, status, later artifacts and approvals.
4. **Advanced view:** Existing Paperclip dashboard for goals, org hierarchy, budgets, and adapter configuration.
5. **Global inbox (next milestone):** Attention-required, blocked, failed, done, approvals and recent outputs.

## Core MVP (P0)

- [x] Create local direct/group conversations with stable participants (starter implementation)
- [x] Persist message histories locally (starter implementation; not multi-user)
- [x] Route a bounded group round to configured OpenRouter model APIs (integration built; requires credentials)
- [x] @mention selection for agent participation (integration built)
- [x] Compare independent model answers (integration built; requires credentials)
- [x] Call OpenRouter Fusion as a real provider operation (integration built; requires credentials)
- [x] Create and refresh a Paperclip issue from the conversation (integration built; requires Paperclip instance/token)
- [ ] Integrate views and data model into actual Paperclip fork
- [ ] Authenticate users, enforce participant ACLs, and isolate tenants
- [ ] Real-time event streaming and execution notifications
- [ ] Durable retries / run cancellation / idempotent webhook processing
- [ ] Complete integration/E2E tests with live Paperclip and OpenRouter

`[x]` indicates code exists in this starter, **not** that an external provider has been successfully exercised.

## Phase plan

| Phase | Scope | Exit criteria |
|---|---|---|
| 0: Discovery | Pin Paperclip commit, inspect schema/chat code, agree upstream rebase strategy | Adapter contracts verified |
| 1: Thin vertical slice | Chat-first UI, group room, @mentions, Compare/Fusion, explicit Delegate | Local tests + provider integration tests |
| 2: Paperclip integration | Embed shell, adapt login/permissions, map agent profiles and issue links | One real task completes and reports to chat |
| 3: Coordination | Durable run queue, discussion budgets, failures, approvals, artifacts | Safe interrupted-run recovery |
| 4: Expansion | Routines, browser workers, additional CLIs, shared context | Coding and non-coding end-to-end workflows |

## Technical architecture

```
Browser (chat-first React UI in eventual fork)
   | Conversation API (new, permissioned, streaming)
   +-- Conversation database: rooms, participants, messages, runs
   +-- Coordinator: participant targeting, turn caps, audit events
   |     +-- OpenRouter chat / independent Compare / Fusion
   +-- Paperclip bridge: issue create/read/status; agent directory
         +-- Existing Paperclip task orchestration and adapters
         +-- Codex, Claude Code, Cursor, general-purpose workers
```

**Boundary:** Paperclip remains authoritative for execution objects, permissions, approvals, budgets, and work products. The conversation layer is authoritative for group messages and model-run attribution. Do not bypass Paperclip approval or auth checks.

## Functional acceptance tests

1. Create a room with Manager, Builder, and Researcher; persist after browser reload.
2. `@Researcher` only targets Researcher; no unbounded agent-to-agent loop.
3. Compare returns separately attributed model responses.
4. Fusion invokes the actual Fusion model alias (rather than an ad-hoc fake synthesis).
5. Delegate returns a Paperclip issue identifier and preserves a link to the originating thread.
6. When a provider is not configured, the UI says so clearly instead of faking agent replies.
7. Display blocked/failed execution status, not just done status.
8. No credential is stored in browser state or exposed through a client endpoint.

## Risks and mitigations

- **Paperclip drift:** Pin upstream and avoid undocumented internal API changes; prefer an independently versioned conversation service.
- **Cost explosions:** Bound responses; explicit Fusion and Compare; enforce spend limits at provider and app levels.
- **Prompt injection / cross-agent leakage:** Treat discussion content as untrusted; enforce access checks for each tool and issue; redact secrets.
- **Session loss:** Persist role prompts, decisions, task links and compact summaries separately from provider history.
- **Execution safety:** Approval for destructive commands, external sends and deployment; sandbox agents where possible.
- **Privacy:** This starter binds to localhost and uses single-user JSON data. Not suitable for public internet or multi-tenant deployment.

## Stack decision

For the **production fork**, use the upstream React/TypeScript stack, Node/Express API, Drizzle/PostgreSQL, and existing authentication. For this initial spike, a dependency-free Node + browser proof of concept validates the interactions independently; it is **not** an upstream fork checkout.

## References

- Paperclip: https://github.com/paperclipai/paperclip
- Paperclip architecture: https://github.com/paperclipai/paperclip/blob/master/docs/start/architecture.md
- Experimental Agent Chat: https://docs.paperclip.ing/experimental/agent-chat/
- Paperclip Issues API: https://docs.paperclip.ing/reference/api/issues/
- OpenRouter Fusion: https://openrouter.ai/docs/guides/routing/routers/fusion-router

## Open decisions

- Whether one teammate can dynamically select multiple runtimes, or Manager must delegate to dedicated runtime agents.
- Whether Group Chat can be used without automatic agent responses by default (recommended for cost control).
- Whether to expose raw panelists in a custom Fusion mode (requires implementing our own comparison/judge pipeline).
- Which tenant/auth boundaries and storage model best align with the pinned Paperclip version.
