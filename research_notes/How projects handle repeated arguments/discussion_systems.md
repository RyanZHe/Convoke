# Paraphrases in brainstorming and knowledge curation

## What happens when an agent proposes an idea that appeared earlier?

### Takeaway

A Meta Reality Labs research prototype converts a repeated formal proposal into a vote on the original. An open-source research idea system, IDEAgent, can keep a higher-quality revision under the original idea's identity. These checks apply to formal ideas produced by agents. Ordinary chat is a broader problem. [Virtual Roundtable, section III-D2](https://arxiv.org/html/2606.05178v1#S3.SS4.SSS2) · [IDEAgent archive implementation](https://github.com/declare-lab/IDEAgent/blob/main/ideagent/archive.py)

### Cited findings

- **The Virtual Roundtable (Meta Reality Labs researchers).** In this product-brainstorming prototype, personas make public comments and can separately submit ideas to a shared whiteboard. Before publication, the system checks the cosine similarity between a proposed idea's embedding and existing ideas. Above a threshold it records a vote on the existing idea and leaves the new item off the board. This can occur during ideation, before normal voting opens. The researchers tested the prototype on a smart-glasses brainstorming task. [Authors' paper, idea publication](https://arxiv.org/html/2606.05178v1#S3.SS4.SSS2)
- **DeCLaRe Lab's IDEAgent.** A model summarizes proposals into fields including problem, mechanism, contribution, assumptions and expected effect. A diversity judge compares a new proposal with accepted, superseded and rejected proposals. In the archive's decision code, a qualifying proposal that matches exactly one active idea can replace the incumbent if it outranks it. The replacement inherits the incumbent's lineage ID. An ordinary duplicate that fails that comparison is rejected. This handles a meaningful revision of a proposal differently from mere restatement. [Lab's methods](https://declare-lab.github.io/lab-notes/ideagent/) · [Archive decision code](https://github.com/declare-lab/IDEAgent/blob/main/ideagent/archive.py)
- **Google Co-Scientist.** The Nature paper describes an asynchronous proximity graph over generated research hypotheses that supports clustering and deduplication. Its documented operational use is to make related hypotheses more likely to compete in the ranking tournament and to help users explore related ideas. The supplementary pseudocode scores hypothesis pairs and updates their graph connections. It does not specify a deletion step in this function. [Methods under Ranking agent and Proximity agent](https://pmc.ncbi.nlm.nih.gov/articles/PMC13345588/) · [Supplementary pseudocode, PDF page 60](https://static-content.springer.com/esm/art%3A10.1038%2Fs41586-026-10644-y/MediaObjects/41586_2026_10644_MOESM1_ESM.pdf#page=60)

### Inferences

- Virtual Roundtable provides a concrete interaction pattern for Convoke. A later agent's support can attach to the original contribution, which saves space and makes clear which idea it supports. Such a vote records support rather than supplying independent evidence.
- IDEAgent illustrates a second outcome beyond rejecting a duplicate. A better proposal can be treated as an update to an existing idea. For chat, a correction or new measurement can remain visible alongside its source argument.

### Gaps

- Virtual Roundtable's paper describes the similarity check for whole proposed ideas and a separate flow for ordinary public comments. I found no rule extracting a novel clause from an otherwise repetitive idea and no published precision or recall for detecting chat paraphrases. IDEAgent evaluates research proposals, which have much more structure than arbitrary chat replies.

## Which projects steer the discussion when experts keep elaborating one point?

### Takeaway

Stanford's open-source Co-STORM intervenes during a live multi-agent discussion by supplying the moderator with relevant sources that have yet to be used. Its turn loop still records generated expert replies. [Co-STORM paper, sections 3.1 and 3.5](https://aclanthology.org/2024.emnlp-main.554.pdf#page=5) · [Engine](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/engine.py)

### Cited findings

- The authors observed experts continually adding detail to the same point. After a run of answer turns (two in the reported configuration), the moderator selects previously retrieved but uncited material, prioritizing snippets relevant to the overall topic that go beyond the search question which retrieved them. It uses those sources and a map of already-covered topics to ask a new question. [Research paper, sections 3.5 and 4](https://aclanthology.org/2024.emnlp-main.554.pdf#page=5) · [Question-generation source](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/modules/grounded_question_generation.py)
- The implementation counts turns since a question, generates the designated agent's utterance, and appends a produced turn to the conversation history. Those operations do not evaluate whether the draft restates an earlier claim. [Discourse manager and conversation step](https://github.com/stanford-oval/storm/blob/main/knowledge_storm/collaborative_storm/engine.py)

### Inferences

- Co-STORM is an instructive secondary mechanism once a conversation stalls. It offers the next contributor some actual unused material. A Convoke implementation that needs to suppress an existing paraphrase would need a separate decision about publishing that reply.

### Gaps

- Co-STORM reports aggregate discussion and report quality. The cited publication and code do not establish a message-level paraphrase detection rate or a policy converting such replies into reactions.
