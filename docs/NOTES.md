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
| 2 | **Ask before every change.** | Every change is a `Step` run by the core engine (`packages/core/src/engine.ts`): preview → approval by risk level (high risk = type a word, even with `--yes`) → re-check the repo hasn't changed since the preview → run. `--dry-run` only previews. |
| 3 | **Never run commands through a shell.** | `spawn(cmd, args, { shell: false })`. User text (commit messages, repo names) is passed as an argument, so it can't inject commands. |
| 4 | **Never commit secrets.** | Staged files are scanned before every commit. High-risk findings block the commit; the user can unstage the file and add it to `.gitignore`. |
| 5 | **Never print a secret in full.** | Findings are masked (`ghp_****`). |
| 6 | **Never force-push.** | No code path builds a `--force` push. Rejected pushes are explained and the safe fix (bring in GitHub's changes first, as `pushpilot sync` does) is offered instead. |
| 7 | **Private by default.** | New GitHub repos default to private; making one public needs an explicit choice. |
| 8 | **No telemetry, no network calls of its own.** | The only network traffic is what `git` and `gh` do when you approve a step. |
| 9 | **Zero runtime dependencies.** | Only Node.js built-ins, so there's nothing in the supply chain to compromise. |
| 10 | **Reversible system changes.** | Editing the Windows user PATH saves a backup of the old value in `~/.pushpilot/` first. |

## 3. Commands (v2 phase 2)

| Command | What it does |
|---|---|
| `pushpilot` (no command) | Inside a repo: overview (branch, in step with GitHub or not, changes, last save, the one next step). Outside: help. |
| `pushpilot status` | The same summary; `--json` for scripts and the future VS Code / desktop UIs. |
| `pushpilot init` | Create a repo (`git init -b main`) and offer a safe `.gitignore`. Refuses the home folder and drive roots. |
| `pushpilot stage` | Pick files to stage (all / pick / show changes first). Resolved conflict files can be staged; files that still have conflict markers can't. |
| `pushpilot save` (`commit`) | Stage if needed → secret scan → commit with a locally suggested Conventional Commit message. If the type is unclear (only edits to source), it asks fix / feat / refactor / chore. Finishes an interrupted merge. |
| `pushpilot pull` | Fetch and bring in GitHub's changes, no push. |
| `pushpilot sync` | Fetch → fast-forward, or merge (default) / rebase → push → check you're in step. Stops on conflicts and explains how to finish or back out. Refuses while tracked changes are unsaved. |
| `pushpilot history` (`log`) | Commit list and graph. `-n` sets how many. |
| `pushpilot diff` | Changes, working tree or `--staged`, with secrets masked. |
| `pushpilot branch` | `list`, `new <name>`, `switch [name]`, `delete <name>`. |
| `pushpilot doctor` | Read-only health check: Git, PATH, identity, default branch, GitHub login, current repo and remote. Shows how to fix each problem. |
| `pushpilot setup` | Guided first-time setup: install Git, fix PATH, name/email (offers the private GitHub *noreply* email), defaults, editor, GitHub login. |
| `pushpilot push` | Guided commit and push: init, `.gitignore`, pick files, secret scan, commit, create or connect the GitHub repo, push. |
| `pushpilot scan` | Run only the secret scan on staged files. Read-only. |
| `--dry-run` | Show every command without running anything. |
| `--yes` | Skip confirmations for normal steps (still never skips the secret scan, never force-pushes). |
| `--json` | Machine-readable output for `status`, `history`, `diff`, `branch list`, `doctor`, `scan`. Messages go to stderr so stdout is pure JSON. |

## 4. How it's built

- **Node.js ≥ 20, TypeScript (strict, ESM), zero runtime dependencies.** npm workspaces; TypeScript is a dev dependency only. Tests run the `.ts` sources directly (Node type stripping, `--conditions=source`); `npm run build` compiles to `dist/`.
- **`packages/core` (`@pushpilot/core`) – no UI code:**
  - `types.ts`: `Step`, `Plan`, `Outcome`, `Finding`, `Check`, and the `Interaction` interface every UI implements.
  - `engine.ts`: runs plans – preview, approval by risk (low / medium / high), stale-plan check, backups, stop on failure.
  - `exec/run.ts`: the only place programs are started (`shell: false`); `exec/fingerprint.ts`: repo-state hash.
  - `git/queries.ts`, `git/helpers.ts`: Git reads, URL/name/email validation, `.gitignore` helpers.
  - `safety/secrets.ts`: risky file names, secret patterns, masking, large-file check.
  - `platform/platform.ts`: OS detection, install plans, editors, Windows PATH fix.
  - `explain/push-errors.ts`: push failures in plain English.
  - `workflows/doctor.ts`, `setup.ts`, `push.ts`: the flows, built from steps.
  - `workflows/repo.ts` (summary + next step), `init.ts`, `stage.ts`, `save.ts` (commit-message suggestion), `sync.ts` (pull/sync), `branch.ts`, `inspect.ts` (diff, history).
- **`packages/cli` (`pushpilot`, alias `pp`):** `terminal.ts` (prompts, colours), `interaction.ts` (the terminal `Interaction`), `commands.ts`, `main.ts`, `bin.ts`.
- **`packages/vscode` (`pushpilot-vscode`):** the VS Code extension, bundled with esbuild (core included) into one `dist/extension.cjs`; the `.vsix` has no dependencies.
  - `interaction.ts`: the VS Code `Interaction`. Messages go to the PushPilot log, questions go through a `Prompter`, and approvals are modal dialogs that show the exact command.
  - `prompter.ts`: the real VS Code dialogs. Tests swap in a scripted one.
  - `state.ts`: the read-only snapshot. `views.ts`: the Repository, Changes and Branches views. `documents.ts`: read-only diff and history documents, with secrets masked.
  - `present.ts`: pure display helpers, unit-tested without VS Code. `extension.ts`: commands, status bar, refresh and the terminal runner.
- **Tests:**
  - `packages/core/test`: scanner, helpers, engine contract.
  - `packages/cli/test`: end-to-end runs of the real CLI against temp repos, with a local bare repo standing in for GitHub.
  - `packages/vscode/test`: the display helpers.
  - `packages/vscode/test-e2e`: the extension running inside a real VS Code (`npm run test:vscode`). It uses the installed VS Code with a throwaway profile and no download.

### Decisions log

| Date | Decision | Why |
|---|---|---|
| 7 Dec 2026 | Node.js, not Go/Python | JavaScript is familiar; Node is on most dev machines; `npx pushpilot` works with no install. A single-file binary can come later (Node SEA). |
| 7 Dec 2026 | Zero dependencies | Fewer things to audit, no supply-chain risk. This is a security tool, so that matters. |
| 7 Dec 2026 | GitHub CLI for login | It's GitHub's own tool, uses the browser, and stores the token in the OS keychain. We never touch it. |
| 7 Dec 2026 | Private repos by default | A beginner's first push is more likely to leak something than to need to be public. |
| 7 Dec 2026 | Block (not just warn) on high-risk secrets | A warning gets clicked through; a leaked key can't be un-leaked. |
| 7 Dec 2026 | PowerShell `[Environment]::SetEnvironmentVariable` for PATH, not `setx` | `setx` silently cuts PATH at 1024 characters. |
| 7 Dec 2026 | v2: TypeScript core shared by CLI, VS Code and desktop (not a Python core) | One language for the core and all interfaces; the VS Code extension can import the core directly; the v0.1 code and tests carried over. See ARCHITECTURE-V2.md §4.1. |
| 7 Dec 2026 | The core never prints or prompts | It calls an `Interaction` interface. Each UI implements it, so the safety rules live in one place and every UI gets them. |
| 7 Dec 2026 | Re-check the repo right before running an approved plan | If files changed between preview and approval, the plan is refused and shown again, so nothing runs on a state the user didn't see. |
| 7 Dec 2026 | Commit message suggested locally, from file names and change types | No AI service, no network, nothing leaves the machine. When it can't tell fix from feat, it asks instead of guessing. |
| 7 Dec 2026 | `sync` merges by default; rebase is an option | A merge never rewrites the user's commits, and backing out (`git merge --abort`) is simpler to explain than a half-done rebase. |
| 7 Dec 2026 | `fetch` needs approval (medium risk) | It contacts the network, and the contract is "nothing goes over the network without a yes". `--yes` approves it. |
| 7 Dec 2026 | Push the current branch as `HEAD:<its upstream>` | Pushes exactly the branch the user is on, to exactly where it tracks, never `--all` and never `--force`. |
| 7 Dec 2026 | Deleting an unmerged branch needs the branch name typed | That's the one branch delete that loses work. Merged branches only need a yes. |
| 7 Dec 2026 | Unrelated histories need the word "merge" typed | Joining two separate histories is almost always a mistake (wrong remote); make the user stop and read. |
| 7 Dec 2026 | `diff` and `history` mask secrets too, and ignore external diff tools | Output may be pasted into chats or issues; `--no-ext-diff` stops a configured diff tool from running. |
| 8 Dec 2026 | VS Code signs in with the GitHub CLI too, not VS Code's GitHub account | VS Code's account API would hand the extension a token and need its own API calls. With `gh auth login --web` in a VS Code terminal, safety rule 1 stays true in every interface. Changes ARCHITECTURE-V2 §4.3. |
| 8 Dec 2026 | Interactive programs run in a VS Code terminal (`Interaction.runInteractive`) | The extension host has no terminal. The engine still shows and approves the step; the interface only hosts the program, still without a shell. |
| 8 Dec 2026 | Bundle the extension with esbuild (dev only) | One CommonJS file with the core inside: no `node_modules` in the `.vsix`, nothing to resolve at runtime. |
| 8 Dec 2026 | Extension tests run on the installed VS Code, not a downloaded copy | No ~150 MB download. A throwaway profile, extensions folder and Git config keep the user's setup untouched. Telemetry, updates, built-in Git and chat are off in the test profile. |
| 8 Dec 2026 | Sidebar refreshes use `GIT_OPTIONAL_LOCKS=0` and pause while a task runs | A background `git status` must never lock the index just as the user commits ("index.lock exists"). |
| 7 Dec 2026 | `pushpilot rpc` moved to its own step after phase 2 | The approval protocol over stdin/stdout deserves its own design and tests; the CLI commands didn't need to wait for it. |

## 5. Roadmap

**Phase 1: MVP (now)**
- [x] doctor, setup, push, scan
- [x] Secret scanner + masking
- [x] Dry-run mode
- [ ] Try it end-to-end on a fresh Windows user account
- [ ] Try it on macOS and Linux

**Phase 2: daily use**
- [x] `pushpilot sync` / `pull`: pull safely, explain conflicts in plain English
- [x] `pushpilot status` and the bare-command overview, with the next step
- [x] `save` with a suggested commit message; `stage`, `init`, `history`, `diff`
- [x] Branch helper: create, switch, delete
- [x] `--json`
- [ ] `pushpilot rpc` (JSON-RPC over stdin/stdout for VS Code and desktop)
- [ ] `pushpilot undo`: undo the last commit (not yet pushed) safely
- [ ] Open a pull request with `gh pr create` (moved to v2 phase 5)
- [ ] Per-project `.pushpilot.json` (extra ignore rules, allowed false positives)
- [ ] Install as a Git pre-commit hook so the scan runs even without PushPilot

**Phase 3: reach**
- [ ] Publish to npm (`npx pushpilot`)
- [ ] Standalone binaries for Windows/macOS/Linux (Node SEA) so beginners don't need Node
- [x] VS Code extension that calls the same core (private `.vsix`; Marketplace later)
- [ ] Hindi/Hinglish messages option
- [ ] SSH key setup as an alternative to HTTPS

## 6. Risks and open questions

- **False positives in the secret scanner** will annoy users. Keep high-risk rules strict (exact token formats); generic "password = …" is only a warning.
- **The scanner can't catch everything** (custom secret formats, secrets in images). Say so honestly in the README.
- **Installing Git needs admin rights** on some machines; winget may prompt. Linux installs need `sudo`, so we print the command instead of running it.
- **PATH changes only apply to new terminals.** Always tell the user to reopen the terminal.
- **Name "PushPilot"** may already be taken on npm. Check before publishing.

## 7. Ideas parking lot

- ~~Detect large files (> 50 MB) before push and suggest Git LFS.~~ Done in v2 phase 1: warn above 50 MB, block above 100 MB.
- Warn when committing `node_modules/`, `venv/`, build folders.
- "Explain this error" mode for common Git errors.
- A club workshop: "Your first push in 5 minutes with PushPilot".

## 8. Dev log

- **7 Dec 2026:** Idea, safety contract and architecture written. MVP scaffolded: doctor, setup, push, scan, secret scanner, tests.
- **7 Dec 2026:** v0.1 pushed to a private GitHub repo. v2 blueprint (CLI + desktop + VS Code on one shared core) audited. See [ARCHITECTURE-V2.md](ARCHITECTURE-V2.md) for the audit, gap analysis and migration plan. Open decision: core language (TypeScript vs Python).
- **7 Dec 2026:** Decision: **TypeScript core**. v2 phase 1 done: npm workspaces with `packages/core` and `packages/cli`; every change now runs through the plan/step engine (risk levels, stale-plan check, backups); large-file check added; old `src/`, `bin/`, `test/` removed. 51 tests pass (the 39 v0.1 tests ported, plus 12 engine tests); typecheck and build clean; secret self-scan clean. Committed as 597821a and pushed (private repo).
- **7 Dec 2026:** v2 phase 2 (CLI v2): overview, `status`, `init`, `stage`, `save` (local commit-message suggestion), `pull`, `sync` (fast-forward / merge / rebase, conflicts explained, unrelated histories guarded), `history`, `diff` (secrets masked), `branch`, `--json`. 78 tests pass, including end-to-end runs for diverged and conflict `sync` against a local bare "GitHub". Typecheck and build clean; secret self-scan clean. `pushpilot rpc` is the next slice. Committed as 35156f0 and pushed.
- **8 Dec 2026:** v2 phase 3, the VS Code extension (`packages/vscode`).
  - Built: a sidebar (Repository with the next step, Changes with the suggested commit, Branches), a status-bar branch, 19 commands, modal approvals that show the exact command, high-risk steps that need a typed word, read-only diff and history documents with secrets masked, and sign-in through `gh` in a VS Code terminal.
  - Core additions: `Interaction.runInteractive`, `previewCommitMessage`, and the exported `signInStep`.
  - Tests: 85 unit, engine and CLI tests, plus 10 extension tests inside a real VS Code (save, declined approval, sync, the conflict cycle, branch delete with a typed name, masking, history, terminal).
  - Package: a private `.vsix` of 33 KB. Secret self-scan clean. Not committed yet.
