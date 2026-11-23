# Repetition in multiagent dialogue and reasoning

## What do implementations compare and how do they respond?

### Takeaway

The closest direct chat intervention is the *Cohesive Conversations* simulator, which checks a candidate utterance before accepting it and can regenerate it. *The Virtual Roundtable* gives a semantically redundant idea a different outcome, a vote for the original entry. [Cohesive Conversations, §2](https://arxiv.org/html/2407.09897v2#S2) · [The Virtual Roundtable, §III-D.2](https://arxiv.org/html/2606.05178v1)

### Cited Findings

- Chu, Chen and Nakayama's COLM 2024 *Cohesive Conversations* retrieves the five closest past utterances to each eligible drafted utterance, searching the current dialogue as well as previous dialogues. Suspect matches send the associated dialogue(s) and the draft to an LLM for contextual diagnosis. Very high similarity sends the draft straight to regeneration. Diagnosis can also trigger regeneration and gives the generator feedback. The replacement undergoes the process again within a round limit. Their simulated setting involved 25 personas in open-domain social conversations. [Method, §§2.1–2.3 and experiment §3.1](https://arxiv.org/html/2407.09897v2#S2)
- In that experiment the ordinary cross-speaker screening threshold was 0.85, adjusted to 0.80 for the same speaker in the same conversation and 0.90 for the same speaker in another conversation. A score above 0.95 with a retrieved utterance bypassed diagnosis and triggered regeneration. Utterances under ten words were exempt from repetition screening, so a brief acknowledgment could still get through. The screening procedure is described in terms of similarity retrieval, with no explicit encoder specified in those sections. Cosine similarity between *dialogue* embeddings is explicitly mentioned separately as an evaluation metric. [Dynamic thresholds, appendix B.1, and settings, appendix C.1](https://arxiv.org/html/2407.09897v2)
- In Dorn, Khan and Mumford's *The Virtual Roundtable*, an idea extracted from a persona's private thought or public comment is compared to existing ideas on a shared whiteboard using cosine similarity between idea embeddings. Above a threshold the earlier idea receives a vote and the new item does not get added. The paper distinguishes these explicit idea submissions from ordinary public comments and allows thumbs-up or thumbs-down on comments. [Idea publication, §III-D.2](https://arxiv.org/html/2606.05178v1)

### Inferences

- The simulator's screening and diagnosis stages give a practical precedent for using near-neighbour matches as evidence for a second decision. Its short-message exemption would be unsuitable if the aim is also to remove one-line agreement. [Method and experiment settings](https://arxiv.org/html/2407.09897v2)
- A project could separate agreement as a reaction and new information as text. The whiteboard system demonstrates this for proposed ideas. Its voting scheme is for ranking brainstormed proposals, so a duplicate-triggered vote should not be treated as independent confirmation of a factual claim. [Idea publication, §III-D.2](https://arxiv.org/html/2606.05178v1)

### Gaps

- The whiteboard paper does not give a numeric similarity cutoff in its idea-publication description. Neither paper establishes suppression of all paraphrases in a general-purpose work chat, and I did not verify a public first-party code repository for either. Use the papers as evaluated research prototypes. [Whiteboard study](https://arxiv.org/html/2606.05178v1) · [Dialogue simulation study](https://arxiv.org/html/2407.09897v2)

## Can a project retain new evidence attached to an old point?

### Takeaway

Gorur, Rago and Toni's forecasting system represents arguments as nodes. Two similar arguments can collapse into one node while a distinct reason survives in the combined graph. This runs when combining independently produced argument graphs. [AAMAS 2026, §4 and figures 1–2](https://ifaamas.csc.liv.ac.uk/Proceedings/aamas2026/pdfs/SNBR1486.pdf)

### Cited Findings

- Its combiner groups arguments when their similarity exceeds the threshold and they have the same relation (supporting or opposing) to arguments already in the same parent cluster. Unmatched arguments form individual nodes. Supporting and opposing links from the input graphs are preserved in the combined graph. The researchers used Jina-v3 embeddings and cosine similarity in the evaluation. [Definitions in §4, implementation settings in §6](https://ifaamas.csc.liv.ac.uk/Proceedings/aamas2026/pdfs/SNBR1486.pdf)
- Their worked example groups two similar objections to the main claim but retains distinct supporting arguments and relationships. The input to this combining procedure is each agent's structured argument graph rather than a drafted chat message. [Worked example in §4](https://ifaamas.csc.liv.ac.uk/Proceedings/aamas2026/pdfs/SNBR1486.pdf)

### Inferences

- This is a useful precedent for retaining a genuinely new supporting observation that accompanies an old conclusion, provided the new observation has been represented separately. Whole-utterance regeneration in *Cohesive Conversations* and whole-idea matching in *The Virtual Roundtable* do not provide that guarantee. [Argument graph merger](https://ifaamas.csc.liv.ac.uk/Proceedings/aamas2026/pdfs/SNBR1486.pdf) · [Utterance regeneration](https://arxiv.org/html/2407.09897v2#S2) · [Idea publication](https://arxiv.org/html/2606.05178v1)

### Gaps

- These sources do not establish reliable extraction or preservation of the novel clause in an arbitrary live, mixed chat draft. A test for that capability would need tagged examples with the same conclusion but novel evidence, caveats or a counterexample. [Argument graph inputs and merger](https://ifaamas.csc.liv.ac.uk/Proceedings/aamas2026/pdfs/SNBR1486.pdf)
