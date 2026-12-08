// The three sidebar views: Repository (where you are and what to do next),
// Changes (the suggested commit and changed files) and Branches.

import * as vscode from 'vscode';
import { basename, dirname, join } from 'node:path';
import type { BranchInfo, ChangeListItem, FileStatus } from '@pushpilot/core';
import type { RepoState } from './state.ts';
import { branchDescription, changeDescription, nextAction, syncDescription } from './present.ts';

/** Holds the latest snapshot and tells the views when it changes. */
export class Model {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  state: RepoState | undefined;

  set(state: RepoState | undefined): void {
    this.state = state;
    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }
}

function item(label: string, options: {
  description?: string;
  tooltip?: string;
  icon?: string;
  colour?: string;
  command?: vscode.Command;
  contextValue?: string;
}): vscode.TreeItem {
  const t = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  t.description = options.description;
  t.tooltip = options.tooltip;
  if (options.icon) t.iconPath = new vscode.ThemeIcon(options.icon, options.colour ? new vscode.ThemeColor(options.colour) : undefined);
  t.command = options.command;
  t.contextValue = options.contextValue;
  return t;
}

abstract class View<T extends vscode.TreeItem> implements vscode.TreeDataProvider<T> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscription: vscode.Disposable;
  protected readonly model: Model;

  constructor(model: Model) {
    this.model = model;
    this.subscription = model.onDidChange(() => this.changed.fire());
  }

  getTreeItem(element: T): T {
    return element;
  }

  abstract getChildren(): T[];

  dispose(): void {
    this.subscription.dispose();
    this.changed.dispose();
  }
}

export class RepoView extends View<vscode.TreeItem> {
  getChildren(): vscode.TreeItem[] {
    const state = this.model.state;
    if (state?.kind === 'no-git') {
      return [item('Git is not installed', {
        description: 'click to set it up',
        icon: 'warning',
        colour: 'problemsWarningIcon.foreground',
        command: { command: 'pushpilot.setup', title: 'Set up Git and GitHub' },
      })];
    }
    if (state?.kind !== 'repo') return []; // the welcome text explains what to do
    const s = state.summary;
    const next = nextAction(s.next);
    const items: vscode.TreeItem[] = [
      item(`Next: ${next.title}`, {
        description: s.next.reason,
        tooltip: s.next.reason,
        icon: next.commandId ? 'arrow-right' : next.title === 'All set' ? 'pass' : 'info',
        colour: next.commandId ? 'charts.blue' : undefined,
        command: next.commandId ? { command: next.commandId, title: next.title } : undefined,
      }),
      item(s.branch ?? 'detached HEAD', { description: syncDescription(s), icon: 'git-branch', tooltip: 'Numbers are from the last sync with GitHub.' }),
      item('GitHub', { description: s.remote ?? 'not connected yet', icon: 'github' }),
    ];
    if (s.lastCommit) {
      items.push(item(`Last save: ${s.lastCommit.subject}`, {
        description: `${s.lastCommit.short} · ${s.lastCommit.relative}`,
        tooltip: `${s.lastCommit.short} by ${s.lastCommit.author}, ${s.lastCommit.relative}`,
        icon: 'git-commit',
        command: { command: 'pushpilot.history', title: 'Show history' },
      }));
    } else {
      items.push(item('No commits yet', { icon: 'git-commit' }));
    }
    if (s.operation) {
      items.push(item(`A ${s.operation} is in progress`, {
        description: s.conflicts.length ? `${s.conflicts.length} file(s) with conflicts` : 'conflicts fixed',
        tooltip: s.next.reason,
        icon: 'warning',
        colour: 'problemsWarningIcon.foreground',
      }));
    }
    if (s.changes.length) {
      const { staged, unstaged, untracked } = s.counts;
      items.push(item(`${s.changes.length} unsaved change(s)`, {
        description: `${staged} staged · ${unstaged} not staged · ${untracked} new`,
        icon: 'edit',
        command: { command: 'pushpilot.diff', title: 'Show all changes' },
      }));
    }
    return items;
  }
}

const STATUS_ICON: Record<FileStatus, [string, string]> = {
  new: ['diff-added', 'gitDecoration.untrackedResourceForeground'],
  modified: ['diff-modified', 'gitDecoration.modifiedResourceForeground'],
  deleted: ['diff-removed', 'gitDecoration.deletedResourceForeground'],
  renamed: ['diff-renamed', 'gitDecoration.renamedResourceForeground'],
  conflict: ['warning', 'gitDecoration.conflictingResourceForeground'],
};

/** A changed file in the Changes view. */
export class ChangeItem extends vscode.TreeItem {
  readonly root: string;
  readonly change: ChangeListItem;

  constructor(root: string, change: ChangeListItem) {
    super(basename(change.path), vscode.TreeItemCollapsibleState.None);
    this.root = root;
    this.change = change;
    const folder = dirname(change.path);
    this.description = `${folder === '.' ? '' : `${folder} · `}${changeDescription(change)}`;
    this.tooltip = `${change.path}\n${changeDescription(change)}`;
    this.resourceUri = vscode.Uri.file(join(root, change.path));
    const [icon, colour] = change.risky ? ['warning', 'problemsErrorIcon.foreground'] : STATUS_ICON[change.status];
    this.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(colour));
    this.contextValue = 'change';
    this.command = { command: 'pushpilot.openDiff', title: 'Show changes', arguments: [change.path] };
  }
}

export const MAX_CHANGES_SHOWN = 500;

export class ChangesView extends View<vscode.TreeItem> {
  getChildren(): vscode.TreeItem[] {
    const state = this.model.state;
    if (state?.kind !== 'repo' || !state.summary.changes.length) return [];
    const items: vscode.TreeItem[] = [];
    if (state.suggestion) {
      items.push(item(`Suggested: ${state.suggestion.message}`, {
        description: state.suggestion.ambiguous ? 'you will pick fix / feat / refactor' : 'click to save',
        tooltip: 'Worked out on this computer from the files you changed. You can edit it before saving.',
        icon: 'lightbulb',
        colour: 'charts.yellow',
        command: { command: 'pushpilot.save', title: 'Save (commit) my changes' },
        contextValue: 'suggestion',
      }));
    }
    const { root, changes } = state.summary;
    for (const change of changes.slice(0, MAX_CHANGES_SHOWN)) items.push(new ChangeItem(root, change));
    if (changes.length > MAX_CHANGES_SHOWN) items.push(item(`… and ${changes.length - MAX_CHANGES_SHOWN} more`, {}));
    return items;
  }
}

/** A branch in the Branches view. */
export class BranchItem extends vscode.TreeItem {
  readonly branch: BranchInfo;

  constructor(branch: BranchInfo) {
    super(branch.name, vscode.TreeItemCollapsibleState.None);
    this.branch = branch;
    this.description = branchDescription(branch);
    this.tooltip = `${branch.name}${branch.current ? ' (current)' : ''}\nLast commit: ${branch.lastCommit}`;
    this.iconPath = new vscode.ThemeIcon(branch.current ? 'check' : 'git-branch');
    this.contextValue = branch.current ? 'branch.current' : 'branch';
  }
}

export class BranchesView extends View<vscode.TreeItem> {
  getChildren(): vscode.TreeItem[] {
    const state = this.model.state;
    if (state?.kind !== 'repo') return [];
    if (!state.branches.length) return [item('No branches yet', { description: 'save your first commit', icon: 'info' })];
    return state.branches.map((b) => new BranchItem(b));
  }
}
