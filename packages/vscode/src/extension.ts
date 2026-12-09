// Tuggo for VS Code: the same core as the CLI, shown as a sidebar, a
// status-bar item and commands. Every change still goes through the core
// engine – here the approval is a modal dialog that shows the exact command.

import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as core from '@tuggo/core';
import type { Engine } from '@tuggo/core';
import { Cancelled, createVSCodeInteraction } from './interaction.ts';
import type { Log, Notifier } from './interaction.ts';
import { windowPrompter } from './prompter.ts';
import type { Prompter } from './prompter.ts';
import { loadState } from './state.ts';
import type { RepoState } from './state.ts';
import { BranchItem, BranchesView, ChangeItem, ChangesView, Model, RepoView } from './views.ts';
import { DocumentProvider, SCHEME, diffUri, historyUri } from './documents.ts';
import { doctorLines, doctorVerdict, isRelevantChange, nextAction, statusBarText } from './present.ts';

/** What `activate` returns. Used by the extension tests. */
export interface TuggoApi {
  refresh(): Promise<RepoState | undefined>;
  state(): RepoState | undefined;
  statusBarText(): string;
  /** Replace the dialogs with scripted answers (tests); undefined restores the real UI. */
  setPrompter(prompter: Prompter | undefined): void;
  runInTerminal(cmd: string, args: readonly string[], cwd: string): Promise<number | null>;
  /** Recent text of the Tuggo log. */
  logText(): string;
  /** Windows: re-read the saved PATH; returns folders newly given to VS Code's terminals. */
  refreshTerminalPath(): Promise<string[]>;
  /** Folders currently added to the PATH of new VS Code terminals. */
  terminalPathDirs(): string[];
}

const LOG_MEMORY = 200_000;
const REFRESH_DELAY_MS = 500;
const PATH_RECHECK_MS = 60_000;
const DONT_ASK_POWERSHELL = 'tuggo.powershell.dontAsk';

/** Read-only queries outside any workflow (no repository needed). */
const checker: core.CanCheck = { check: (cmd, args = [], options = {}) => core.run(cmd, args, options) };

function setting(name: string): boolean {
  return vscode.workspace.getConfiguration('tuggo').get<boolean>(name, true);
}

export function activate(context: vscode.ExtensionContext): TuggoApi {
  const channel = vscode.window.createOutputChannel('Tuggo');
  let memory = '';
  const remember = (text: string): void => {
    memory = (memory + text).slice(-LOG_MEMORY);
  };
  const log: Log = {
    appendLine(text) {
      channel.appendLine(text);
      remember(`${text}\n`);
    },
    append(text) {
      channel.append(text);
      remember(text);
    },
    show: (preserveFocus) => channel.show(preserveFocus),
  };
  const notify: Notifier = {
    info: (text) => void vscode.window.showInformationMessage(text),
    warn: (text) => void vscode.window.showWarningMessage(text),
    error: (text) => void vscode.window.showErrorMessage(text, 'Show log').then((choice) => {
      if (choice) channel.show();
    }),
  };

  // Programs that need a terminal (installers, `gh auth login --web`) run in a
  // VS Code terminal. shellPath is the program itself – there is no shell.
  function runInTerminal(cmd: string, args: readonly string[], cwd: string): Promise<number | null> {
    return new Promise((resolve) => {
      const terminal = vscode.window.createTerminal({ name: `Tuggo: ${cmd}`, shellPath: cmd, shellArgs: [...args], cwd, isTransient: true });
      log.appendLine('  Opened a terminal for this step – follow the instructions there.');
      terminal.show();
      let settled = false;
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        closed.dispose();
        resolve(code);
      };
      const closed = vscode.window.onDidCloseTerminal((t) => {
        if (t === terminal) finish(t.exitStatus?.code ?? null);
      });
      const poll = setInterval(() => {
        if (terminal.exitStatus) finish(terminal.exitStatus.code ?? null);
      }, 250);
    });
  }

  let scripted: Prompter | undefined;
  const ui = createVSCodeInteraction({ log, notify, prompter: () => scripted ?? windowPrompter, runInTerminal });

  const model = new Model();
  const docs = new DocumentProvider();
  const status = vscode.window.createStatusBarItem('tuggo.status', vscode.StatusBarAlignment.Left, 50);
  status.name = 'Tuggo';

  const repoView = new RepoView(model);
  const changesView = new ChangesView(model);
  const branchesView = new BranchesView(model);
  const changesTree = vscode.window.createTreeView('tuggo.changes', { treeDataProvider: changesView });

  function currentFolder(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) return undefined;
    const active = vscode.window.activeTextEditor?.document.uri;
    const owner = active?.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(active) : undefined;
    return (owner ?? folders[0])?.uri.fsPath;
  }

  // ---------------------------------------------------------------------------
  // Refresh: one at a time, debounced for file events, paused while a task runs.
  // ---------------------------------------------------------------------------

  let busy: string | undefined;
  let lastFolder: string | undefined;
  let chain: Promise<RepoState | undefined> = Promise.resolve(undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function load(): Promise<RepoState | undefined> {
    const folder = currentFolder();
    lastFolder = folder;
    let state: RepoState | undefined;
    if (folder) {
      try {
        state = await loadState(folder);
      } catch (error) {
        log.appendLine(`Could not read the repository: ${(error as Error).message}`);
      }
    }
    model.set(state);
    void vscode.commands.executeCommand('setContext', 'tuggo.isRepo', state?.kind === 'repo');
    if (state?.kind === 'repo') {
      const next = nextAction(state.summary.next);
      status.text = statusBarText(state.summary);
      status.tooltip = `Tuggo – ${next.title}: ${state.summary.next.reason}`;
      status.command = next.commandId ?? 'workbench.view.extension.tuggo';
      status.show();
      const n = state.summary.changes.length;
      changesTree.badge = n ? { value: n, tooltip: `${n} unsaved change(s)` } : undefined;
    } else {
      status.hide();
      changesTree.badge = undefined;
    }
    docs.refreshOpen();
    return state;
  }

  function refresh(): Promise<RepoState | undefined> {
    chain = chain.then(load, load);
    return chain;
  }

  function scheduleRefresh(): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!busy) void refresh(); // a running task refreshes when it ends
    }, REFRESH_DELAY_MS);
  }

  // ---------------------------------------------------------------------------
  // Running workflows
  // ---------------------------------------------------------------------------

  async function runWorkflow<T>(title: string, fn: (engine: Engine) => Promise<T>, { needsFolder = true } = {}): Promise<T | undefined> {
    if (busy) {
      void vscode.window.showInformationMessage(`Tuggo is still working on "${busy}". Wait for it to finish first.`);
      return undefined;
    }
    const cwd = currentFolder() ?? (needsFolder ? undefined : homedir());
    if (!cwd) {
      void vscode.window.showWarningMessage('Open a folder first.');
      return undefined;
    }
    busy = title;
    log.appendLine('');
    log.appendLine(`━━ ${title} ━━`);
    const engine = core.createEngine({ cwd, ui });
    try {
      return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Tuggo: ${title}` }, () => fn(engine));
    } catch (error) {
      if (error instanceof Cancelled) {
        log.appendLine('Stopped – nothing more was changed.');
      } else {
        const message = (error as Error).message;
        log.appendLine(`✗ ${message}`);
        notify.error(`Tuggo: ${message}`);
      }
      return undefined;
    } finally {
      busy = undefined;
      await refresh();
    }
  }

  // ---------------------------------------------------------------------------
  // Terminals (Windows): programs installed after VS Code started, and PowerShell
  // blocking npm launchers such as tuggo.ps1 ("running scripts is disabled").
  // ---------------------------------------------------------------------------

  // VS Code's terminals start with the PATH VS Code had when it started. A
  // program installed later (Git, GitHub CLI) saves its folder in the PATH, but
  // those terminals can't see it until VS Code restarts. New terminals get the
  // missing folders here – only folders already in your saved PATH, so this is
  // exactly what restarting VS Code would do. Nothing on the system changes.
  const startupPath = process.env['PATH'];
  const terminalEnv = context.environmentVariableCollection;
  terminalEnv.persistent = false;
  terminalEnv.description = 'Tuggo: programs installed after VS Code started (for example Git or GitHub CLI)';
  let terminalDirs: string[] = [];
  let lastPathCheck = 0;

  async function refreshTerminalPath(): Promise<string[]> {
    if (process.platform !== 'win32' || !setting('terminal.refreshPath')) return [];
    lastPathCheck = Date.now();
    const machine = (await core.readWindowsPath(checker, 'Machine')) ?? '';
    const user = (await core.readWindowsPath(checker, 'User')) ?? '';
    const missing = core.missingPathEntries([machine, user], startupPath, 'windows').filter((dir) => existsSync(dir));
    await core.refreshProcessPath(checker); // Tuggo's own commands find them too
    const fresh = missing.filter((dir) => !terminalDirs.includes(dir));
    terminalDirs = missing;
    if (missing.length) terminalEnv.append('PATH', `;${missing.join(';')}`);
    else terminalEnv.delete('PATH');
    if (fresh.length) {
      log.appendLine(`New terminals can now use programs installed after VS Code started: ${fresh.join(', ')}`);
      notify.info('Tuggo: programs installed after VS Code started (like Git or GitHub CLI) now work in new terminals. Close any terminal opened before and open a new one.');
    }
    return fresh;
  }

  async function checkPowerShell(): Promise<void> {
    if (process.platform !== 'win32' || !setting('terminal.checkPowerShell')) return;
    if (context.globalState.get<boolean>(DONT_ASK_POWERSHELL)) return;
    const report = await core.readExecutionPolicy(checker);
    if (!report) return;
    const verdict = core.policyVerdict(report);
    if (verdict === 'ok') return;
    if (verdict === 'locked') {
      log.appendLine('Your organisation blocks PowerShell scripts. In the terminal, type tuggo.cmd instead of tuggo.');
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      'PowerShell is blocking scripts on this computer, so typing tuggo (or npm) in the terminal fails with "running scripts is disabled". Tuggo can fix this for your user account – it shows the exact command first.',
      'Fix it…', 'Not now', "Don't ask again",
    );
    if (choice === 'Fix it…') await vscode.commands.executeCommand('tuggo.fixPowerShell');
    else if (choice === "Don't ask again") await context.globalState.update(DONT_ASK_POWERSHELL, true);
  }

  async function repoRoot(): Promise<string | undefined> {
    const state = model.state ?? (await refresh());
    if (state?.kind === 'repo') return state.summary.root;
    void vscode.window.showWarningMessage('This folder is not a Git repository yet. Use "Tuggo: Start a repository here".');
    return undefined;
  }

  async function openDocument(uriFor: (root: string) => vscode.Uri): Promise<vscode.TextDocument | undefined> {
    const root = await repoRoot();
    if (!root) return undefined;
    const doc = await vscode.workspace.openTextDocument(uriFor(root));
    await vscode.window.showTextDocument(doc, { preview: true });
    return doc;
  }

  const branchName = (arg: unknown): string | undefined =>
    arg instanceof BranchItem ? arg.branch.name : typeof arg === 'string' ? arg : undefined;
  const filePath = (arg: unknown): string | undefined =>
    arg instanceof ChangeItem ? arg.change.path : typeof arg === 'string' ? arg : undefined;

  const commands: Record<string, (...args: unknown[]) => unknown> = {
    'tuggo.refresh': () => refresh(),
    'tuggo.save': () => runWorkflow('Save', (e) => core.save(e)),
    'tuggo.sync': () => runWorkflow('Sync with GitHub', (e) => core.sync(e)),
    'tuggo.pull': () => runWorkflow('Get changes from GitHub', (e) => core.sync(e, { push: false })),
    'tuggo.push': () => runWorkflow('Upload to GitHub', async (e) => (await core.push(e)).status),
    'tuggo.stage': () => runWorkflow('Choose files', async (e) => ((await core.openRepo(e)) ? (await core.stage(e)).result : 'failed')),
    'tuggo.init': () => runWorkflow('Start a repository', (e) => core.init(e)),
    'tuggo.branch.create': (name) => runWorkflow('New branch', (e) => core.createBranch(e, typeof name === 'string' ? name : undefined)),
    'tuggo.branch.switch': (arg) => runWorkflow('Switch branch', (e) => core.switchBranch(e, branchName(arg))),
    'tuggo.branch.delete': (arg) => runWorkflow('Delete branch', (e) => core.deleteBranch(e, branchName(arg))),
    'tuggo.signIn': () => runWorkflow('Sign in to GitHub', async (e) => (await e.runStep(core.signInStep)).status, { needsFolder: false }),
    'tuggo.setup': async () => {
      const result = await runWorkflow('Set up Git and GitHub', (e) => core.setup(e), { needsFolder: false });
      await refreshTerminalPath();
      return result?.ok;
    },
    'tuggo.fixPowerShell': () => runWorkflow('Let PowerShell run tuggo', async (e) => {
      const verdict = await core.ensurePowerShellCanRunTuggo(e);
      if (verdict === 'ok') {
        ui.success('PowerShell can run tuggo. Open a new terminal and type: tuggo');
        notify.info('Tuggo: PowerShell can run scripts now. Open a new terminal and type tuggo.');
      } else if (verdict === null) {
        ui.info('This is only needed on Windows.');
      }
      return verdict;
    }, { needsFolder: false }),
    'tuggo.doctor': () => runWorkflow('Check my setup', async (e) => {
      const checks = await core.doctor(e);
      log.appendLine('Read-only check – nothing is changed.');
      for (const line of doctorLines(checks)) log.appendLine(line);
      const verdict = doctorVerdict(checks);
      log.appendLine(verdict.text);
      log.show(true);
      if (verdict.ok) notify.info(verdict.text);
      else notify.warn(verdict.text);
      return checks;
    }, { needsFolder: false }),
    'tuggo.scan': () => runWorkflow('Scan for secrets', async (e) => {
      if (!(await core.openRepo(e))) return null;
      const report = await core.scanStaged(e);
      if (!report.files.length) {
        ui.success('Nothing is staged, so there is nothing to scan. (Saving scans your files automatically.)');
      } else if (!report.findings.length) {
        ui.success(`No secrets found in ${report.files.length} staged file(s).`);
      } else {
        ui.findings(report.findings);
        const high = report.findings.filter((f) => f.severity === 'high').length;
        if (high) ui.error(`${high} problem(s) that should not be committed. Saving will stop and offer to unstage them.`);
        else ui.warn('Possible secrets – check them before committing.');
      }
      return report;
    }),
    'tuggo.history': () => openDocument(historyUri),
    'tuggo.diff': () => openDocument((root) => diffUri(root)),
    'tuggo.openDiff': (arg) => {
      const path = filePath(arg);
      return path ? openDocument((root) => diffUri(root, path)) : undefined;
    },
    'tuggo.openFile': async (arg) => {
      const path = filePath(arg);
      const root = path ? await repoRoot() : undefined;
      if (path && root) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(join(root, path)));
    },
    'tuggo.showOutput': () => channel.show(),
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const onFileEvent = (uri: vscode.Uri): void => {
    if (isRelevantChange(uri.path)) scheduleRefresh();
  };

  context.subscriptions.push(
    channel, status, model, docs, repoView, changesView, branchesView, changesTree, watcher,
    vscode.window.createTreeView('tuggo.repo', { treeDataProvider: repoView }),
    vscode.window.createTreeView('tuggo.branches', { treeDataProvider: branchesView }),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, docs),
    ...Object.entries(commands).map(([id, handler]) => vscode.commands.registerCommand(id, handler)),
    watcher.onDidCreate(onFileEvent),
    watcher.onDidChange(onFileEvent),
    watcher.onDidDelete(onFileEvent),
    vscode.window.onDidChangeWindowState((s) => {
      if (!s.focused) return;
      scheduleRefresh();
      // Something may have been installed while VS Code was in the background.
      if (Date.now() - lastPathCheck > PATH_RECHECK_MS) void refreshTerminalPath().catch(() => undefined);
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      if (currentFolder() !== lastFolder) scheduleRefresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => scheduleRefresh()),
    { dispose: () => timer && clearTimeout(timer) },
  );

  void refresh();
  // After start-up has settled: these spawn PowerShell, so keep them off the critical path.
  const startupChecks = setTimeout(() => {
    void refreshTerminalPath().catch(() => undefined).then(() => checkPowerShell()).catch(() => undefined);
  }, 2000);
  context.subscriptions.push({ dispose: () => clearTimeout(startupChecks) });

  return {
    refresh,
    state: () => model.state,
    statusBarText: () => status.text,
    setPrompter: (p) => {
      scripted = p;
    },
    runInTerminal,
    logText: () => memory,
    refreshTerminalPath,
    terminalPathDirs: () => [...terminalDirs],
  };
}

export function deactivate(): void {}
