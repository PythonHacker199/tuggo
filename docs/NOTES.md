# Tuggo – project notes

Working notes for this project: the idea, the rules it must never break, how it is built, and what comes next. Update this file as decisions change.

_Started: 7 Dec 2026_

## 1. The idea

Beginners get stuck before they ever write code: Git isn't installed or isn't on PATH, `git push` asks for a password GitHub no longer accepts, they don't know what `origin` is, and sooner or later someone pushes their `.env` file with real API keys.

**Tuggo** is a command-line helper that:

1. **Sets up Git** on Windows, macOS or Linux: installs it if missing, fixes PATH, sets name/email, default branch, line endings and the editor (VS Code, Cursor, JetBrains, Notepad++, Vim, Nano…).
2. **Connects to GitHub the official way** (GitHub CLI browser login). Tuggo itself never sees a password or token.
3. **Pushes for you, step by step**: init, `.gitignore`, choose files, commit, create the GitHub repo, push. Before **every** change it shows the exact Git command and asks "Run this?".
4. **Stops leaks before they happen**: scans what you're about to commit for API keys, private keys and `.env` files, and blocks the commit if it finds one.

Target users: students and first-time developers (like 1st-year club members) who know a bit of code but not Git.

## 2. Rules Tuggo must never break (the safety contract)

| # | Rule | How it's enforced |
|---|------|-------------------|
| 1 | **Never handle credentials.** No passwords, no tokens typed into Tuggo. | Login is delegated to `gh auth login --web` (browser device flow) and Git's own credential helper. Tuggo only checks *whether* you're logged in. |
| 2 | **Ask before every change.** | Every change is a `Step` run by the core engine (`packages/core/src/engine.ts`): preview → approval by risk level (high risk = type a word, even with `--yes`) → re-check the repo hasn't changed since the preview → run. `--dry-run` only previews. |
| 3 | **Never run commands through a shell.** | `spawn(cmd, args, { shell: false })`. User text (commit messages, repo names) is passed as an argument, so it can't inject commands. |
| 4 | **Never commit secrets.** | Staged files are scanned before every commit. High-risk findings block the commit; the user can unstage the file and add it to `.gitignore`. |
| 5 | **Never print a secret in full.** | Findings are masked (`ghp_****`). |
| 6 | **Never force-push.** | No code path builds a `--force` push. Rejected pushes are explained and the safe fix (bring in GitHub's changes first, as `tuggo sync` does) is offered instead. |
| 7 | **Private by default.** | New GitHub repos default to private; making one public needs an explicit choice. |
| 8 | **No telemetry, no network calls of its own.** | The only network traffic is what `git` and `gh` do when you approve a step. |
| 9 | **Zero runtime dependencies.** | Only Node.js built-ins, so there's nothing in the supply chain to compromise. |
| 10 | **Reversible system changes.** | Editing the Windows user PATH saves a backup of the old value in `~/.tuggo/` first. |

## 3. Commands (v2 phase 2)

| Command | What it does |
|---|---|
| `tuggo` (no command) | Inside a repo: overview (branch, in step with GitHub or not, changes, last save, the one next step). Outside: help. |
| `tuggo status` | The same summary; `--json` for scripts and the future VS Code / desktop UIs. |
| `tuggo init` | Create a repo (`git init -b main`) and offer a safe `.gitignore`. Refuses the home folder and drive roots. |
| `tuggo stage` | Pick files to stage (all / pick / show changes first). Resolved conflict files can be staged; files that still have conflict markers can't. |
| `tuggo save` (`commit`) | Stage if needed → secret scan → commit with a locally suggested Conventional Commit message. If the type is unclear (only edits to source), it asks fix / feat / refactor / chore. Finishes an interrupted merge. |
| `tuggo pull` | Fetch and bring in GitHub's changes, no push. |
| `tuggo sync` | Fetch → fast-forward, or merge (default) / rebase → push → check you're in step. Stops on conflicts and explains how to finish or back out. Refuses while tracked changes are unsaved. |
| `tuggo history` (`log`) | Commit list and graph. `-n` sets how many. |
| `tuggo diff` | Changes, working tree or `--staged`, with secrets masked. |
| `tuggo branch` | `list`, `new <name>`, `switch [name]`, `delete <name>`. |
| `tuggo doctor` | Read-only health check: Git, PATH, identity, default branch, GitHub login, current repo and remote. Shows how to fix each problem. |
| `tuggo setup` | Guided first-time setup: install Git, fix PATH, name/email (offers the private GitHub *noreply* email), defaults, editor, GitHub login. |
| `tuggo push` | Guided commit and push: init, `.gitignore`, pick files, secret scan, commit, create or connect the GitHub repo, push. |
| `tuggo scan` | Run only the secret scan on staged files. Read-only. |
| `--dry-run` | Show every command without running anything. |
| `--yes` | Skip confirmations for normal steps (still never skips the secret scan, never force-pushes). |
| `--json` | Machine-readable output for `status`, `history`, `diff`, `branch list`, `doctor`, `scan`. Messages go to stderr so stdout is pure JSON. |

## 4. How it's built

- **Node.js ≥ 20, TypeScript (strict, ESM), zero runtime dependencies.** npm workspaces; TypeScript is a dev dependency only. Tests run the `.ts` sources directly (Node type stripping, `--conditions=source`); `npm run build` compiles to `dist/`.
- **`packages/core` (`@tuggo/core`) – no UI code:**
  - `types.ts`: `Step`, `Plan`, `Outcome`, `Finding`, `Check`, and the `Interaction` interface every UI implements.
  - `engine.ts`: runs plans – preview, approval by risk (low / medium / high), stale-plan check, backups, stop on failure.
  - `exec/run.ts`: the only place programs are started (`shell: false`); `exec/fingerprint.ts`: repo-state hash.
  - `git/queries.ts`, `git/helpers.ts`: Git reads, URL/name/email validation, `.gitignore` helpers.
  - `safety/secrets.ts`: risky file names, secret patterns, masking, large-file check.
  - `platform/platform.ts`: OS detection, install plans, editors, Windows PATH fix.
  - `explain/push-errors.ts`: push failures in plain English.
  - `workflows/doctor.ts`, `setup.ts`, `push.ts`: the flows, built from steps.
  - `workflows/repo.ts` (summary + next step), `init.ts`, `stage.ts`, `save.ts` (commit-message suggestion), `sync.ts` (pull/sync), `branch.ts`, `inspect.ts` (diff, history).
- **`packages/cli` (`tuggo`):** `terminal.ts` (prompts, colours), `interaction.ts` (the terminal `Interaction`), `commands.ts`, `main.ts`, `bin.ts`.
- **`packages/vscode` (`tuggo-vscode`):** the VS Code extension, bundled with esbuild (core included) into one `dist/extension.cjs`; the `.vsix` has no dependencies.
  - `interaction.ts`: the VS Code `Interaction`. Messages go to the Tuggo log, questions go through a `Prompter`, and approvals are modal dialogs that show the exact command.
  - `prompter.ts`: the real VS Code dialogs. Tests swap in a scripted one.
  - `state.ts`: the read-only snapshot. `views.ts`: the Repository, Changes and Branches views. `documents.ts`: read-only diff and history documents, with secrets masked.
  - `present.ts`: pure display helpers, unit-tested without VS Code. `extension.ts`: commands, status bar, refresh and the terminal runner.
- **`packages/desktop` (`tuggo-desktop`):** the Electron app, bundled with esbuild (`dist/app.mjs`, `dist/preload.cjs`, `dist/renderer/`).
  - `protocol.ts`: every message between window and main process (actions, prompts, answers, snapshots) and the answer validator.
  - `controller.ts`: no Electron. Holds the open folder, runs workflows, and turns `Interaction` calls into prompts. Unit-tested with scripted answers.
  - `main.ts`: the locked-down window (sandbox, context isolation, no Node, CSP, no network, no navigation), checked IPC, file watching, and the console runner (`terminal.ts`).
  - `preload.ts`: exposes only `window.tuggo`. `renderer/`: the page, built from text nodes only (no `innerHTML`).
  - `smoke.ts`: drives the real window in a test (`npm run test:desktop`); not part of the app.
- **Tests:**
  - `packages/core/test`: scanner, helpers, engine contract.
  - `packages/cli/test`: end-to-end runs of the real CLI against temp repos, with a local bare repo standing in for GitHub.
  - `packages/vscode/test`: the display helpers.
  - `packages/vscode/test-e2e`: the extension running inside a real VS Code (`npm run test:vscode`). It uses the installed VS Code with a throwaway profile and no download.
  - `packages/desktop/test`: the controller and protocol against a temp repo. `npm run test:desktop` clicks through the real Electron window.

### Decisions log

| Date | Decision | Why |
|---|---|---|
| 7 Dec 2026 | Node.js, not Go/Python | JavaScript is familiar; Node is on most dev machines; `npx tuggo` works with no install. A single-file binary can come later (Node SEA). |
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
| 8 Dec 2026 | Renamed PushPilot → **Tuggo** | Short, easy to say, and free on npm and the VS Code Marketplace (checked 8 Dec 2026); no similar GitHub project with 20+ stars. A tugboat guides ships safely into harbour. The CLI is `tuggo`; the `pp` alias was dropped. The old `pushpilot:allow` marker still works. |
| 8 Dec 2026 | GitHub repo renamed to `tuggo`, still private | GitHub redirects the old URL. The VS Code manifest has no `repository` field while the repo is private. |
| 8 Dec 2026 | Desktop: Electron instead of Tauri + React | Rust is not installed and everything else is TypeScript. Electron runs the core directly in its main process, so no sidecar and no `tuggo rpc` are needed. Electron is a dev dependency only. |
| 8 Dec 2026 | Desktop UI in plain TypeScript, no framework | Keeps zero runtime dependencies; every element is built from text nodes, so file names and commit messages can't inject markup. |
| 8 Dec 2026 | Desktop window locked down | Sandbox, context isolation, no Node.js, strict CSP, network requests cancelled, navigation and pop-ups blocked, permissions denied. IPC only from our own page, with validated arguments and answers. |
| 8 Dec 2026 | Fix "running scripts is disabled" from inside Tuggo | Windows PowerShell's default policy (Restricted) blocks npm's `tuggo.ps1`, so a fresh install fails before Tuggo runs. `doctor` now reports it; `setup` offers `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` as a high-risk step with a typed "yes", and explains `tuggo.cmd` when declined or locked by Group Policy. The check clears the Process scope inside its own child process so an inherited Bypass can't hide the real setting. Standalone binaries (no `.ps1` launcher) would remove the problem for good. |
| 9 Dec 2026 | Desktop app on hold | Beginners reach Tuggo through the terminal and VS Code first; make those flawless before shipping a third interface. The installer work stays in the repo. |
| 9 Dec 2026 | Setup and the extension re-read the saved PATH | Installers (winget, Git, GitHub CLI) save their folder in the Machine/User PATH, but programs already running keep the old PATH – the classic "gh is not recognized" right after installing. Setup now uses those folders at once (and never re-installs what is there), doctor says "close and reopen this window" instead of "not installed", and the VS Code extension gives new terminals the missing folders (environment variable collection, not persistent). Only folders already in the saved PATH are used, so it is exactly what a restart would do. |
| 9 Dec 2026 | The VS Code extension checks PowerShell's execution policy | Most VS Code users on Windows type in a PowerShell terminal, where npm's `.ps1` launchers (tuggo, npm itself) are blocked by default. The extension now offers the same approved fix as `tuggo setup`; activates on start-up so it works in every folder. |
| 10 Dec 2026 | The npm CLI is one bundled file, published as `@tuggo/cli` | `@tuggo/core` isn't on npm, so the CLI bundles it (esbuild, not minified, so anyone can read it): the package is 4 files and installs with zero dependencies. npm refused the unscoped name `tuggo` (too similar to `turbo`), so it lives in the `tuggo` organisation; the command stays `tuggo`. |
| 9 Dec 2026 | Package the desktop app with `electron-builder` (NSIS, per-user, no admin) | The standard Electron packager; one config for Windows, macOS and Linux. Dev dependency only. It uses Electron's checksummed download (already cached by `npm install`), so the extra `default_app.asar` is cleaned out. No auto-update and no blockmap, so the app never phones home. |
| 9 Dec 2026 | Serve the window from `tuggo://app/` instead of `file://` | Electron's security checklist: a `file://` page could read any file, the private scheme reaches only the renderer folder (path checks are unit-tested). It also lets the `GrantFileProtocolExtraPrivileges` fuse stay off – with it off, `file://` can't read inside `app.asar` at all. |
| 9 Dec 2026 | Electron fuses on in the packaged app | `RunAsNode`, `NODE_OPTIONS` and `--inspect` off; only load from an integrity-checked `app.asar`; cookie encryption on. Stops another program from turning the signed-in app into a general-purpose Node.js. |
| 9 Dec 2026 | Icons made by our own script (`scripts/icons.ts`) | Edge/Chrome draws the SVG once at 1024 px; resizing and the ICO/ICNS containers are ~200 lines of plain Node.js – no image library. |
| 9 Dec 2026 | macOS/Linux sign-in opens a terminal, then asks "did it finish?" | `osascript … do script` and most Linux terminals return at once, so the app can't wait for the exit code. The core still checks the result itself (e.g. `gh auth status`). Same word allow-list as Windows. |
| 8 Dec 2026 | Desktop sign-in opens a console window via `cmd /c start`, behind an allow-list | An Electron app has no terminal. `start` is the reliable way to give `gh auth login --web` its own console; every word must match `[A-Za-z0-9@+=:,./_-]+`, so nothing can reach cmd as an operator. |
| 7 Dec 2026 | `tuggo rpc` moved to its own step after phase 2 | The approval protocol over stdin/stdout deserves its own design and tests; the CLI commands didn't need to wait for it. |

## 5. Roadmap

**Phase 1: MVP (now)**
- [x] doctor, setup, push, scan
- [x] Secret scanner + masking
- [x] Dry-run mode
- [ ] Try it end-to-end on a fresh Windows user account
- [ ] Try it on macOS and Linux

**Phase 2: daily use**
- [x] `tuggo sync` / `pull`: pull safely, explain conflicts in plain English
- [x] `tuggo status` and the bare-command overview, with the next step
- [x] `save` with a suggested commit message; `stage`, `init`, `history`, `diff`
- [x] Branch helper: create, switch, delete
- [x] `--json`
- [ ] `tuggo rpc` (JSON-RPC over stdin/stdout) – no longer needed by VS Code or the desktop app, which both import the core; keep only if another client needs it
- [ ] `tuggo undo`: undo the last commit (not yet pushed) safely
- [ ] Open a pull request with `gh pr create` (moved to v2 phase 5)
- [ ] Per-project `.tuggo.json` (extra ignore rules, allowed false positives)
- [ ] Install as a Git pre-commit hook so the scan runs even without Tuggo

**Phase 3: reach**
- [x] Publish to npm – live since 10 Dec 2026 as [`@tuggo/cli`](https://www.npmjs.com/package/@tuggo/cli) 0.2.0 (`npm install -g @tuggo/cli`; the command is `tuggo`)
- [ ] Standalone binaries for Windows/macOS/Linux (Node SEA) so beginners don't need Node
- [x] VS Code extension that calls the same core
- [x] Publish it to the VS Code Marketplace – live since 9 Dec 2026 as [`tuggo.tuggo-vscode`](https://marketplace.visualstudio.com/items?itemName=tuggo.tuggo-vscode) 0.4.1 (preview)

**Phase 4: desktop app** – *on hold since 9 Dec 2026; focus is the CLI and the VS Code extension*
- [x] Electron app: overview, changes + masked diff, history (list and graph), branches, Ctrl+K palette, activity log
- [x] Approval, typed-confirmation, pick and input dialogs over a checked IPC protocol
- [x] Windows installer (`electron-builder`, NSIS, per-user) with hardened Electron fuses and `npm run test:package`
- [ ] Try the installer on a clean machine (Windows Sandbox or a second PC) – needs a person
- [ ] Code-sign the installer (needs a certificate) so SmartScreen stops warning
- [x] macOS/Linux: open sign-in and installers in Terminal / a Linux terminal
- [ ] Build and try the `.dmg` and `.AppImage` on a Mac and a Linux PC
- [x] App icon in `.ico`/`.icns`/PNG formats (`npm run icons -w tuggo-desktop`)
- [ ] Hindi/Hinglish messages option
- [ ] SSH key setup as an alternative to HTTPS

## 6. Risks and open questions

- **False positives in the secret scanner** will annoy users. Keep high-risk rules strict (exact token formats); generic "password = …" is only a warning.
- **The scanner can't catch everything** (custom secret formats, secrets in images). Say so honestly in the README.
- **Installing Git needs admin rights** on some machines; winget may prompt. Linux installs need `sudo`, so we print the command instead of running it.
- **PATH changes only apply to new terminals.** Always tell the user to reopen the terminal.
- **Windows PowerShell blocks npm launchers by default** (`tuggo.ps1`, "running scripts is disabled"). The error comes from PowerShell before Tuggo starts, so Tuggo can only help once it runs: the README says to type `tuggo.cmd setup` first. PowerShell 7 (`pwsh`) keeps its own policy and defaults to RemoteSigned.
- **Unsigned installers.** Windows SmartScreen and macOS Gatekeeper warn about unsigned apps, which scares beginners. Signing needs a paid certificate (Windows) and an Apple Developer account (macOS).
- **Packaged hosts hide registry changes.** The Claude desktop app is an MSIX package, so a `Set-ExecutionPolicy -Scope CurrentUser` run from a shell inside it was written to the app's private copy of the registry: Tuggo's re-check passed there, but VS Code and normal terminals stayed blocked (found 10 Dec 2026). Run setup from a normal terminal; consider warning when Tuggo detects it runs inside a packaged app (`%LOCALAPPDATA%\Packages` paths, `WindowsApps` parent process).
- **Build-tool advisories.** `npm audit` reports advisories in `electron-builder`'s own dependencies (`tar`, `minimatch`, `glob`), used only at build time to unpack its own tools. Nothing from them ships in the app. Update `electron-builder` when a fixed release is out.
- **Name:** "Tuggo" is ours on the VS Code Marketplace (`tuggo.tuggo-vscode`) and on npm as the `tuggo` organisation (`@tuggo/cli`). npm blocks the unscoped name `tuggo` as too similar to `turbo`.

### Competition (checked 9 Dec 2026)

No single tool combines what Tuggo does (installs Git and GitHub CLI and fixes PATH and PowerShell, explains and asks before every command, scans for secrets before commit, never force-pushes, private by default, CLI + VS Code + desktop). The closest pieces:

| Tool | What it does | Gap compared with Tuggo |
|---|---|---|
| GitHub Desktop | Free GUI, the usual beginner pick; installs its own Git | No secret scan before commit, no GitHub CLI or terminal/PATH fixes, hides the commands instead of teaching them |
| GitKraken, Sourcetree, Fork, Sublime Merge | Visual Git clients | Built for people who already know Git; some are paid |
| GitLens (VS Code) | Rich history and blame inside VS Code | Visualises history; does not set up, explain or guard pushes |
| ggshield, Gitleaks, Betterleaks, Sonar Secrets CLI | Secret scanners as pre-commit/pre-push hooks | Scanning only; you set up the hooks yourself |
| GitHub push protection | Blocks known secret formats on github.com | Only after the push reaches GitHub, only high-confidence formats |
| Small projects (pushguard, Gitsy, GitPilot) | Pre-push checks or AI explanations | Early or tiny; GitPilot needs an AI API key |

Our edge: one safe path from "nothing installed" to "pushed", with every command shown and approved, in three interfaces on one tested core. Risk: GitHub Desktop is free, well known and good enough for many beginners – Tuggo must stay simpler for the terminal/VS Code crowd.

## 7. Ideas parking lot

- ~~Detect large files (> 50 MB) before push and suggest Git LFS.~~ Done in v2 phase 1: warn above 50 MB, block above 100 MB.
- Warn when committing `node_modules/`, `venv/`, build folders.
- "Explain this error" mode for common Git errors.
- A club workshop: "Your first push in 5 minutes with Tuggo".

## 8. Dev log

- **7 Dec 2026:** Idea, safety contract and architecture written. MVP scaffolded: doctor, setup, push, scan, secret scanner, tests.
- **7 Dec 2026:** v0.1 pushed to a private GitHub repo. v2 blueprint (CLI + desktop + VS Code on one shared core) audited. See [ARCHITECTURE-V2.md](ARCHITECTURE-V2.md) for the audit, gap analysis and migration plan. Open decision: core language (TypeScript vs Python).
- **7 Dec 2026:** Decision: **TypeScript core**. v2 phase 1 done: npm workspaces with `packages/core` and `packages/cli`; every change now runs through the plan/step engine (risk levels, stale-plan check, backups); large-file check added; old `src/`, `bin/`, `test/` removed. 51 tests pass (the 39 v0.1 tests ported, plus 12 engine tests); typecheck and build clean; secret self-scan clean. Committed as 597821a and pushed (private repo).
- **7 Dec 2026:** v2 phase 2 (CLI v2): overview, `status`, `init`, `stage`, `save` (local commit-message suggestion), `pull`, `sync` (fast-forward / merge / rebase, conflicts explained, unrelated histories guarded), `history`, `diff` (secrets masked), `branch`, `--json`. 78 tests pass, including end-to-end runs for diverged and conflict `sync` against a local bare "GitHub". Typecheck and build clean; secret self-scan clean. `tuggo rpc` is the next slice. Committed as 35156f0 and pushed.
- **8 Dec 2026:** v2 phase 3, the VS Code extension (`packages/vscode`).
  - Built: a sidebar (Repository with the next step, Changes with the suggested commit, Branches), a status-bar branch, 19 commands, modal approvals that show the exact command, high-risk steps that need a typed word, read-only diff and history documents with secrets masked, and sign-in through `gh` in a VS Code terminal.
  - Core additions: `Interaction.runInteractive`, `previewCommitMessage`, and the exported `signInStep`.
  - Tests: 85 unit, engine and CLI tests, plus 10 extension tests inside a real VS Code (save, declined approval, sync, the conflict cycle, branch delete with a typed name, masking, history, terminal).
  - Package: a private `.vsix` of 33 KB. Secret self-scan clean. Not committed yet.
- **8 Dec 2026:** Renamed to **Tuggo** (was PushPilot): packages `@tuggo/core`, `tuggo`, `tuggo-vscode`; commands `tuggo.*`; env vars `TUGGO_*`; backups in `~/.tuggo/`. New tugboat logo (`assets/logo.svg`, `assets/icon.png`). GitHub repo renamed to `PythonHacker199/tuggo` (still private). Marketplace publishing prepared (publisher `tuggo`, preview, icon) – the account steps are in [PUBLISHING.md](PUBLISHING.md).
- **8 Dec 2026:** v2 phase 4 started: the Electron desktop app (`packages/desktop`). 14 controller/protocol tests and a 17-check smoke test that clicks through the real window (security checks, overview, masked diff, create/switch branch through dialogs, declined delete, palette). Next: a Windows installer.
- **8 Dec 2026:** PowerShell fix. A fresh Windows PowerShell refused to run `tuggo` (Restricted execution policy blocks npm's `tuggo.ps1`). `tuggo doctor` now warns about it and `tuggo setup` offers to allow scripts for the current user (RemoteSigned, typed "yes"), with `tuggo.cmd` as the fallback. 7 new tests.
- **9 Dec 2026:** v2 phase 4, packaging. Windows installer (`npm run package:desktop` → `Tuggo-Setup-0.4.0-x64.exe`, per-user, unsigned), app icons for all three systems, the window now served from `tuggo://app/`, Electron fuses on, and `npm run test:package`, which checks the packaged app's contents and fuses and starts the real `Tuggo.exe` on a temp repo (23 checks). Sign-in on macOS/Linux opens Terminal or a Linux terminal. 5 new tests. Still open: a clean-machine try-out, code signing, and building on a Mac and a Linux PC.
- **9 Dec 2026:** Terminal fixes and desktop on hold. The VS Code extension (0.4.1) now offers the PowerShell "running scripts is disabled" fix and gives new terminals PATH folders saved after VS Code started; setup/doctor/sign-in work without an open folder. `tuggo setup` re-reads the saved PATH before and after installing Git/GitHub CLI and confirms each is on PATH for every new terminal; doctor explains "installed, but this window is older". 3 new unit tests, 1 new extension test. The desktop app is on hold. Competitors reviewed (section 6).
- **9 Dec 2026:** The VS Code extension is live on the Marketplace: `tuggo.tuggo-vscode` 0.4.1 (preview), uploaded through the Marketplace web page because Azure DevOps refused the personal Microsoft account (AADSTS50020). Checked: the public page loads and a clean `code --install-extension tuggo.tuggo-vscode` installs 0.4.1. PUBLISHING.md now has the browser-upload route.
- **10 Dec 2026:** The CLI is on npm as `@tuggo/cli` 0.2.0 (`npm install -g @tuggo/cli`). It is now one esbuild bundle (`packages/cli/scripts/build.ts`) with its own README and licence; npm rejected `tuggo` as too similar to `turbo`, so the package is scoped. Checked: a clean install from npm adds 1 package, and `tuggo --version` and `doctor` work. Found that the PowerShell fix applied from the Claude app's shell never reached the real registry (MSIX virtualisation) – see risks.
- **10 Dec 2026:** Demo GIF `assets/demo-save.gif` (30 s): `tuggo save` blocking a `.env` with a fake key, adding it to `.gitignore` and committing the rest; recorded from the real CLI (scripted answers, colours on) and rendered with Pillow in the brand colours. Shown at the top of the README. npm and the Marketplace need a public image URL, so it isn't on those pages yet.
