# PushPilot – project notes

Working notes for this project: the idea, the rules it must never break, how it is built, and what comes next. Update this file as decisions change.

_Started: 7 Dec 2026_

## 1. The idea

Beginners get stuck before they ever write code: Git isn't installed or isn't on PATH, `git push` asks for a password GitHub no longer accepts, they don't know what `origin` is, and sooner or later someone pushes their `.env` file with real API keys.

**PushPilot** is a command-line helper that:

1. **Sets up Git** on Windows, macOS or Linux: installs it if missing, fixes PATH, sets name/email, default branch, line endings and the editor (VS Code, Cursor, JetBrains, Notepad++, Vim, Nano…).
2. **Connects to GitHub the official way** (GitHub CLI browser login). PushPilot itself never sees a password or token.
3. **Pushes for you, step by step**: init, `.gitignore`, choose files, commit, create the GitHub repo, push. Before **every** change it shows the exact Git command and asks "Run this?".
4. **Stops leaks before they happen**: scans what you're about to commit for API keys, private keys and `.env` files, and blocks the commit if it finds one.

Target users: students and first-time developers (like 1st-year club members) who know a bit of code but not Git.

## 2. Rules PushPilot must never break (the safety contract)

| # | Rule | How it's enforced |
|---|------|-------------------|
| 1 | **Never handle credentials.** No passwords, no tokens typed into PushPilot. | Login is delegated to `gh auth login --web` (browser device flow) and Git's own credential helper. PushPilot only checks *whether* you're logged in. |
| 2 | **Ask before every change.** | All write actions go through one function (`step()` in `src/run.js`) that prints the exact command and asks for confirmation. `--dry-run` only prints. |
| 3 | **Never run commands through a shell.** | `spawn(cmd, args, { shell: false })`. User text (commit messages, repo names) is passed as an argument, so it can't inject commands. |
| 4 | **Never commit secrets.** | Staged files are scanned before every commit. High-risk findings block the commit; the user can unstage the file and add it to `.gitignore`. |
| 5 | **Never print a secret in full.** | Findings are masked (`ghp_****`). |
| 6 | **Never force-push.** | Rejected pushes are explained and the safe fix (`git pull --rebase`) is offered instead. |
| 7 | **Private by default.** | New GitHub repos default to private; making one public needs an explicit choice. |
| 8 | **No telemetry, no network calls of its own.** | The only network traffic is what `git` and `gh` do when you approve a step. |
| 9 | **Zero runtime dependencies.** | Only Node.js built-ins, so there's nothing in the supply chain to compromise. |
| 10 | **Reversible system changes.** | Editing the Windows user PATH saves a backup of the old value in `~/.pushpilot/` first. |

## 3. Commands (v0.1)

| Command | What it does |
|---|---|
| `pushpilot doctor` | Read-only health check: Git, PATH, identity, default branch, GitHub login, current repo and remote. Shows how to fix each problem. |
| `pushpilot setup` | Guided first-time setup: install Git, fix PATH, name/email (offers the private GitHub *noreply* email), defaults, editor, GitHub login. |
| `pushpilot push` | Guided commit and push: init, `.gitignore`, pick files, secret scan, commit, create or connect the GitHub repo, push. |
| `pushpilot scan` | Run only the secret scan on staged files. Read-only. |
| `--dry-run` | Show every command without running anything. |
| `--yes` | Skip confirmations for normal steps (still never skips the secret scan, never force-pushes). |

## 4. How it's built

- **Node.js ≥ 20, plain JavaScript (ESM), zero dependencies.** Uses `node:child_process`, `node:readline/promises`, `node:util` (`parseArgs`), `node:test`.
- `bin/pushpilot.js`: entry point.
- `src/cli.js`: parses arguments, picks the command.
- `src/ui.js`: prompts (ask, confirm, choose) and colours (respects `NO_COLOR`).
- `src/run.js`: the only place commands are executed; `run()` for read-only checks, `step()` for changes (confirm and dry-run live here).
- `src/secrets.js`: risky file names and secret patterns, masking.
- `src/git.js`: small helpers around Git (is it a repo, current branch, remote…).
- `src/platform.js`: OS detection, install commands, editor list, Windows PATH fix.
- `src/commands/doctor.js`, `setup.js`, `push.js`, `scan.js`: the flows.
- `test/`: unit tests for the scanner and helpers, plus an integration test that runs real Git in a temp folder.

### Decisions log

| Date | Decision | Why |
|---|---|---|
| 7 Dec 2026 | Node.js, not Go/Python | JavaScript is familiar; Node is on most dev machines; `npx pushpilot` works with no install. A single-file binary can come later (Node SEA). |
| 7 Dec 2026 | Zero dependencies | Fewer things to audit, no supply-chain risk. This is a security tool, so that matters. |
| 7 Dec 2026 | GitHub CLI for login | It's GitHub's own tool, uses the browser, and stores the token in the OS keychain. We never touch it. |
| 7 Dec 2026 | Private repos by default | A beginner's first push is more likely to leak something than to need to be public. |
| 7 Dec 2026 | Block (not just warn) on high-risk secrets | A warning gets clicked through; a leaked key can't be un-leaked. |
| 7 Dec 2026 | PowerShell `[Environment]::SetEnvironmentVariable` for PATH, not `setx` | `setx` silently cuts PATH at 1024 characters. |

## 5. Roadmap

**Phase 1: MVP (now)**
- [x] doctor, setup, push, scan
- [x] Secret scanner + masking
- [x] Dry-run mode
- [ ] Try it end-to-end on a fresh Windows user account
- [ ] Try it on macOS and Linux

**Phase 2: daily use**
- [ ] `pushpilot sync`: pull safely, explain conflicts in plain English
- [ ] `pushpilot undo`: undo the last commit (not yet pushed) safely
- [ ] `pushpilot status`: `git status` explained in plain English
- [ ] Branch helper: create a branch, open a pull request with `gh pr create`
- [ ] Per-project `.pushpilot.json` (extra ignore rules, allowed false positives)
- [ ] Install as a Git pre-commit hook so the scan runs even without PushPilot

**Phase 3: reach**
- [ ] Publish to npm (`npx pushpilot`)
- [ ] Standalone binaries for Windows/macOS/Linux (Node SEA) so beginners don't need Node
- [ ] VS Code extension that calls the same core
- [ ] Hindi/Hinglish messages option
- [ ] SSH key setup as an alternative to HTTPS

## 6. Risks and open questions

- **False positives in the secret scanner** will annoy users. Keep high-risk rules strict (exact token formats); generic "password = …" is only a warning.
- **The scanner can't catch everything** (custom secret formats, secrets in images). Say so honestly in the README.
- **Installing Git needs admin rights** on some machines; winget may prompt. Linux installs need `sudo`, so we print the command instead of running it.
- **PATH changes only apply to new terminals.** Always tell the user to reopen the terminal.
- **Name "PushPilot"** may already be taken on npm. Check before publishing.

## 7. Ideas parking lot

- Detect large files (> 50 MB) before push and suggest Git LFS.
- Warn when committing `node_modules/`, `venv/`, build folders.
- "Explain this error" mode for common Git errors.
- A club workshop: "Your first push in 5 minutes with PushPilot".

## 8. Dev log

- **7 Dec 2026:** Idea, safety contract and architecture written. MVP scaffolded: doctor, setup, push, scan, secret scanner, tests.
