<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/logo/imprint-wordmark-dark.svg">
    <img src="design/logo/imprint-wordmark.svg" alt="Imprint" width="320">
  </picture>
</p>

<p align="center"><strong>A study desk that makes all your learning stick.</strong></p>

<p align="center">
  Read your own books and mark where you stopped. Imprint asks what you remember,<br>
  marks your answer against the book, and brings each idea back right before you forget it.
</p>

<p align="center">
  <img src="docs/images/feedback-first-wrong-step.png" alt="A handwritten answer marked by Imprint: the first wrong step is circled and explained, quoting the book" width="820">
</p>

## Download

| Your computer | Download |
|---|---|
| **Windows** | [Imprint for Windows](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Windows-Setup.exe) |
| **Mac with Apple chip** (M1 and later) | [Imprint for Mac (Apple)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-macOS-arm64.dmg) |
| **Mac with Intel chip** | [Imprint for Mac (Intel)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-macOS-x64.dmg) |
| **Linux** | [AppImage](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Linux.AppImage) · [Debian / Ubuntu (.deb)](https://github.com/dotaziz/imprint/releases/latest/download/Imprint-Linux.deb) |

- **Windows:** on "Windows protected your PC", choose **More info** → **Run anyway**.
- **Mac:** if it says Imprint can't be opened, go to **System Settings** → **Privacy & Security**, scroll down and choose **Open Anyway**.
- **Linux (AppImage):** right-click the file → **Properties** → allow it to run as a program, then double-click it.

## How it works

1. **Read, then press "I got here".** Imprint turns what you just read into questions.
2. **Answer from memory, by hand.** Snap a photo of your page, or just talk.
3. **Get marked like a tutor.** The first wrong step is circled on your own page, with the quote from your book.
4. **It comes back right before you forget.** Scheduled by [FSRS-6](https://github.com/open-spaced-repetition/fsrs4anki/wiki/The-Algorithm), the scheduler behind modern Anki, or [Leitner boxes](https://en.wikipedia.org/wiki/Leitner_system). Due questions arrive as desktop notifications.
5. **Every answer is kept.** Look back at what you missed, and see on the map what you know and what's due.

Think of it as Anki where you never make a card or grade yourself. More in [How Imprint helps you learn](docs/how-it-helps-you-learn.md).

## Why it works

Every decision follows [*Make It Stick*](https://www.retrievalpractice.org/make-it-stick) by Brown, Roediger and McDaniel:

- **Retrieval.** Recalling beats rereading: 61% remembered a week later, against 40% ([Roediger & Karpicke, 2006](https://doi.org/10.1111/j.1467-9280.2006.01693.x)).
- **Spacing.** A gap before each review makes the next recall stronger ([Cepeda et al., 2008](https://doi.org/10.1111/j.1467-9280.2008.02209.x)).
- **Interleaving.** Mixing topics feels harder but scored about 3× better a week later ([Rohrer & Taylor, 2007](https://doi.org/10.1007/s11251-007-9015-8)).
- **Generation.** Producing the answer yourself makes it stick better than reading it ([Slamecka & Graf, 1978](https://doi.org/10.1037/0278-7393.4.6.592)).

## Runs on your computer

Imprint uses the Claude or ChatGPT subscription you already have. Your books, answers and progress stay on your machine; only work you submit goes to the model provider you chose.

## Build from source

You need **Node.js 24+**, **pnpm**, **git**, **ffmpeg**, and **Claude Code** (or a ChatGPT account through Codex).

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

Open **http://127.0.0.1:3001**. See [setup](docs/setup.md) for requirements, choosing a model, the desktop app and where your data lives, and [development](docs/development.md) for working on Imprint.

## License

[Apache-2.0](LICENSE)
