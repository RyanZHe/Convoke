# Feature lifecycle implementation plan

Convoke should let agents discover opportunities, let the project owner choose what deserves engineering time, and carry each selected feature through implementation, testing, and repair. The owner should be able to close Convoke after prioritizing a feature and return to either a tested change or a specific decision that needs their judgment.

**First release target.** One local Git repository, one active feature at a time, one implementation worktree per feature, and an independent testing session. The owner can enable automatic execution for that project. The first release ends at **Ready for delivery**, with the tested commit, acceptance results, and remaining limitations visible. Release tracking and feedback from shipped software follow in a separate milestone.

## What the owner sees

| View | Question it answers | Main actions |
| --- | --- | --- |
| **Proposal Inbox** | Why should we build this? | Inspect linked observations, request more evidence, edit scope, accept, defer, or decline. |
| **Roadmap** | What should the team work on next? | Order accepted features, see which one is active, pause execution, and open a decision that blocks progress. |
| **Feature Detail** | What did we agree to, what changed, and how do we know it works? | Read the approved scope and criteria, inspect tasks and diffs, reproduce a failure, see retest evidence, and follow the change into release. |

A feature keeps the same ID across all three views. Chats are where agents work. A feature can span several chats and still preserve the owner's original decision.

Keep the owner's decision (`proposed`, `accepted`, `deferred`, or `declined`) separate from delivery progress (`queued → planning → implementing → testing → ready for delivery → released`). A failed test sends the feature from testing to repair and back to testing. A pause or an open decision retains the current stage and wake-up condition. This lets the owner reorder accepted work without changing its test or implementation history.

## 1. Ship the Proposal Inbox and Roadmap

Start with proposals the owner can enter by hand. This delivers a usable planning tool and settles the approval rules before connecting agents.

- Add feature records to the existing local store. Include folder ID, explicit repository binding for execution, problem, affected users, source references, proposed scope, exclusions, success measure, effort estimate, and acceptance criteria with stable IDs. Record who made each decision and when. Keep roadmap order per folder.
- Give the owner actions to accept, reorder, defer, decline, and reopen. Accepting a proposal snapshots its scope and criteria and places it at the end of the roadmap. A changed priority affects the next selection. A material scope change creates a new revision and requires owner acceptance before work continues.
- Add project-scoped routes for listing features, submitting proposals, recording decisions, and reordering the roadmap. Only the authenticated local host session may record owner decisions or reorder work. Issue agents a separate, project-scoped submission capability and validate it on the server. Use a revision check so two open clients cannot silently overwrite each other's decisions.
- Extend the project workbench with the three views. Migrate old profiles with empty feature collections and optional links on existing tasks. Keep old tasks usable on their own. Deleting a linked chat should leave a readable feature history.

**Acceptance.** Open an existing profile, create three proposals, defer one, accept and reorder two, then restart. The order and decisions survive. An agent cannot approve its own proposal. A stale reorder prompts the owner to reload.

**Code touchpoints.** [Store and migration](../src/core.js), [project tasks](../src/project-tasks.js), [local API](../src/server.js), [project workbench](../public/project-tasks.js).

**Status: implemented.** Feature records, transitions, roadmap order, and the agent capability are in [features.js](../src/features.js); the views are in [public/features.js](../public/features.js). Decisions later milestones rely on:

- `data.features` holds the records and `data.featureRoadmaps[folderId]` holds `{ order, revision }`. The order always lists exactly the folder's accepted features.
- Every write carries the record's `revision` (or the roadmap's). A mismatch returns HTTP 409 with `stale: true`.
- `scopeRevision` increases when scope, exclusions, success measure, criteria, or repository change. `approval.scopeRevision` names the revision the owner approved. An owner's edit to an accepted feature approves its new revision. Work should start only when the two numbers match (`featureNeedsApproval` is false).
- Accepting requires a scope and at least one criterion. Criteria keep IDs such as `AC-2` across edits, and numbers are never reused.
- Agents reach the per-turn `convoke_features` MCP server (`feature_list`, `feature_propose`) in Ask turns of folder chats. It can only create `proposed` records in its own folder, at most three per turn. Owner routes sit behind the desktop session check.

## 2. Put discovery agents to work

Give the project an on-demand **Discover opportunities** action. Start with two sources the owner explicitly selects, such as project conversation messages and a feedback file in the attached repository. One agent looks for repeated user friction. Another looks for gaps against the project brief. A single enabled provider can run both in separate sessions.

- Give each session read access to the selected material and a fixed time or turn budget. Require proposals to identify the user problem, cite specific observations, suggest the smallest useful change, and explain what evidence would show improvement. Label unsupported ideas as hypotheses. An empty discovery result is valid.
- Assign each observation a stable source ID. Give discovery sessions a project proposal index and ask them to return a matching feature ID or a proposed problem key. Deduplicate submissions by source ID and feature or problem key, and attach genuinely new evidence to the matching proposal. Leave deferred and declined decisions in place. Put uncertain matches in the inbox for the owner to merge or keep separate.
- Expose the same action to the background scheduler after on-demand discovery works. Save the selected sources and last processed position per project.

**Acceptance.** Seed two conversations describing the same friction and one unrelated note. Repeated scans produce one relevant proposal with both citations, leave other projects untouched, and create zero implementation tasks.

**Code touchpoints.** [Provider capabilities](../src/provider-capabilities.js), [project briefs and task context](../src/project-tasks.js), [scheduled work](../src/loop-schedule.js).

**Status: implemented.** Observations, prompts, matching, and runs are in [discovery.js](../src/discovery.js); evidence and duplicate resolution are in [features.js](../src/features.js); the Discovery card is in [public/features.js](../public/features.js). Decisions later milestones rely on:

- `data.featureDiscovery[folderId]` holds `{ sources, lenses, runtimeId, schedule, cursor, revision, runs }`. Sources are `chats` (the owner's and team members' messages in the folder's open chats, without agent replies, slash commands, or scheduled prompts) and one `file` (`{ repository, path }`) in a repository attached to the folder. Settings writes carry `revision` and return 409 when stale.
- Observation IDs are `msg:<messageId>` and `file:<hash>`, where the hash covers the file path and the entry's normalized text. Each list item or paragraph of the file is one entry, and code blocks are skipped. Evidence sources keep the `observationId` and a 600-character excerpt.
- `cursor` is the last processed position: `messagesThrough` (timestamp) and the processed entry IDs still in the file. Unprocessed observations are read oldest first within a 60,000-character budget, and earlier ones fill the rest as context. The position advances only when at least one lens finished.
- Each lens is one `persistent: false` turn with no project, no web search, no MCP servers, and a five-minute limit. It must reply with JSON proposals that name the problem, cited observation IDs, the smallest useful change, and a success measure. At most five items per lens are applied. Citations of IDs the session was not given are dropped, and an uncited idea is stored with `hypothesis: true`. The gaps lens is skipped when the folder has no brief.
- Matching, in order: the agent's confident `match` (an ID or 8-character prefix, following merges), the same `problemKey`, the same title, or citing only observations one feature already has. These attach new evidence and keep the decision. An `uncertain` match or a partial overlap creates a proposal with `possibleDuplicateOf`. The owner merges it, which copies its evidence into the other feature and declines it with `mergedInto`, or keeps it separate.
- The scheduler checks every second, claims `schedule.nextAt` before starting, and skips the scan (status `skipped`) when nothing new has arrived. A scan interrupted by a restart is marked failed. Usage records use the purpose `discovery`.

## 3. Execute the highest-priority approved feature

Add a runtime coordinator that claims the first eligible roadmap item when the project is enabled and idle. A planner turns its approved criteria into dependency-ordered project tasks and a test plan. A worker implements those tasks in a feature worktree based on a recorded commit. If planning exposes an unresolved product choice, put the concrete question, options, and affected criterion in the Attention Inbox. The owner's answer resumes the same feature. Reaching Ready for delivery frees the repository to start the next approved feature.

- Store the feature ID, scope revision, task and conversation IDs, worktree identity, base and candidate commits, and current attempt. Use the existing task dependency checks and worktree creation. Link every implementation task to the criteria it serves.
- Move the launch logic needed by feature work into the background runtime. The existing task endpoint creates a conversation and returns a dispatch recipe, then the renderer sends the message. Give feature runs a single server-owned entry point shared by the UI and scheduler. Keep existing manual task modes working.
- Bind the exact repository, permitted operations, and attempt limits when enabling the project. The existing queued-task fallback selects the latest folder project with `approve-all`. Feature dispatch must pass its explicit project policy. If a provider cannot enforce it, pause and explain the missing capability.
- Save a stable operation ID and the intended worktree path, branch, and base SHA before creating the worktree. On restart, adopt the matching worktree if its repository, branch, and recorded history agree. Retry creation if both branch and path are absent. Send partial or conflicting state to the Attention Inbox with the paths and commits to inspect. Reconcile task and turn IDs before relaunching a worker. Pausing prevents new dispatches and exposes the state of any running turn.

**Acceptance.** Approve A ahead of B with execution enabled, then close the UI. A runs first. Restart the runtime after worktree creation and again after the implementation commit. The same feature, worktree, and task history survive. A draft proposal cannot enter the queue.

**Code touchpoints.** [Current UI dispatch](../public/app.js), [runtime and isolated-agent routes](../src/server.js), [candidate worktrees](../src/git-review.js), [project access](../src/projects.js), [Attention Inbox](../public/attention-inbox.js).

**Status: implemented.** The coordinator, plan and task parsing, worktree handling, and recovery are in [feature-execution.js](../src/feature-execution.js). The server routes and turn wiring are in [server.js](../src/server.js). The execution panel and the run section of Feature Detail are in [public/features.js](../public/features.js). Decisions later milestones rely on:

- `data.featureExecution[folderId]` holds `{ enabled, pause, policy, revision, updatedAt }`. `policy` is `{ repository: { path }, runtimeId, access: 'approve-all', operations, maxAttempts, boundAt }`. Writes carry `revision` and return 409 when stale. A repository can be bound to only one enabled folder. The binding can't move to another repository while a feature is running. `pause.by` is `owner` (Pause, or Stop on a running turn) or `system` (the bound agent or repository is unusable). Saving the binding clears a system pause.
- `feature.execution` is the current run. It holds:
  - `runId` and `scopeRevision`.
  - `status`: `planning`, `question`, `preparing`, `implementing`, `verifying`, `blocked`, `done` or `stopped`.
  - `attempt`, `retryAt` and `lastError`.
  - A copy of `policy`.
  - `plannerConversationId` and `workerConversationId`.
  - `taskIds`, `testPlan` and `questions`.
  - The in-flight `turn`: `{ id, kind, conversationId, taskId, attempt }`.
  - `worktree`: `{ operationId, path, branch, base, status }`.
  - `candidateCommit` and `blocked`.
  - `previous`: summaries of the last five runs.
- The run status sets the feature stage:
  - planning, question and preparing set `planning`.
  - implementing sets `implementing`.
  - verifying sets `testing`.
  - done sets `ready`.
  - Stopping a run returns the stage to `queued`.
  - A folder runs one feature at a time. Every status except `done` and `stopped` holds the repository.
- Each folder has one entry point, `advance(folderId)`. Passes for a folder run one at a time. The scheduler skips a folder that is already in a pass; Run now waits for that pass to finish. The coordinator claims the first roadmap feature that meets all of these:
  - It is accepted.
  - Its scope is approved.
  - Its stage is `queued`.
  - It targets the bound repository.
- The coordinator then runs the steps through the same `runTurn` path as chats. Planner turns are read-only in the main checkout. Worker turns use `approve-all` inside the worktree. Both run without the TODO and feature MCP servers. The task dispatch route returns 409 for tasks a run owns.
- The planner answers with JSON in one of two forms:
  - Up to three questions, each with two to four options and the affected criterion.
  - Up to twelve tasks, plus a test plan line for each criterion.
  - Dependencies must be acyclic, and every criterion must be served by a task. A plan that breaks these rules counts as a failed attempt, and its error goes back to the planner.
  - Tasks are project tasks with `featureId`, `featureRunId`, `criteria` and `blockedBy`.
- Before the worktree exists, the run records its intent first: path `<projects>/worktrees/feature-<operationId>`, branch `convoke/feature-<slug>-<op8>`, and the base SHA. Each finished task is committed to the feature branch, even when it made no changes. The commit has the trailers `Convoke-Feature`, `Convoke-Task` and `Convoke-Turn`, and the task stores its SHA. A worker can end with `TASK_STATUS: blocked: <reason>` to hand the task back to the owner. When every task is done, the run moves to `verifying` with `candidateCommit` set to HEAD.
- A failed step is retried after 15 seconds, up to `maxAttempts`, and then blocks. A run can block for these reasons:
  - `failed`: the step ran out of attempts.
  - `task`: the worker reported the task blocked.
  - `worktree`: the worktree is partial or conflicting. The block lists the paths and commits to inspect.
  - `scope`: the scope revision changed. This check also runs at `verifying`.

  Blocked runs, questions and system pauses each raise one Attention Inbox item. The owner can answer a question, retry a block (Retry on a `scope` block starts over) or start over. Starting over keeps the old worktree and tasks.
- Recovery runs once at start-up, before anything is dispatched:
  - **Planner turn:** a stored planner reply is applied; otherwise planning runs again.
  - **Worker turn with a commit:** the commit carrying the turn's `Convoke-Turn` trailer finishes the task.
  - **Worker turn without a commit:** the task is requeued with `interrupted` set, so the worker checks the worktree before continuing.
  - **Worktree:** it is adopted only when all of these match: its top level, its branch, the repository's Git directory, and that the base and the last recorded commit are ancestors of HEAD. If neither the path nor the branch exists, it is created again. Anything else blocks.
- **Interim until M4:** at `verifying`, the owner marks the candidate commit ready. The run's `runId`, its commit and the current scope revision must all match. Doing so sets the stage to `ready` and frees the repository. M4 replaces this step with the tester and evidence gate.

## 4. Verify, file bugs, fix, and retest

Use a fresh testing session with the approved criteria, test plan, and candidate commit. Give it a clean checkout of that commit and access to project-approved checks. This works with one provider and keeps the implementer's session separate from the tester's. The runtime records the actual check results. The tester can also record reproducible interaction steps and observed behavior for UI criteria.

- Persist each result with criterion ID, scope revision, commit SHA, check or reproduction steps, expected and actual result, and an artifact or bounded output excerpt. Make results visible in Feature Detail after restart. The existing Compare verifier runs a common command across candidates and keeps its latest result in memory.
- A reproducible mismatch opens one linked bug with severity, steps, and affected criterion. Route it to the worker in the same feature worktree. A new candidate commit requires fresh evidence for the required criteria and regression suite. Mark a bug verified only after its original reproduction passes.
- Distinguish product failure, test-environment failure, and ambiguous requirements. Retry a transient infrastructure failure within the configured limit. Escalate unresolved failures with their evidence. Send product ambiguities to the owner. Start with a configurable default of three repair attempts per feature.
- The coordinator may mark **Ready for delivery** only when all required criteria and regression checks pass on the current commit and scope revision, and every release-blocking bug has a verified fix. An agent's completion message is progress information.

**Acceptance.** Seed a candidate that builds successfully but violates one user-visible criterion. The tester opens one bug, the worker fixes it, and a fresh retest closes it. A later commit invalidates the earlier passing result. Repeated failure stops at the configured limit and produces one actionable inbox item.

**Code touchpoints.** [Candidate verification and run state](../src/server.js), [bounded revision loop](../src/revision-loop.js), [goal verdicts](../src/goals.js), [existing Git review](../src/git-review.js).

**Status: implemented.** Independent verification, runtime check execution, bug tracking, bounded repairs, retesting, diff reading, and the delivery evidence gate are in [feature-execution.js](../src/feature-execution.js); the diff route and `runCommandImpl` wiring are in [server.js](../src/server.js); the verification evidence, bug retest history, and diff viewer are in [public/features.js](../public/features.js). Decisions later milestones rely on:

- `policy` now binds `checks` (up to 5 optional project-approved shell commands, each up to 2,000 characters) and `maxRepairs` (0–5, default 3). `EXECUTION_STATUSES` adds `repairing` (which sets `feature.stage = 'repair'`).
- On `verifying`, Convoke creates a clean, detached-HEAD checkout at `<projects>/worktrees/verify-<run8>` for `candidateCommit`, runs every configured command in `policy.checks` there via `runCommand`, persists each result in `ex.checkResults` (command, `scopeRevision`, `commit`, status, exit code, duration, expected/actual, and ANSI-stripped 4,000-char excerpt), and runs a fresh read-only tester turn (`persistent: false`) in a separate Tester chat (`ex.testerConversationId`).
- Tester replies distinguish `pass`, `product_failure`, `environment_failure`, and `ambiguous_requirement`, and persist per-criterion results in `ex.criterionResults` (including optional UI interaction `steps`, `expected`, `actual`, `excerpt`, and `artifact`).
- Failing runtime checks override an agent's `pass` claim. Reproducible mismatches open or update deduplicated linked bugs (`BUG-N`) in `ex.bugs` with severity (`blocker`, `major`, `minor`), steps, affected criterion, `foundAtCommit`, `fixCommit`, and `retestHistory`. Release-blocking bugs (`blocker`/`major`) route to the worker in the same feature worktree (`kind: 'repair'`), commit with `Convoke-Repair`, `Convoke-Bugs`, and `Convoke-Turn` trailers, advance `candidateCommit`, invalidate earlier results, and trigger a fresh verification pass. A bug closes (`verified`) only when its original reproduction passes on the new commit.
- Transient `environment_failure` retries within `maxAttempts` without consuming `repairAttempts`, then blocks (`kind: 'environment'`) with evidence. `ambiguous_requirement` sends concrete questions (`from: 'tester'`) to the Attention Inbox and resumes `verifying` once answered. Repeated product failures stop at `maxRepairs` and raise one non-dismissible `feature_blocked` (`kind: 'verification'`) Attention Inbox item.
- `verificationGate(feature, { commit })` enforces that **Ready for delivery** (`status: 'done'`, `stage: 'ready'`) is reached only when every configured check and every acceptance criterion has a passing result on the current commit and scope revision, every release-blocking bug is verified, and no question is open. The temporary verify checkout is removed on `done` or `stopped`.
- `GET /api/features/:id/execution/diff` returns the base/candidate commit SHAs, branch, `diffStat`, commit list, and a 64 KB bounded unified diff; `ex.diffStat` is also persisted for immediate display in Feature Detail after restart.
- Recovery at startup reconciles interrupted `verify` turns (applying a saved reply only when all configured checks for that commit were recorded, else restarting cleanly) and interrupted `repair` turns (adopting a `Convoke-Turn` repair commit or resuming in the same worktree without double-counting `repairAttempts`).

## 5. Connect delivery and learning

After the local test-and-fix cycle works, link the tested commit to a pull request using Convoke's existing Git review flow. Show CI and review status in Feature Detail. If review produces a code change, run verification on the new commit. Record **Released** when the configured delivery system reports the artifact and environment, or when the owner records a release with that evidence.

At proposal time, the owner chose a success measure. After release, attach a measurement or a dated owner observation against it. Feed the result into a later discovery run with a link back to the shipped feature. The owner can then prioritize follow-up work alongside other proposals.

**Acceptance.** Follow a proposal through its tested commit, PR, release, and outcome. A merged PR awaiting release stays visible as awaiting delivery. The same release event delivered twice creates one history entry.

**Code touchpoints.** [PR records and GitHub status](../src/pull-requests.js), [PR feedback UI](../public/pull-requests.js).

**Status: implemented.** PR linking/opening, GitHub CI & review status persistence, idempotent release recording, and post-release outcome tracking are in [feature-delivery.js](../src/feature-delivery.js); review-commit re-verification (`reverify`) is in [feature-execution.js](../src/feature-execution.js); outcome-to-discovery feedback is in [discovery.js](../src/discovery.js); the Delivery & outcomes UI and shipped-feature links are in [public/features.js](../public/features.js); routes and delivery-system intake are in [server.js](../src/server.js). Key contracts:

- `feature.delivery` holds `{ pullRequest, releases, outcomes, updatedAt }`. Old profiles migrate cleanly without `delivery`.
- `POST /api/features/:id/delivery/pr` opens a PR from the verified feature worktree using Convoke's `reviewAction` (`action: 'open'`, gated by `verificationGate`, also linking to the worker chat via `rememberPullRequest`), or links an existing HTTPS GitHub PR URL (`action: 'link'`).
- `GET /api/features/:id/delivery/pr/status[?refresh=1]` fetches live GitHub PR state, review decision, CI checks, and comments through `pullRequests.status`, persists the snapshot on `feature.delivery.pullRequest.status`, keeps a merged PR without a release visible as **Awaiting delivery** (`stage: 'ready'`, `deliveryStatus: 'awaiting-delivery'`, recording `pr-merged` once), and automatically re-runs verification via `featureExecution.reverify` whenever an open/draft PR moves to a new local commit (or sets `needsReverify: true` if not yet fetched locally). `POST /api/features/:id/delivery/reverify` also allows explicit owner-triggered re-verification.
- `POST /api/features/:id/delivery/release` (owner session) and `POST /api/delivery/releases` (owner session, or delivery system via loopback `Authorization: Bearer <CONVOKE_DELIVERY_TOKEN>` / `X-Delivery-Token` without exposing workspace state) record releases requiring `artifact` and `environment`, transition `stage` to `released`, and deduplicate strictly by `eventId` (or canonical `artifact|environment|commit`) so delivering the same release event twice produces one release record and one `released` history entry.
- `POST /api/features/:id/delivery/outcomes` attaches a post-release `measurement` or dated `observation` (`verdict`: `met`, `partial`, `missed`, `mixed`; optional `metric` and `value`; required `summary`) against `feature.successMeasure`.
- Later discovery scans collect `outcome:<id>` observations from released features in the folder (tracked in `cursor.outcomes`), instruct agents to propose new follow-up work instead of merging back into an already-released feature, and attach `kind: 'outcome'` sources linking directly back to the shipped feature in Feature Detail.

## First end-to-end acceptance test

Use a temporary Git repository, stub provider responses, and a real local test command. Run the workflow through the same API and runtime entry points the desktop uses.

1. Seed two feedback messages asking to resume unfinished work. Discover one proposal with links to both messages.
2. The owner narrows the scope to “show the last active task,” accepts it, and places it first. Keep a second proposal deferred.
3. Close the renderer. The runtime plans and implements the feature in its worktree. Restart the runtime between implementation and testing.
4. The tester finds that completing a task still leaves it displayed as active. The worker fixes the bug. The tester reruns the reproduction and regression suite against the new commit.
5. Reopen Feature Detail. It shows the approved scope, worktree diff, original failure, fixing commit, and passing results. The deferred proposal has consumed no implementation time.

Use the Node suite for migrations, transitions, permissions, duplicate dispatches, and recovery at each interruption point. Add one desktop smoke scenario for proposal review, roadmap ordering, and opening the final evidence. [Existing test commands](../package.json)
