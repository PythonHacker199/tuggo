# Tuggo v2 – Audit, Gap Analysis and Migration Plan

_Written 7 Dec 2026 against commit `1c8f68b` (v0.1). Companion to [NOTES.md](NOTES.md)._

The v2 blueprint turns Tuggo into **one engine with three interfaces** (CLI, desktop app, VS Code
extension). This document checks that plan against the code that exists today, says where the plan
should change, and lists the work in order.

---

## 1. Summary

- **Keep the v1 code.** About 1,200 of its 2,266 lines (git helpers, secret scanner, process runner, platform/PATH logic, tests) are already "core" material.
- **The one real structural problem:** v1 mixes logic and terminal UI. Commands call `ask()`/`choose()` and `console.log` directly, and `runner.step()` both *plans* and *asks*. A desktop app or VS Code extension cannot reuse that. Fix: split it into a **core that returns plans** and **interfaces that show plans and collect approval**.
- **Change four things in the blueprint:**
  1. One language, not two (see §4.1 – the big decision).
  2. No local HTTP server; use JSON-RPC over stdin/stdout.
  3. Keep sign-in delegated to GitHub CLI and VS Code instead of building our own OAuth.
  4. No SQLite yet.
- **Order:** core → CLI v2 → VS Code → desktop. VS Code moves before desktop because it is smaller and reuses the core directly.

---

## 2. Codebase audit (v0.1)

| Module | Lines | What it does | Verdict |
|---|---|---|---|
| `src/run.js` | 151 | `run()` spawns programs with `shell:false`; `createRunner()` gives `check` (read-only), `step` (confirm, then run), `change` (confirm, then edit a file) | **Split.** `run()` → core as-is. `step`/`change` become *plan steps*, and approval moves to the interfaces. |
| `src/git.js` | 231 | Read-only git/gh queries + pure validators (URL, repo name, email, porcelain parser, .gitignore template) | **Keep → core**, unchanged. |
| `src/secrets.js` | 218 | Secret scanner: file-name rules, 13 content rules, masking, staged/working-tree scan | **Keep → core.** Move `printFindings` to the CLI. |
| `src/platform.js` | 178 | OS detection, install plans, Windows PATH (read/backup/update), editor detection | **Keep → core**; `ensureOnWindowsPath` becomes a plan. |
| `src/ui.js` | 198 | Prompts, colours, `parseSelection` | **CLI only.** |
| `src/cli.js` | 96 | Argument parsing, dispatch, error handling | **CLI only**; add `--json`. |
| `src/commands/doctor.js` | 94 | Health check | Logic → core (returns a check list); printing → CLI. |
| `src/commands/setup.js` | 232 | Install, PATH, identity, defaults, editor, gh login | Becomes a **workflow** (a sequence of plans). |
| `src/commands/push.js` | 452 | init → .gitignore → stage → scan → commit → remote → push, plus error explanations | Splits into the `init`, `stage`, `save`, `publish` and `push` workflows. Error explanations → core. |
| `src/commands/scan.js` | 39 | Staged-file scan | Thin core call. |
| `test/*` | 371 | 39 tests incl. end-to-end runs against temp repos and a local bare "remote" | **Keep.** This is exactly the blueprint's "test against real Git" rule. |

**Dependencies:** none (Node built-ins only). **Network:** only via `git`/`gh` after approval. **Telemetry:** none.

---

## 3. Gap analysis: blueprint vs today

### Commands

| Blueprint | Priority | Today | Gap |
|---|---|---|---|
| `pilot` (overview) | P0 | `doctor` is close | New: repo overview (branch, ahead/behind, changes, last commit) |
| `init` | P0 | inside `push` | Extract |
| `status` | P0 | parser exists | New command + plain-English output |
| `stage` | P0 | inside `push` | Extract; add "view diff" while choosing |
| `save` (smart commit) | P0 | commit inside `push`, no suggested message | **New:** local Conventional Commit suggestion (see §5.3) |
| `push` | P0 | ✅ full flow | Re-scope to push only; the full guided flow becomes `publish` (or stays `push` for beginners) |
| `pull` | P0 | only as push-rejection recovery | New |
| `sync` | P0 | – | **New flagship** (§5.4) |
| `history` | P0 | – | New (`git log` with graph, paged) |
| `diff` | P0 | – | New |
| `branch` | P0 | – | New: list / create / switch / delete (merged check) |
| `doctor`, `setup`, `scan` | – | ✅ | Not in the blueprint, but **keep them**: they are the beginner on-ramp and the safety story |
| `stash`, `merge`, `tag`, `clean` | P1 | – | Later |
| `rebase`, `cherry-pick` | P2 | – | Later |

### Safety engine

| Blueprint requirement | Today | Gap |
|---|---|---|
| Block high-confidence secrets | ✅ 13 rules, masked output, override needs typed phrase | – |
| `.env` detection | ✅ file-name rules | – |
| Large files | ❌ | Warn above 50 MB, block above GitHub's 100 MB, suggest LFS |
| Force push needs strong confirmation | Never force-pushes at all | Keep "never" for v2; if added later, only `--force-with-lease` + typed confirmation |
| Hard reset shows affected changes | ❌ (no reset command) | When `undo` is added |
| Branch deletion checks merged status | ❌ | With `branch` |
| Conflicts preserved and explained | ✅ partly (push recovery) | Generalise for `pull`/`sync`/`merge` |
| Risk levels low/medium/high | ✅ partly (`check` / `step` / `risky`) | Make it an explicit field on every plan step |
| Re-validate if repo changed between preview and execute | ❌ | **New:** repository fingerprint (§5.2) |
| Preserve existing staged changes | ✅ "only what is already staged" option | Keep and test |

### Interfaces and platform

| Blueprint | Today | Gap |
|---|---|---|
| Shared core used by all interfaces | ❌ logic and UI are mixed | **The main refactor** (§6, phase 1) |
| Structured results for UIs | ❌ text only | `--json` output + JSON-RPC mode |
| Desktop app | 🚧 | Phase 4 (started: `packages/desktop`, Electron) |
| VS Code extension | ❌ | Phase 3 |
| GitHub: create repo | ✅ via `gh` | – |
| GitHub: PRs, issues, releases, CI status | ❌ | Via `gh` (`gh pr`, `gh run`) – no own API client needed |

---

## 4. Where I would change the blueprint

### 4.1 One language for the core and all three interfaces

> **Decided 7 Dec 2026: option A, TypeScript core.** Phase 1 is done (§6).

The blueprint puts the core in **Python** and the three interfaces in **TypeScript**. That means two
languages, two test stacks (Pytest + Vitest), two packaging systems, and a bridge between them in
every interface.

| | **A. TypeScript/Node core** (recommended) | **B. Python core** (blueprint) |
|---|---|---|
| Existing code | Kept: migrate JS → TS file by file, the 39 tests keep running | Rewrite ~2,300 lines + tests |
| CLI | Direct import | Direct import (Typer + Rich) |
| VS Code extension | **Imports the core in-process**: extensions already run on Node | Must spawn a Python process; users need Python installed or a bundled binary |
| Desktop (Tauri) | Core bundled as a single-file sidecar (Node SEA) | Core bundled with PyInstaller (large, and Windows antivirus often flags it) |
| Languages to learn and maintain | 1 (TypeScript) | 2 (Python + TypeScript) |
| Your familiarity | Lower – you listed Python, not JS | **Higher** – easier for you to explain in interviews |

**Recommendation: A.** The one strong argument for B is that you know Python better. That matters
if you will be asked to explain the core yourself, so it is your call.

### 4.2 No local HTTP server – use JSON-RPC over stdin/stdout

The blueprint's FastAPI service listens on a localhost port. Any program on the machine, and
potentially a malicious web page via DNS rebinding, can try to reach it; the blueprint itself warns
about this. Instead:

- **Desktop:** Tauri starts the core as a *sidecar* process and talks to it over its stdin/stdout.
- **VS Code (option A):** calls the core directly, in-process.
- **Anything else:** `tuggo rpc` speaks JSON-RPC on stdin/stdout.

No port is opened, so there is nothing to authenticate and nothing to attack. This works for either
language choice.

### 4.3 Keep sign-in delegated (no own OAuth app, no stored tokens)

Week 9 of the blueprint has "OAuth/device authentication" and the GitHub REST/GraphQL API. A
Tuggo OAuth app would mean Tuggo holds tokens, which breaks safety rule #1. Instead:

- **CLI / desktop:** `gh auth login --web` (as today); GitHub data via `gh api` / `gh pr` / `gh run`.
- **VS Code:** ~~VS Code's own `authentication.getSession('github', …)` API.~~ **Changed 8 Dec 2026:** the extension also uses `gh auth login --web`, run in a VS Code terminal. The session API would hand the extension a token, which breaks rule #1.

The blueprint's own release gate ("no stored GitHub passwords") is met by construction.

### 4.4 Smaller changes

- **No SQLite yet.** Preferences fit in one JSON file (`~/.tuggo/config.json`). Add a database only if history/analytics features need one.
- **Command name:** `tuggo` (renamed from PushPilot on 8 Dec 2026; the old short alias `pp` was dropped because `tuggo` is already short). The blueprint's `pilot` is generic and likely to clash with other tools on PATH.
- **No telemetry at all,** rather than opt-in telemetry. Simpler to promise and to keep.
- **Timeline:** 10 weeks for core + CLI + desktop + VS Code + GitHub features is very tight for one person studying full-time. Plan per phase with exit criteria (§6), not per week.

---

## 5. Core design

### 5.1 Target layout (option A)

```
tuggo/
├── packages/
│   ├── core/            # no UI code – returns data and plans only
│   │   ├── src/
│   │   │   ├── exec/        # run(), fingerprint
│   │   │   ├── git/         # queries + parsers (today's git.js)
│   │   │   ├── safety/      # secrets, large files, risk rules
│   │   │   ├── platform/    # OS, install, PATH, editors
│   │   │   ├── workflows/   # init, stage, save, push, pull, sync, branch, setup…
│   │   │   ├── explain/     # plain-English error explanations
│   │   │   └── plan.ts      # Plan / Step / Result types + executor
│   │   └── test/
│   ├── cli/             # prompts, colours, rendering, `tuggo rpc`
│   ├── vscode/          # phase 3
│   └── desktop/         # phase 4 (Electron, plain TypeScript UI)
├── docs/
└── package.json         # npm workspaces
```

### 5.2 The operation contract: Detect → Plan → Preview → Approve → Execute → Verify

Every workflow in the core works in two halves: **`plan()`**, which is read-only, and
**`execute(plan, approvals)`**.

```ts
type Risk = 'low' | 'medium' | 'high';

interface Step {
  id: string;
  title: string;          // "Save a snapshot (commit)"
  why: string;            // plain-English explanation
  risk: Risk;             // low = read-only, medium = reversible, high = destructive or public
  command: { cmd: string; args: string[]; stdin?: string } | { fileEdit: FileEdit };
  confirmWord?: string;   // high risk: the user must type this (e.g. "public")
}

interface Plan {
  workflow: string;       // "save", "sync", …
  repo: string;
  fingerprint: string;    // repository state when the plan was made
  findings: Finding[];    // secrets, large files, conflicts…
  steps: Step[];
  blocked?: string;       // reason the plan cannot run as-is
}

interface StepResult { stepId: string; ok: boolean; code: number; output: string; explanation?: string }
interface Outcome { ok: boolean; results: StepResult[]; after: RepoSummary }  // verify: state re-read after execution
```

- **Approval lives only in the interfaces.** The CLI asks in the terminal, VS Code shows a modal, the desktop app shows a dialog. All three get the same `Plan`.
- **Re-validation:** `fingerprint` = hash of HEAD + `git status --porcelain=v2 -z` + the current branch's upstream ref. `execute()` recomputes it first. If anything changed since the preview, it refuses and asks the interface to re-plan instead of running a stale plan.
- **Cancel** is possible before every step; already completed steps are reported in the outcome.
- **Shell-free execution, masked secrets and never-force-push** stay core rules, so no interface can bypass them.

### 5.3 `save` – smart commit message, computed locally

The diff never leaves the machine. A Conventional Commit message is suggested from the file list
and diff stats:

- **type:** only `test/` or `*.test.*` → `test`; only docs or `*.md` → `docs`; only `package.json` / lock / CI files → `chore`/`build`/`ci`; any new source file → `feat`; only modified source files → `fix` or `refactor` (the user picks).
- **scope:** the most common top-level folder or module name (`feat(auth): …`).
- **subject:** a verb from added/modified/deleted ("add", "update", "remove") + the main file or folder name.

The user always edits or confirms it. An optional AI suggestion could come much later, and only with
explicit opt-in because it would send code off the machine.

### 5.4 `sync`

1. `git fetch` (low risk).
2. Read branch, upstream, ahead/behind counts.
3. Classify the situation: up to date / only ahead (push) / only behind (fast-forward) / diverged (rebase or merge – user chooses, default merge for beginners) / no upstream (publish) / unrelated histories (explain, offer `--allow-unrelated-histories` merge).
4. Refuse to start if there are uncommitted changes that the operation would touch; offer `save` or `stash` first.
5. Preview plan → approve → pull/rebase → on conflict: stop, keep files, list them, explain `--continue`/`--abort`.
6. Approve push → push → verify ahead/behind = 0/0.

---

## 6. Migration plan

Each phase ends with all tests green and a working tool. Nothing is thrown away in one go.

| Phase | Goal | Exit criteria |
|---|---|---|
| **0. Decide** ✅ | Choose the core language (§4.1) | Decision recorded in NOTES.md |
| **1. Core extraction** ✅ | npm workspaces; move `git`, `secrets`, `platform`, `run` into `packages/core`; introduce `Plan`/`Step`/`Outcome` and the executor with fingerprint re-validation; port `doctor`, `scan`, `push` to plan/execute; CLI renders plans | Same behaviour as v0.1, all 39 tests pass, new executor tests (approve, cancel, stale-plan refusal) |
| **2. CLI v2** ✅ (except `rpc`) | P0 commands: overview, `init`, `status`, `stage`, `save` (+ message suggestion), `push`, `pull`, `sync`, `history`, `diff`, `branch`; large-file check; `--json`; `tuggo rpc` | Each command has an end-to-end test on temp repos, incl. diverged and conflict cases for `sync` |
| **3. VS Code extension** ✅ | Sidebar (repo, changes, suggested commit, branches, quick actions), status-bar branch, commands, approvals as modals, VS Code GitHub auth | Published privately as `.vsix`; works on a sample repo; extension tests via `@vscode/test-electron` |
| **4. Desktop** 🚧 | ~~Tauri + React~~ Electron: overview, changes + diff, history graph, branches, Ctrl+K palette; ~~core as stdio sidecar~~ core in the main process | Windows build runs on a clean machine; macOS/Linux builds in CI |
| **5. GitHub features** | PRs, CI status, releases via `gh` | – |

For option B (Python), phase 1 becomes "port to Python with feature parity"; phases 2–5 are the same.

### Phase 1 task list (option A) – done

Built slightly differently from this list:
- Tests run the TypeScript sources directly (Node type stripping) instead of compiled output.
- The executor lives in `core/engine.ts`, and the plan types in `core/types.ts`.
- Git helpers are in one `git/helpers.ts`.
- The large-file check is in `safety/secrets.ts`.
- `scan` stayed a CLI command over the core's `scanStaged`.

Result: 51 tests pass (39 ported, 12 engine).

1. Add npm workspaces (`packages/core`, `packages/cli`) and TypeScript (`tsc`, `node --test` on compiled output). This adds dev-only dependencies; the published package stays dependency-free.
2. Move `run.js` → `core/exec/run.ts`; add `fingerprint.ts`.
3. Move `git.js` → `core/git/{queries,parse,validate,gitignore}.ts`.
4. Move `secrets.js` → `core/safety/secrets.ts`; add `core/safety/largeFiles.ts`.
5. Move `platform.js` → `core/platform/*.ts`.
6. Create `core/plan.ts` (types) and `core/executor.ts` (re-validate → run steps → verify).
7. Port `doctor` (returns `Check[]`), `scan` (returns `Finding[]`), then `push` (returns plans per stage).
8. CLI: move `ui.js`; add `render/plan.ts` that prints steps and asks per risk level.
9. Port tests; add executor tests.
10. Update README, NOTES decision log.

### Phase 2 – done except `tuggo rpc`

- New core workflows:
  - `repo.ts`: summary and next step.
  - `init.ts`, `stage.ts` and `save.ts`, split out of `push.ts`.
  - `sync.ts`, `branch.ts`, `inspect.ts`.
  - New Git queries: ahead/behind, log, branches, operation in progress, conflicted files.
- `save` suggests the message locally (§5.3):
  - The type comes from the kinds of files changed, and the scope from the most common folder.
  - When only source files were edited, it asks the user for the type.
- `sync` (§5.4):
  - The fetch is medium risk, so it is approved like any other step.
  - Refuses to start while tracked changes are unsaved.
  - Fast-forwards when it can; otherwise merges (the default) or rebases.
  - On a conflict it stops and explains how to finish or abort.
  - Unrelated histories need the word "merge" typed.
  - Pushes with `HEAD:<branch.X.merge>`, then checks that it is in step (0 ahead, 0 behind).
- `--json` for the read-only commands; human messages go to stderr.
- Tests: 78 pass (27 new). The end-to-end `sync` tests cover a fast-forward, a diverged merge, a diverged rebase, and a full conflict cycle (markers → early save refused → fix → merge commit → push), each against a local bare remote.
- Moved to its own slice: `tuggo rpc`. JSON-RPC over stdin/stdout, where approvals become request/response messages.

### Phase 3 – done

- **Built:** `packages/vscode` includes:
  - a sidebar with Repository (the next step, clickable), Changes (the suggested commit and the files) and Branches;
  - a status-bar branch with ↑/↓ counts;
  - 19 commands;
  - approvals as modal dialogs that show the exact command, with high-risk steps also needing a typed word;
  - read-only diff and history documents, with secrets masked.
- **How it differs from the row above:**
  - Sign-in uses the GitHub CLI, not VS Code's GitHub auth (see §4.3).
  - The tests run on the installed VS Code with a throwaway profile instead of a downloaded copy.
  - Approvals use VS Code's own modals, behind a `Prompter`, so the tests can script them.
- **Core changes:**
  - `Interaction.runInteractive`: interfaces without a terminal run installers and sign-in in their own terminal.
  - `previewCommitMessage()`: the suggestion before saving.
  - `signInStep` is now exported.
- **Exit criteria:**
  - A private `.vsix` of 33 KB, with no dependencies.
  - 10 extension tests inside VS Code against a temp repo with a bare "GitHub", covering save, a declined approval, sync, the conflict cycle, typed branch delete, masking, history and the terminal runner.
  - 85 unit, engine and CLI tests.
- **Still open:** a manual try-out in your own VS Code, and publishing to the Marketplace ([PUBLISHING.md](PUBLISHING.md)). `tuggo rpc` is no longer needed for phase 4.

### Phase 4 – started

- **Changed from the plan:** Electron instead of Tauri + React. Rust is not installed, and with Electron the core runs directly in the main process, so there is no sidecar and no `tuggo rpc`. The UI is plain TypeScript with no framework, so the app still has zero runtime dependencies.
- **Built:** `packages/desktop`:
  - overview with the next step, changes with the suggested commit and a masked diff, history (list or graph), branches, a Ctrl+K palette and an activity log;
  - every workflow's questions arrive as dialogs: pick one, pick many, input (re-asked with the validation message), confirm, approve (with the exact command) and typed confirmation;
  - `protocol.ts` defines every message; `controller.ts` (no Electron) implements `Interaction` over it.
- **Security:** sandboxed, context-isolated window with no Node.js; strict CSP; all network requests cancelled; navigation, pop-ups, webviews and permissions refused; IPC accepted only from our own page, with validated arguments and answers; the window can only diff files Git reports as changed.
- **Tests:** 14 controller/protocol tests on a temp repo, and `npm run test:desktop`, which clicks through the real window (17 checks).
- **Packaging (9 Dec 2026):** `electron-builder` makes a per-user NSIS installer for Windows (and `.dmg`/`.AppImage` configs for macOS/Linux). The packaged app has Electron's fuses set (no run-as-Node, no `NODE_OPTIONS`/`--inspect`, asar-only with integrity check) and serves its page from a private `tuggo://app/` scheme instead of `file://`. `npm run test:package` checks the result by starting the real executable. macOS/Linux sign-in opens Terminal or a Linux terminal.
- **Still open:** a try-out on a clean machine; code signing; building and trying the `.dmg`/`.AppImage` on real Macs and Linux PCs; CI builds.

---

## 7. Deliberately not building (agreed with the blueprint)

Cloud sync, own Git hosting, team infrastructure, autonomous commits/pushes, AI code generation,
a GitHub replacement. Also not building: our own OAuth app, a localhost HTTP API, or telemetry.
