# Running Imprint from source

[Back to the README](../README.md)

## Quick start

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

Open **http://127.0.0.1:3001**.

## Desktop app

```sh
pnpm desktop            # a window that starts and stops the server for you
pnpm desktop:package    # build an installable app with electron-builder
```

The desktop app runs the same server (with Electron's bundled Node on macOS and Windows, and its own copy of Node on Linux), adds a tray icon, and can start at login.

## Choosing a model

Imprint runs Claude Code on your computer. Set `ANTHROPIC_API_KEY` in `.env` to use an API key instead; check Anthropic's terms before using a Claude subscription with an app like Imprint.

To use Codex, install `@openai/codex@0.163.0`, run `codex -c 'cli_auth_credentials_store="file"' login`, and set `IMPRINT_MAIN_PROVIDER=codex` and `IMPRINT_AI_PROVIDER=codex`.

Pick the model and reasoning effort in **Settings**. The default is **Claude Code, Opus 5.5, High**. If your chosen model is retired, Imprint moves to the newest one of the same family. A change applies to new requests; replies already running keep their model. Long conversations are compacted by the provider, and Imprint keeps the full transcript separately.

## Your data

| What | Where |
|---|---|
| Learning data, uploads, submitted work | `.local/` (ignored by git) |
| Teaching style | `~/.imprint/workspace/TUTOR.md` |
| What Imprint knows about you | `~/.imprint/workspace/USER.md` and `memories/` |

Edit the personalization files in **Settings**, or ask Imprint to revise them. Set `IMPRINT_WORKSPACE_PATH` to keep them somewhere else.

Camera previews and recordings stay local. Work you deliberately submit, and the learning context it needs, go to the model provider you chose. Imprint is a single-user app: keep it on localhost.

**Backups.** `pnpm backup` saves learning data, conversation history and personalization files, without credentials. To restore, stop Imprint and put the SQLite file and its `.codex` and `.workspace` companions back where they were.
