// PushPilot for VS Code: the same core as the CLI, shown as a sidebar, a
// status-bar item and commands. Every change still goes through the core
// engine – here the approval is a modal dialog that shows the exact command.

import * as vscode from 'vscode';
import { join } from 'node:path';
import * as core from '@pushpilot/core';
import type { Engine } from '@pushpilot/core';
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
export interface PushPilotApi {
  refresh(): Promise<RepoState | undefined>;
  state(): RepoState | undefined;
  statusBarText(): string;
  /** Replace the dialogs with scripted answers (tests); undefined restores the real UI. */
  setPrompter(prompter: Prompter | undefined): void;
  runInTerminal(cmd: string, args: readonly string[], cwd: string): Promise<number | null>;
  /** Recent text of the PushPilot log. */
  logText(): string;
}

const LOG_MEMORY = 200_000;
const REFRESH_DELAY_MS = 500;

export function activate(context: vscode.ExtensionContext): PushPilotApi {
  const channel = vscode.window.createOutputChannel('PushPilot');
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
      const terminal = vscode.window.createTerminal({ name: `PushPilot: ${cmd}`, shellPath: cmd, shellArgs: [...args], cwd, isTransient: true });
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
  const status = vscode.window.createStatusBarItem('pushpilot.status', vscode.StatusBarAlignment.Left, 50);
  status.name = 'PushPilot';

  const repoView = new RepoView(model);
  const changesView = new ChangesView(model);
  const branchesView = new BranchesView(model);
  const changesTree = vscode.window.createTreeView('pushpilot.changes', { treeDataProvider: changesView });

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
    void vscode.commands.executeCommand('setContext', 'pushpilot.isRepo', state?.kind === 'repo');
    if (state?.kind === 'repo') {
      const next = nextAction(state.summary.next);
      status.text = statusBarText(state.summary);
      status.tooltip = `PushPilot – ${next.title}: ${state.summary.next.reason}`;
      status.command = next.commandId ?? 'workbench.view.extension.pushpilot';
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

  async function runWorkflow<T>(title: string, fn: (engine: Engine) => Promise<T>): Promise<T | undefined> {
    if (busy) {
      void vscode.window.showInformationMessage(`PushPilot is still working on "${busy}". Wait for it to finish first.`);
      return undefined;
    }
    const cwd = currentFolder();
    if (!cwd) {
      void vscode.window.showWarningMessage('Open a folder first.');
      return undefined;
    }
    busy = title;
    log.appendLine('');
    log.appendLine(`━━ ${title} ━━`);
    const engine = core.createEngine({ cwd, ui });
    try {
      return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `PushPilot: ${title}` }, () => fn(engine));
    } catch (error) {
      if (error instanceof Cancelled) {
        log.appendLine('Stopped – nothing more was changed.');
      } else {
        const message = (error as Error).message;
        log.appendLine(`✗ ${message}`);
        notify.error(`PushPilot: ${message}`);
      }
      return undefined;
    } finally {
      busy = undefined;
      await refresh();
    }
  }

  async function repoRoot(): Promise<string | undefined> {
    const state = model.state ?? (await refresh());
    if (state?.kind === 'repo') return state.summary.root;
    void vscode.window.showWarningMessage('This folder is not a Git repository yet. Use "PushPilot: Start a repository here".');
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
    'pushpilot.refresh': () => refresh(),
    'pushpilot.save': () => runWorkflow('Save', (e) => core.save(e)),
    'pushpilot.sync': () => runWorkflow('Sync with GitHub', (e) => core.sync(e)),
    'pushpilot.pull': () => runWorkflow('Get changes from GitHub', (e) => core.sync(e, { push: false })),
    'pushpilot.push': () => runWorkflow('Upload to GitHub', async (e) => (await core.push(e)).status),
    'pushpilot.stage': () => runWorkflow('Choose files', async (e) => ((await core.openRepo(e)) ? (await core.stage(e)).result : 'failed')),
    'pushpilot.init': () => runWorkflow('Start a repository', (e) => core.init(e)),
    'pushpilot.branch.create': (name) => runWorkflow('New branch', (e) => core.createBranch(e, typeof name === 'string' ? name : undefined)),
    'pushpilot.branch.switch': (arg) => runWorkflow('Switch branch', (e) => core.switchBranch(e, branchName(arg))),
    'pushpilot.branch.delete': (arg) => runWorkflow('Delete branch', (e) => core.deleteBranch(e, branchName(arg))),
    'pushpilot.signIn': () => runWorkflow('Sign in to GitHub', async (e) => (await e.runStep(core.signInStep)).status),
    'pushpilot.setup': () => runWorkflow('Set up Git and GitHub', async (e) => (await core.setup(e)).ok),
    'pushpilot.doctor': () => runWorkflow('Check my setup', async (e) => {
      const checks = await core.doctor(e);
      log.appendLine('Read-only check – nothing is changed.');
      for (const line of doctorLines(checks)) log.appendLine(line);
      const verdict = doctorVerdict(checks);
      log.appendLine(verdict.text);
      log.show(true);
      if (verdict.ok) notify.info(verdict.text);
      else notify.warn(verdict.text);
      return checks;
    }),
    'pushpilot.scan': () => runWorkflow('Scan for secrets', async (e) => {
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
    'pushpilot.history': () => openDocument(historyUri),
    'pushpilot.diff': () => openDocument((root) => diffUri(root)),
    'pushpilot.openDiff': (arg) => {
      const path = filePath(arg);
      return path ? openDocument((root) => diffUri(root, path)) : undefined;
    },
    'pushpilot.openFile': async (arg) => {
      const path = filePath(arg);
      const root = path ? await repoRoot() : undefined;
      if (path && root) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(join(root, path)));
    },
    'pushpilot.showOutput': () => channel.show(),
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const onFileEvent = (uri: vscode.Uri): void => {
    if (isRelevantChange(uri.path)) scheduleRefresh();
  };

  context.subscriptions.push(
    channel, status, model, docs, repoView, changesView, branchesView, changesTree, watcher,
    vscode.window.createTreeView('pushpilot.repo', { treeDataProvider: repoView }),
    vscode.window.createTreeView('pushpilot.branches', { treeDataProvider: branchesView }),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, docs),
    ...Object.entries(commands).map(([id, handler]) => vscode.commands.registerCommand(id, handler)),
    watcher.onDidCreate(onFileEvent),
    watcher.onDidChange(onFileEvent),
    watcher.onDidDelete(onFileEvent),
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused) scheduleRefresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      if (currentFolder() !== lastFolder) scheduleRefresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => scheduleRefresh()),
    { dispose: () => timer && clearTimeout(timer) },
  );

  void refresh();

  return {
    refresh,
    state: () => model.state,
    statusBarText: () => status.text,
    setPrompter: (p) => {
      scripted = p;
    },
    runInTerminal,
    logText: () => memory,
  };
}

export function deactivate(): void {}
