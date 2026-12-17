# Imprint specs

Imprint helps a person learn any skill with the science of *Make It Stick*. The learner reads, writes and speaks; Imprint does the remembering. The method stays invisible: no book vocabulary in the product.

Rules for every spec are in `.specify/memory/constitution.md`. Book line numbers refer to `.local/specs/make-it-stick.txt`.

## The product

- **Shape.** One conversation box with a rail. Learning areas hold workspaces; workspaces hold resources (PDF, EPUB, Markdown, text, links) or only a goal.
- **Reading.** The full pdf.js viewer with annotations saved as new revisions (the original is kept), bookmarks, study mode, and "Ask about this", whose threads stay on the page. EPUB and text notes live in the database.
- **"I got here".** Ends a reading stretch. Imprint turns what was read into a learning (title, summary, key points with source quotes), indexes that section locally, and offers a first recall right away.
- **Organising.** Imprint proposes where a resource belongs, groupings and merges as cards; nothing moves until the learner accepts. Unplaced resources sit in Unsorted, and deleting a workspace or area moves its resources there.
- **Connections.** Learners link ideas across books in the reader, the box, the map or a workspace canvas. When Imprint spots a link it first asks the learner how the two relate.
- **Questions.** Due questions arrive as cards in the conversation, on desktop notifications, and by email or WhatsApp when the learner opts in. Review lists every idea with when it is due. Cards can carry blocks: images, audio, records, live code, plots, 3D, sandboxed pages.
- **Answering.** By hand (photo, live paper, notes-app pages, phone paired on home Wi-Fi) or by voice, transcribed locally, in every message box. Typing only as an accessibility setting and for code.
- **Grading.** Against the learner's own sources, with errors marked on the work.
- **Search.** Keyword and meaning search over the sections the learner has marked and their own notes, threads and learnings, scoped by area, workspace, resource, learning, tag or day; Ask answers one question with cited passages (010, 011).
- **Extending.** Plugins run in a sandbox with declared permissions and never reach answers, grades or the schedule.

## Specs

| Spec | Covers |
|---|---|
| [001](001-practice-loop-and-answer-reveal/spec.md) | The card: commit before reveal, attempts, clues, grading, the error loop |
| [002](002-spacing-and-scheduling/spec.md) | When ideas come back: outcomes, longest gap, backlog, exam dates, mixing |
| [003](003-delivery-and-workspace-timing/spec.md) | When and how questions reach the learner |
| [004](004-where-to-start-and-resource-discovery/spec.md) | Goal-only workspaces, finding a first resource, trying first |
| [005](005-memory-aids/spec.md) | Memory aids from Imprint or the learner |
| [006](006-stuck-points-and-outside-critique/spec.md) | Repeated misses, plateaus, feedback from people, workspace history |
| [007](007-what-gets-learned-and-learning-mode/spec.md) | What becomes an idea, "Remember more details" vs "Rebuild from key ideas" |
| [008](008-effort-feedback-and-motivation/spec.md) | Feedback wording, effort, what Imprint says unprompted |
| [009](009-language-learning/spec.md) | Language-specific practice |
| [010](010-retrieval-from-open-notebook/spec.md) | Chunking, embeddings, keyword and meaning search, Ask |
| [011](011-retrieval-service/spec.md) | Python retrieval service (Qwen), direct read-only agent access to the store; 010 is the fallback |

Each spec has four sections: Rules, Edge cases, Done when, Not doing. Rules are numbered so other specs cite them as "001 R4". A rule tagged `(book L####)` comes from the book; untagged rules are Imprint's design choices.
