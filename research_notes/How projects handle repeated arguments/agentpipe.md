# AgentPipe group conversations

## What happens if the next agent restates a point it has already read?

### Takeaway

In the stock v0.7.0 orchestrator, the reply goes into the room. AgentPipe's free-form `shouldRespond` checks the last sender's identity before generating a response. After the agent produces a reply, AgentPipe appends its content and displays it. [Source for speaker eligibility](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L955-L991) · [Reply handling](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L845-L930)

### Cited findings

- Round-robin cycles through agents. Reactive picks a random agent from everyone other than the last speaker. Free-form iterates over agents and permits a response if another agent or the user sent the latest message. The selection logic contains no mention or content test. [Round-robin and reactive loops](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L576-L659) · [Free-form loop](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L661-L694) · [Conditions](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L955-L991)
- On a successful return, the orchestrator makes the model's response the message content, runs any configured middleware, appends the message, and logs and displays it. Its default middleware helper lists logging, metrics, recovery, empty-content validation and sanitization. The available content filter checks length, blocked words and required words. [Reply handling](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L845-L930) · [Default middleware helper](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L397-L415) · [Built-in content filter](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/middleware/builtin.go#L73-L131)
- The project's stated message-filtering behavior is to exclude the recipient agent's own earlier messages from the input carried to its adapter. It still receives peer contributions. [Adapter interaction design](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/README.md#L1312-L1334)

### Inferences

- An ordinary paraphrase from a new speaker clears both the identity check and default middleware. No stripping of repeated clauses or credit assignment for new evidence appears on the stock publication path. [Reply pipeline](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L845-L930)

### Gaps

- This conclusion applies to the inspected open-source release. The orchestrator exposes `AddMiddleware`, so third-party customizations may differ. [Extension point](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L397-L415)

## How does AgentPipe encourage contributions with different substance?

### Takeaway

AgentPipe ships examples where the developer assigns participants different perspectives or jobs. [Debate example](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/debate.yaml#L3-L30) · [Brainstorming example](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/brainstorm.yaml#L3-L38)

### Cited findings

- The reactive debate example uses an optimist, a realist and a pessimist with a nine-turn limit. The free-form brainstorming example assigns creative direction, feasibility, business and user advocacy to four agents with a twelve-turn limit. [Debate config](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/debate.yaml#L3-L30) · [Brainstorm config](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/brainstorm.yaml#L3-L38)

### Inferences

- Roles encourage a different contribution from each speaker. Each can still phrase a predecessor's idea differently and have it posted. [Example role config](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/debate.yaml#L3-L30) · [Reply handling](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/pkg/orchestrator/orchestrator.go#L845-L930)

### Gaps

- The cited examples establish the prompts and turn caps. They supply no estimate of their impact on semantic repetition. [Example config](https://github.com/kevinelliott/agentpipe/blob/v0.7.0/examples/brainstorm.yaml#L3-L38)
