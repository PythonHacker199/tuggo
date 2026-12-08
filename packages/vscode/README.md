# Tuggo for VS Code

**Save, sync and push to GitHub safely – even if you have never used Git before.**

The same engine as the `tuggo` command line, inside VS Code:

- **Sidebar** (the Tuggo icon in the activity bar)
  - **Repository** – your branch, whether you're in step with GitHub, your last save, and the one next step to take (click it).
  - **Changes** – a suggested commit message (worked out on your computer, nothing is sent anywhere) and your changed files. Click a file to see what changed, with any secrets masked.
  - **Branches** – create, switch, delete.
- **Status bar** – your branch and ↑/↓ counts; click it to do the next step.
- **Commands** – type "Tuggo" in the Command Palette: Save, Sync with GitHub, Get changes (pull), Upload (push), History, Check my setup, Sign in to GitHub…

## It asks before every change

Before anything changes, Tuggo shows a dialog with **why** and the **exact command**, and runs it only when you click **Run**.
Things that are hard to undo (deleting a branch with unsaved work, joining unrelated histories) also make you type a word.

- Secrets are blocked before every commit (`.env` files, API keys, private keys…) and never shown in full.
- It never force-pushes.
- New GitHub repositories are private by default.
- Sign-in uses the official GitHub CLI in your browser (`gh auth login --web`, in a VS Code terminal). Tuggo never sees your password or token.
- No telemetry. Tuggo only talks to the network through `git` and `gh`, after you approve the step.

Every step is logged in the **Tuggo** output panel ("Tuggo: Show log").
