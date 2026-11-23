# Orchestration projects and repeated answers

## Does a project reject a newly submitted answer for repeating an existing answer?

### Takeaway

MassGen checks a whole proposed answer before accepting it when its optional novelty setting is enabled. Its similarity measure uses words in common. [Answer comparison](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator_collaborators/answer_text_normalizer.py#L145-L195)

### Cited findings

- In v0.1.97 the coordinator compares a proposed `new_answer` with the set of existing answers it passes to the check. On rejection it returns feedback for another attempt. The model may offer a different solution or vote for an existing answer in voting mode. In decomposition mode it can stop. [Orchestrator](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator.py#L6556-L6595) · [Feedback and comparison](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator_collaborators/answer_text_normalizer.py#L158-L195)
- Each text becomes a set of lowercase, whitespace-separated words. Rejection occurs when intersection divided by union (Jaccard similarity) is greater than 0.70 in balanced mode or 0.50 in strict mode. Lenient mode skips the check. The guide describes balanced as the default, but the inspected version of the code declares lenient and uses it as the config fallback. Describe the feature as configurable. [Comparison function](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator_collaborators/answer_text_normalizer.py#L145-L195) · [Configuration implementation](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/agent_config.py#L774-L780) · [Config parsing](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/agent_config.py#L1599-L1607) · [Diversity guide](https://docs.massgen.ai/en/latest/user_guide/advanced/diversity.html#answer-novelty-requirements)

### Inferences

- A paraphrase with sufficiently changed words can pass. A highly overlapping answer with a crucial new observation can be rejected as a whole. An example for the former is “Cached responses may be stale” and “Users could receive outdated copies.” Their sets of words do not intersect. [Basis in code](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator_collaborators/answer_text_normalizer.py#L145-L195)

### Gaps

- These sources establish rejection of a formal answer submission only. They do not establish that every emitted token in the agent's live display is hidden or filtered. [Orchestrator](https://github.com/massgen/MassGen/blob/v0.1.97/massgen/orchestrator.py#L6556-L6595)

## What happens when a team keeps making the same point?

### Takeaway

Microsoft AutoGen’s Magentic-One coordinator judges whether recent replies repeat earlier ones and whether the team is progressing. It changes the team's plan after enough stalls. [Ledger prompt](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_prompts.py#L54-L70) · [Orchestrator stall handling](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_orchestrator.py#L350-L369)

### Cited findings

- The prompt explicitly asks the model whether responses or requests recur across turns and whether recent messages add value. It also asks who should speak next and with which instruction. The code increments a stall counter for either looping or lack of forward progress, reduces it on progress, and updates the team's fact sheet and plan once the configured threshold is reached. [Prompt](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_prompts.py#L54-L70) · [Orchestrator](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_orchestrator.py#L350-L371) · [Replanning prompts](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_prompts.py#L111-L124)

### Inferences

- The ledger is a way to redirect the team once the conversation is cycling. By the time it evaluates a turn the worker's response is already in the conversation. There is no removal of repeated clauses in this path. [Orchestrator](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_orchestrator.py#L350-L371)

### Gaps

- The implementation does not document a paraphrase-detection accuracy figure or a mechanism that keeps only genuinely new evidence inside one mixed reply. [Ledger prompt](https://github.com/microsoft/autogen/blob/python-v0.7.5/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_prompts.py#L54-L70)
