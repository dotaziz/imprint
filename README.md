<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/logo/imprint-wordmark-dark.svg">
    <img src="design/logo/imprint-wordmark.svg" alt="Imprint" width="320">
  </picture>
</p>

<p align="center"><strong>A study desk where you do the remembering.</strong></p>

<p align="center">
  Read a section. Close the book. Write down what you remember, by hand.<br>
  Imprint keeps track of what slipped away and brings it back until it sticks.
</p>

---

Most AI study tools do the work for you. They summarise the chapter, answer your questions and hand you a quiz to skim. It feels productive, and by next week it's gone.

Imprint works the other way round. It doesn't offer a digest to read instead of the book, and it never shows an answer before you've tried. You read, you close the book, and you write. The agents behind it only do what a patient tutor would: notice what you left out, ask about it again in a new way, check your working line by line, and decide which day it comes back.

Think of it as Anki where you never make a card or grade yourself, and where every answer is written, not flipped. It runs on your own computer, with the Claude or ChatGPT plan you already have.

## Download

| Your computer | Download |
|---|---|
| **Windows** | [Imprint for Windows](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Windows-Setup.exe) |
| **Mac with Apple chip** (M1 and later) | [Imprint for Mac (Apple)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-macOS-arm64.dmg) |
| **Mac with Intel chip** | [Imprint for Mac (Intel)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-macOS-x64.dmg) |
| **Linux** | [AppImage](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Linux.AppImage) · [Debian / Ubuntu (.deb)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Linux.deb) |

Not sure which Mac you have? Open the Apple menu → **About This Mac**: "Chip: Apple M…" means Apple, "Processor: Intel" means Intel.

When Imprint first opens, it checks for **Claude Code** or **Codex** (with a ChatGPT plan) and shows you how to install and sign in if neither is ready.

The installers aren't signed yet, so your computer will ask you to confirm the first time:

- **Windows:** on "Windows protected your PC", choose **More info** → **Run anyway**.
- **Mac:** if it says Imprint can't be opened, go to **System Settings** → **Privacy & Security**, scroll down and choose **Open Anyway**.
- **Linux (AppImage):** right-click the file → **Properties** → allow it to run as a program, then double-click it.

All releases are on the [releases page](https://github.com/dotaziz/imprint/releases).

## How it helps you learn

Every decision Imprint makes (when to ask, what to ask, how to give feedback) follows the research on how people learn. You don't have to learn the method to benefit from it.

| Strategy | What Imprint does |
|---|---|
| **Writing to learn** | You answer by hand by default: a photo, a live camera or your phone. After each section you write down everything you remember, you say ideas back in your own words, and each week you write a short paragraph on what you covered. Typing is an accessibility setting, not the default. |
| **Active recall** | Every review is a question you answer from memory, never a card you flip. What you leave out of a free recall is exactly what comes back first. |
| **Spaced repetition** | An FSRS-6 scheduler brings each idea back just before you would forget it, and adjusts to how you actually answer. |
| **Interleaved practice** | A sitting moves between ideas, sections and workspaces instead of drilling one topic, never asks the same idea twice in a row, and switches before a set is finished. |
| **Mixed practice** | Questions change shape as an idea gets stronger: from defining and recalling to explaining, comparing, applying, solving problems and teaching it back. |
| **Pretesting** | Before you read a section, a few questions on what's ahead prime what to look for. |
| **Relearning** | A question you miss comes back later in the same sitting, then sooner in the schedule. |
| **Feedback that teaches** | You try first; then Imprint grades against your own sources, quotes them, and marks the first wrong step on your page. |
| **Knowing what you know** | You rate your confidence before seeing the answer, so overconfidence and lucky guesses show up. |

### What the agents do, and don't

They do the bookkeeping a tutor would:

- **Find what you forgot.** Your free recall is compared with the section, and what's missing is asked first.
- **Ask it again, differently.** Each idea comes back in a new form as it gets stronger, and a book's own exercises follow each chapter.
- **Mark your page.** Handwritten or spoken answers are checked against your book, and the first wrong step is circled on your own working. When a book gives no solution, Imprint checks its own worked answer before marking with it.
- **Keep the calendar.** Due questions arrive at your usual study times as desktop notifications, even when Imprint is closed. If your AI plan's limit runs out, your work waits and carries on by itself when it resets.

They don't do your thinking. Every question waits for your attempt before any answer appears, and what Imprint keeps from a section is a short record of what you covered, not a stand-in for reading it.

## What makes it different

| | |
|---|---|
| **"I got here"** | Press **M** when you finish a stretch of reading. The page closes and Imprint asks what you remember, before any question. |
| **Answer on paper** | Write by hand and send a photo, hold the page to a live camera, use your phone over home Wi-Fi, or just talk. Typing is there as an accessibility setting, not the default. |
| **Marked like a tutor** | The first wrong step is circled on your own page and explained, not the whole topic. Corrections quote your book, so you go back to the source. |
| **It comes to you** | Due questions arrive as desktop notifications, or by email or WhatsApp if you opt in. Review shows every idea and the day it returns. |
| **A real reader** | A full PDF viewer and an EPUB reader, with bookmarks, highlights and "Ask about this" threads that stay on the page. Annotations are saved as new revisions; your original file is never overwritten. |
| **Find your place** | Search what you've marked and noted, and jump back to the page it came from. |
| **Interactive graphs** | 2D and 3D plots inside replies and questions, from Imprint's own package, [imprint-plot](packages/plot). |
| **Private by default** | Everything lives on your machine. Only work you choose to submit goes to the model provider you picked. |

## How it's organised

- **Areas** group what you're learning (Physics, Computer Science).
- **Workspaces** sit inside an area (Mechanics, Algorithms) and hold resources (PDF, EPUB, Markdown, text, links) or just a goal. Imprint can suggest a first resource.
- **Home** picks up where you left off; **Review** holds whatever is due.

## Quick start

You need **Node.js 24+**, **pnpm**, **git**, **ffmpeg**, and **Claude Code** (or a ChatGPT account through Codex). The built-in camera bridge is Mac-only; browser cameras and photo uploads work everywhere.

```sh
git clone https://github.com/dotaziz/imprint.git
cd imprint
pnpm install
pnpm setup:hooks
claude            # sign in once, then exit
cp .env.example .env
pnpm build
pnpm start
```

Open **http://127.0.0.1:3001**.

### Desktop app

```sh
pnpm desktop            # a window that starts and stops the server for you
pnpm desktop:package    # build an installable app with electron-builder
```

The desktop app runs the same server with Electron's bundled Node, adds a tray icon, and can start at login.

### Choosing a model

Imprint runs Claude Code on your computer. Set `ANTHROPIC_API_KEY` in `.env` to use an API key instead; check Anthropic's terms before using a Claude subscription with an app like Imprint.

To use Codex, install `@openai/codex@0.163.0`, run `codex -c 'cli_auth_credentials_store="file"' login`, and set `IMPRINT_MAIN_PROVIDER=codex` and `IMPRINT_AI_PROVIDER=codex`.

Pick the model and reasoning effort in **Settings**. The default is **Claude Code, Opus 5.5, High**. A change applies to new requests; replies already running keep their model. Long conversations are compacted by the provider, and Imprint keeps the full transcript separately.

## Your data

| What | Where |
|---|---|
| Learning data, uploads, submitted work | `.local/` (ignored by git) |
| Teaching style | `~/.imprint/workspace/TUTOR.md` |
| What Imprint knows about you | `~/.imprint/workspace/USER.md` and `memories/` |

Edit the personalization files in **Settings**, or ask Imprint to revise them. Set `IMPRINT_WORKSPACE_PATH` to keep them somewhere else.

Camera previews and recordings stay local. Work you deliberately submit, and the learning context it needs, go to the model provider you chose. Imprint is a single-user app: keep it on localhost.

**Backups.** `pnpm backup` saves learning data, conversation history and personalization files, without credentials. To restore, stop Imprint and put the SQLite file and its `.codex` and `.workspace` companions back where they were.

## Development

```sh
pnpm dev          # API on :3001 and the Angular dev server on :5173
pnpm test         # design-token check and the test suite
pnpm typecheck    # TypeScript and Angular template checks
pnpm lint         # oxlint
pnpm build        # interface (desktop and phone) and server
```

`pnpm onboarding` starts a separate fresh learner on port 3002 (`PORT=3002 pnpm stop` to stop it).

**Stack.** The interface is Angular (standalone components, signals, zoneless) built with `@angular/build`, styled with design tokens and Tailwind. The canvas board is a small React island around React Flow. The server is Express on Node, with SQLite. See [MIGRATION.md](MIGRATION.md) for how the interface is put together, and the [specs](specs/README.md) for how features are meant to behave.

## License

[Apache-2.0](LICENSE)
