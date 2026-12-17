# Imprint Constitution

Imprint helps a person learn any skill with the science of *Make It Stick* (Brown, Roediger, McDaniel). The learner reads, writes and speaks; Imprint does the remembering. Every spec, plan and change must pass these principles. Book line numbers refer to `.local/specs/make-it-stick.txt`.

## Principles

### I. Every decision traces to a source
Each agent decision (when to ask, what to ask, in which form, when it returns, how feedback is given) follows the owner's decision, else a book rule cited as `(book L####)`, else a stated design choice. The method stays hidden: no book vocabulary in anything the learner sees. Method explanations appear only when the learner asks, or in a view they open from a choice they are making.

### II. Attempt before the answer
Every question is a card. The answer shows only after the learner commits an answer with how sure they are, or says "Don't know" (a miss). Leaving is not a miss. Answers are produced by hand or voice; typing only for accessibility and code that must run. Every answer leaves evidence (a written page or a recording) that is kept with its attempt for the agents to reuse; nothing is answered in the head. Imprint or a person checks every answer; the learner never marks their own. Unreadable or irrelevant work is never graded as wrong.

### III. Effort first, then correction
The learner tries first. Clues come one at a time before the answer. After a miss Imprint explains the error against the source and brings the stuck point back on later days until it is right without help (book L5616-5618, L5651-5653). Difficulty must be one the learner can overcome (book L2788-2795).

### IV. The schedule is computed
When an idea returns is computed from the attempt log. Agents record events; they never set a due date. Nothing the learner keeps retires (book L1836-1840). The learner may choose the schedule type and the longest gap.

### V. Grounded in the learner's own sources
Grading, answers, clues and corrections come from the learner's sources, not model memory. Imprint's own worked solutions are labelled and never graded against until checked.

### VI. The learner owns their materials and history
Creating a workspace or changing materials needs a deliberate learner action. Transcripts, memory, revisions and original files are preserved. The learner may delete their own recordings, reviewer names and rejected aids; Imprint never deletes on its own. Imprint never silently changes model, billing provider or adds a paid or data-sending service.

### VII. Honest, mature feedback
Grade meaning, not wording. Praise effort and strategy, never talent (book L5039-5065) or speed. No streaks, no scores as identity. Soften the delivery, never the verdict. Track confidence against results (book L3393-3421).

### VIII. Shaped by the learner's goals and times
The workspace goal decides what is asked and how much. Each workspace may have its own usual time. No daily cap, no quiet hours.

### IX. Local and private
Credentials, databases, uploads, recordings, embeddings and notes stay in ignored local storage. Notification text is neutral. Only what the learner authorised for a task reaches a cloud model; outside feedback is sent only by a separate, previewed action. Passages from the learner's materials and threads may reach the model when retrieved for the task in hand.

### X. Minimal surface
One conversation box with a rail of areas and workspaces. No taglines or helper text. A setting exists only where the owner decided the learner should choose, plus single switches that only reduce what Imprint does unprompted.

## Quality gates
- Spec Kit for features: specify → plan → tasks → implement. Specs are short and decisive: rules, edge cases, done when, not doing.
- `pnpm test` and `pnpm build` for substantive changes; `pnpm design:check` for UI changes.
- Synthetic test state only. Camera, voice, notification and tutor changes need real checks.
- Invented thresholds (clue counts, sitting size, diagnosis after 3 misses) are design choices; revisit them with real data.

## Governance
AGENTS.md is the runtime guide; this constitution and `specs/` must agree with it. The owner approves every amendment.

**Version**: 2.0.0 | **Last amended**: 2026-12-12
