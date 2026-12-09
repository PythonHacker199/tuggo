# Security

Tuggo is a tool whose whole purpose is to keep beginners safe, so its own behaviour has to be predictable.

## What Tuggo does and does not do

| Tuggo… | |
|---|---|
| asks for or stores passwords/tokens | **Never.** Sign-in is done by GitHub CLI (`gh auth login --web`) in your browser. Tuggo only checks *whether* you are signed in. |
| sends data anywhere | **Only through `git` and `gh`, only in steps you approve.** No telemetry, no analytics, no update checks. |
| runs commands through a shell | **Never.** Every command is started with `shell: false`; user input is passed as a plain argument. One narrow exception: the desktop app opens programs that need their own console window (GitHub sign-in, installers) with `cmd /c start` on Windows, AppleScript's `do script` in Terminal on macOS, or a terminal program such as `gnome-terminal` on Linux – and only if every word passes a strict allow-list (letters, digits and `@ + = : , . / _ -`). Those words come from Tuggo's own steps, never from what you type. |
| changes things without asking | **Never.** Every change prints the exact command first and waits for a yes. `--yes` skips the question for normal steps only; risky steps always need a typed confirmation. |
| force-pushes or rewrites history | **Never.** |
| prints secrets it finds | **Never in full** – findings are masked (e.g. `ghp_****`). |
| edits system settings | Only two, both for your user account only and after a typed "yes": your **user** PATH on Windows (backed up to `~/.tuggo/` first), and, if PowerShell blocks the `tuggo` launcher, the PowerShell execution policy for **CurrentUser** set to `RemoteSigned` (undo: `Set-ExecutionPolicy -Scope CurrentUser Undefined`). Never machine-wide, never `Unrestricted` or `Bypass`, and never against a Group Policy. |
| VS Code terminals (Windows) | New terminals get the folders that are in your **saved** PATH but missing from VS Code's (programs installed after VS Code started). Nothing is written to your system for this, and it can be turned off (`tuggo.terminal.refreshPath`). |
| desktop window | **Sandboxed:** no Node.js, strict Content-Security-Policy, no network requests, no navigation or pop-ups, all permission requests denied. The page is served from a private `tuggo://app/` address that can reach only the app's own page files – never `file://`. Every message from the window is checked before anything runs. |
| desktop app package | Electron fuses are set at build time: `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` are ignored, the app loads only from its own `app.asar` (integrity-checked), and `file://` gets no extra privileges. `npm run test:package` checks this on every build. The installer is per-user and needs no admin rights. It is **not code-signed yet**. |
| needs admin rights | Only the Git/GitHub CLI installers may ask for them (that prompt comes from Windows/macOS, not Tuggo). |

## Limits of the secret scanner

The scanner is a safety net, not a guarantee:

- It recognises well-known token formats and risky file names. Custom secret formats, secrets split across lines, or secrets inside images/binaries are not detected.
- Files larger than 1 MB and binary files are skipped (it tells you which).
- It only sees what you are about to commit. Secrets already in your Git history stay there – `tuggo doctor` warns about committed secret *files*, but if a key was ever pushed, **rotate it** (create a new key and delete the old one).

GitHub's own [push protection](https://docs.github.com/code-security/secret-scanning/push-protection-for-repositories-and-organizations) is a second layer; Tuggo explains its error message if it triggers.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** on this repository
(Security tab → "Report a vulnerability") rather than a public issue.
