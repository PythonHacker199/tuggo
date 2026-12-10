# Tuggo

**Set up Git and push your code to GitHub – safely.** Made for beginners.

Tuggo explains every step, shows the exact command and asks before it changes anything.
It blocks secrets (`.env` files, API keys, private keys…) before they are committed, never
force-pushes, and creates new GitHub repositories as **private** by default.

## Install

You need [Node.js](https://nodejs.org) 20 or newer. The package is `@tuggo/cli`; the command it installs is `tuggo`.

```bash
npm install -g @tuggo/cli
tuggo setup
```

`tuggo setup` gets your computer ready, asking before each change:

- installs **Git** and the **GitHub CLI** if they are missing (winget on Windows, Homebrew on macOS)
  and makes sure both are on your PATH, so they work in every new terminal;
- signs you in to GitHub in your browser with the official GitHub CLI – Tuggo never sees your
  password or token;
- sets your commit name and email (it can use GitHub's private noreply email) and good defaults.

### Windows: "running scripts is disabled on this system"

Windows PowerShell blocks the small `tuggo.ps1` launcher that npm creates until scripts are allowed.
Type **`tuggo.cmd`** instead (it works in any terminal) and let setup fix it once:

```powershell
tuggo.cmd setup
```

Setup offers to set the PowerShell policy to `RemoteSigned` for your user account only – no admin
needed. It shows the exact command and waits for you to type "yes".

## Use

Inside your project folder:

```bash
tuggo           # what changed, and what to do next
tuggo save      # pick changes, check for secrets, commit with a suggested message
tuggo push      # upload to GitHub – creates the repository the first time
tuggo sync      # pull, then push – the safe way to stay up to date
tuggo doctor    # check your Git and GitHub setup (read-only)
```

More: `pull`, `diff`, `history`, `branch`, `init`, `stage`, `scan`. Run `tuggo --help` for everything.

Useful options: `--dry-run` shows every command without running anything; `--json` gives data
output for scripts.

## Safety

- Asks before every change; hard-to-undo steps make you type a word.
- Never asks for your password or token, and never stores one.
- Never force-pushes.
- Scans staged files for secrets before every commit and never prints them in full.
- No telemetry, no update checks. Tuggo talks to the network only through `git` and the GitHub CLI,
  after you approve the step.
- Zero dependencies: the package is a single readable file that uses only Node.js itself.

## Also in VS Code

The same engine runs in the [Tuggo extension for VS Code](https://marketplace.visualstudio.com/items?itemName=tuggo.tuggo-vscode):
a sidebar, approvals as dialogs, and fixes for common Windows terminal errors.

## License

MIT
