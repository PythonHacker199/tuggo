# PushPilot

**Set up Git and push your code to GitHub, safely – even if you have never used Git before.**

PushPilot is a small command-line assistant for beginners. It installs and configures Git,
signs you in to GitHub the official way, and walks you through every push one step at a time.
Before it changes anything it shows you the exact command and asks **"Run this?"**.
It also checks your files for passwords and API keys and stops them from being uploaded.

```text
▸ Save a snapshot (commit)
  Records the staged files with your message. Nothing is uploaded yet.
  $ git commit -m "Add login page"
? Run this? (Y/n)
```

## Why

Most beginners get stuck on the same things:

- `git` is "not recognized" because it isn't on PATH
- GitHub rejects their password (passwords stopped working for Git in 2021)
- they don't know what `origin`, staging or `-u` mean
- they push a `.env` file and their API keys are public within minutes

PushPilot handles all of these, and explains each step in plain English.

## Features

| | |
|---|---|
| **`pushpilot doctor`** | Read-only check of Git, PATH, name/email, GitHub sign-in, your repo and remote. Flags secret files that are already committed and tokens hidden inside remote URLs. |
| **`pushpilot setup`** | Installs Git and GitHub CLI if missing (winget on Windows, Homebrew on macOS, instructions on Linux), fixes your PATH, sets name/email (offers GitHub's private *noreply* email), recommended defaults and your editor/IDE (VS Code, Cursor, JetBrains, Sublime, Notepad++, Notepad, Nano, Vim), then signs you in to GitHub in the browser. |
| **`pushpilot push`** | Creates the repo if needed, adds a safe `.gitignore`, lets you pick files, scans them for secrets, commits, creates a **private** GitHub repo (or connects an existing one) and pushes. If GitHub has newer commits it pulls them in safely – it never force-pushes. |
| **`pushpilot scan`** | Scans staged files for secrets. Exit code 1 if it finds one, so it can be used in scripts. |
| **`--dry-run`** | Shows every command without running anything. |

## Install

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/PythonHacker199/pushpilot.git
cd pushpilot
npm link          # makes the `pushpilot` command available everywhere
```

Or run it without installing: `node bin/pushpilot.js <command>`.

PushPilot has **zero dependencies** – nothing else is downloaded.

## Use

```bash
pushpilot doctor      # what's missing?
pushpilot setup       # fix it, step by step
cd my-project
pushpilot push        # upload my project to GitHub
```

Try `pushpilot push --dry-run` first to see exactly what would happen.

## Safety promises

1. **Never handles your password or token.** Sign-in goes through the official GitHub CLI in your browser; the key is stored in your system's credential store.
2. **Asks before every change** and shows the exact command. Risky changes (editing PATH, making a repo public, committing a flagged secret) need you to type a word, not just press Enter.
3. **No shell.** Commands are started directly, so your commit messages and file names can't run other commands.
4. **Blocks secrets** (AWS, GitHub, Google, Slack, Stripe, OpenAI, Anthropic, npm tokens, private keys, `.env` files…) and never prints them in full.
5. **Never force-pushes.**
6. **Private repos by default.**
7. **No telemetry.** PushPilot only talks to the internet through `git` and `gh` when you approve a step.
8. **Reversible PATH changes** – the old value is backed up to `~/.pushpilot/` first.

See [SECURITY.md](SECURITY.md) for details and limits.

### False alarms

If the scanner flags something that is not a real secret (a test value, a documentation example),
add the comment `pushpilot:allow` on that line.

## Development

```bash
npm test          # unit + end-to-end tests (uses temp folders, no network)
```

How it is built, the decision log and the roadmap are in [docs/NOTES.md](docs/NOTES.md).

## License

[MIT](LICENSE) © 2026 Suprabha Ghosh
