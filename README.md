<p align="center"><img src="assets/logo.svg" width="112" alt="Tuggo logo: a tugboat on a wave"></p>

# Tuggo

**Set up Git and push your code to GitHub, safely – even if you have never used Git before.**

*Like a tugboat guiding a ship into harbour, Tuggo guides your code safely to GitHub.*

Tuggo is a small command-line assistant for beginners. It installs and configures Git,
signs you in to GitHub the official way, and walks you through every push one step at a time.
Before it changes anything it shows you the exact command and asks **"Run this?"**.
It also checks your files for passwords and API keys and stops them from being uploaded.

<p align="center"><img src="assets/demo-save.gif" width="760" alt="Demo of tuggo save: a .env file with an API key is picked for the commit, Tuggo blocks it and shows the key masked, moves it to .gitignore, then shows each git command and asks before committing the rest"></p>

*`tuggo save` stops a `.env` file with an API key, keeps it out of Git, and commits the rest – asking before every command. (The key in the demo is fake.)*

## Why

Most beginners get stuck on the same things:

- `git` is "not recognized" because it isn't on PATH
- GitHub rejects their password (passwords stopped working for Git in 2021)
- they don't know what `origin`, staging or `-u` mean
- they push a `.env` file and their API keys are public within minutes

Tuggo handles all of these, and explains each step in plain English.

## Features

| | |
|---|---|
| **`tuggo doctor`** | Read-only check of Git, PATH, name/email, GitHub sign-in, your repo and remote. Flags secret files that are already committed and tokens hidden inside remote URLs. |
| **`tuggo setup`** | Installs Git and GitHub CLI if missing (winget on Windows, Homebrew on macOS, instructions on Linux), fixes your PATH, sets name/email (offers GitHub's private *noreply* email), recommended defaults and your editor/IDE (VS Code, Cursor, JetBrains, Sublime, Notepad++, Notepad, Nano, Vim), then signs you in to GitHub in the browser. |
| **`tuggo push`** | Creates the repo if needed, adds a safe `.gitignore`, lets you pick files, scans them for secrets, commits, creates a **private** GitHub repo (or connects an existing one) and pushes. If GitHub has newer commits it pulls them in safely – it never force-pushes. |
| **`tuggo scan`** | Scans staged files for secrets. Exit code 1 if it finds one, so it can be used in scripts. |
| **`tuggo`** (no command) | Overview of the repo you're in: branch, whether you're in step with GitHub, what changed, and the one next step to take. |
| **`tuggo save`** | Pick files, scan them for secrets, and commit with a suggested message (`feat(auth): add login.ts`) worked out on your computer from what changed. |
| **`tuggo sync`** | Fetch, bring in GitHub's changes (fast-forward, merge or rebase, your choice), then push. On a conflict it stops, tells you which files to fix and how to finish. Never force-pushes. |
| **`tuggo pull`** | The same as `sync`, without the push. |
| **`status`, `history`, `diff`, `branch`** | Plain-English status, a commit graph, changes with any secrets masked, and create / switch / delete branches (deleting unsaved work needs you to type the branch name). |
| **`--dry-run`** | Shows every command without running anything. |
| **`--json`** | Machine-readable output for `status`, `history`, `diff`, `branch`, `doctor` and `scan`. |

## Install

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install -g @tuggo/cli
tuggo setup
```

The npm package is [`@tuggo/cli`](https://www.npmjs.com/package/@tuggo/cli); the command it installs is `tuggo`.
It is one readable file with no dependencies.

From source (for development):

```bash
git clone https://github.com/PythonHacker199/tuggo.git
cd tuggo
npm install                 # TypeScript compiler (development only)
npm run build
npm link -w packages/cli    # makes `tuggo` available everywhere
```

Or run it from source without building: `npm start -- <command>` (for example `npm start -- doctor`).

### Windows PowerShell: "running scripts is disabled on this system"

Windows PowerShell blocks all scripts until you allow them, and that includes the small
`tuggo.ps1` launcher npm creates. So the very first `tuggo` can fail before Tuggo even starts.
Type **`tuggo.cmd`** instead (it works in any terminal) and let setup fix it once:

```powershell
tuggo.cmd setup
```

Setup offers to set the PowerShell policy to `RemoteSigned` for **your user account only**
(Microsoft's recommended setting for developers; no admin needed). It shows the exact command and
waits for you to type "yes". If your organisation locks the policy, keep using `tuggo.cmd`.
The Command Prompt, the VS Code extension and the desktop app are not affected.

Tuggo has **zero runtime dependencies** – the installed tool uses only Node.js itself.
TypeScript is needed only to build it.

## Use

```bash
tuggo doctor      # what's missing?
tuggo setup       # fix it, step by step
cd my-project
tuggo push        # upload my project to GitHub
```

Every day after that:

```bash
tuggo             # where am I, and what should I do next?
tuggo save        # commit my changes (with a suggested message)
tuggo sync        # get GitHub's changes and upload mine
tuggo history     # what happened so far
tuggo branch new my-idea
```

Add `--dry-run` to any command to see exactly what would happen first.

## VS Code extension

The same engine also runs inside VS Code:
- a **Tuggo sidebar** with your repository, changes (with the suggested commit message) and branches;
- your **branch in the status bar**, which you click to do the next step;
- **approvals as dialogs** that show the exact command.

GitHub sign-in uses the same official GitHub CLI, in a VS Code terminal, so the extension never sees a token either.

On Windows it also fixes the two terminal errors beginners hit most: PowerShell's "running scripts is
disabled" (it offers the fix and asks first), and "gh / git is not recognized" after installing them
while VS Code is open (new terminals get the folders that are already in your saved PATH – no restart).
`Tuggo: Set up Git and GitHub` and `Tuggo: Check my setup` work without a folder open.

**Install it from the VS Code Marketplace:** search for **Tuggo** in the Extensions view, or open
[Tuggo on the Marketplace](https://marketplace.visualstudio.com/items?itemName=tuggo.tuggo-vscode) (`tuggo.tuggo-vscode`, preview), or run:

```bash
code --install-extension tuggo.tuggo-vscode
```

To try your own build instead:

```bash
npm run package:vscode      # creates packages/vscode/dist/tuggo-vscode.vsix
code --install-extension packages/vscode/dist/tuggo-vscode.vsix
```

How releases are published: [docs/PUBLISHING.md](docs/PUBLISHING.md).

If `code` on your PATH belongs to another editor (Cursor, for example), use VS Code's own `bin/code` instead.

## Desktop app

A window for people who don't use VS Code, on the same engine:
- **Overview** with the one next step to take, your branch and whether you are in step with GitHub;
- **Changes** with the suggested commit message and a diff (secrets masked);
- **History** as a list or a graph, and **Branches** (create, switch, delete);
- a **command palette** (`Ctrl+K`) and an **activity log** that shows every command Tuggo runs.

Every change still opens a **"Run this?"** dialog with the exact command; hard-to-undo steps need a typed word.

```bash
npm run desktop          # build and start it (Electron)
npm run package:desktop  # make the Windows installer: packages/desktop/release/Tuggo-Setup-<version>-x64.exe
npm run test:package     # check the packaged app (contents, security fuses, starts and shows a repo)
```

The installer is per-user: no admin rights, you can pick the folder, and it adds Start menu and desktop
shortcuts. Uninstall it from *Settings → Apps*; your settings are kept. The installer is **not code-signed
yet**, so Windows SmartScreen says "Windows protected your PC" – choose *More info → Run anyway*.
On macOS and Linux, `npm run dist -w tuggo-desktop` makes a `.dmg` / `.AppImage` (build each on its own
system; also unsigned).

The window is locked down: it has no Node.js, can't load anything from the internet or from your disk
(its page comes from a private `tuggo://app/` address), and can only ask the app for a fixed list of
actions. The packaged app also turns off Electron's debugging and "run as Node" switches. GitHub sign-in
opens the official GitHub CLI in its own console window (Windows) or Terminal (macOS/Linux).

## Safety promises

1. **Never handles your password or token.** Sign-in goes through the official GitHub CLI in your browser; the key is stored in your system's credential store.
2. **Asks before every change** and shows the exact command. Risky changes (editing PATH, making a repo public, committing a flagged secret) need you to type a word, not just press Enter.
3. **No shell.** Commands are started directly, so your commit messages and file names can't run other commands.
4. **Blocks secrets** (AWS, GitHub, Google, Slack, Stripe, OpenAI, Anthropic, npm tokens, private keys, `.env` files…) and never prints them in full.
5. **Never force-pushes.**
6. **Private repos by default.**
7. **No telemetry.** Tuggo only talks to the internet through `git` and `gh` when you approve a step.
8. **Reversible PATH changes** – the old value is backed up to `~/.tuggo/` first.

See [SECURITY.md](SECURITY.md) for details and limits.

### False alarms

If the scanner flags something that is not a real secret (a test value, a documentation example),
add the comment `tuggo:allow` on that line.

## Development

```bash
npm test            # unit, engine and end-to-end tests (temp folders, no network)
npm run typecheck   # strict TypeScript check of all packages and tests
npm run build       # compile to packages/*/dist
npm run test:vscode # extension tests inside your installed VS Code (throwaway profile, no download)
npm run test:desktop # the desktop app driven through its real window (throwaway repo and profile)
npm run test:package # the packaged desktop app (run npm run package:desktop first)
```

The code is split into four packages:

- `packages/core` (`@tuggo/core`) – the engine: Git queries, the secret scanner, platform setup,
  and the workflows (doctor, setup, init, stage, save, push, sync, branch, diff, history). It never prints or prompts; it talks to the user through an
  `Interaction` interface, so the same core powers the CLI, the VS Code extension and the desktop app.
- `packages/cli` (`tuggo`) – the terminal interface: prompts, colours and commands.
- `packages/vscode` (`tuggo-vscode`) – the VS Code extension: sidebar, status bar, commands and
  approval dialogs. It is bundled with the core into a single file, so it ships with no dependencies.
- `packages/desktop` (`tuggo-desktop`) – the Electron desktop app. The core runs in the main process;
  the sandboxed window talks to it through a small, checked set of messages.

How it is built, the decision log and the roadmap are in [docs/NOTES.md](docs/NOTES.md).

## License

[MIT](LICENSE) © 2026 Suprabha Ghosh
