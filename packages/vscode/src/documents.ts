// Read-only documents for changes and history (pushpilot: URIs). The text
// comes from the core, so secrets are masked exactly as in the CLI.

import * as vscode from 'vscode';
import { diff, history } from '@pushpilot/core';
import { reader } from './state.ts';

export const SCHEME = 'pushpilot';

export function diffUri(root: string, file?: string): vscode.Uri {
  const name = file ? `${file.split('/').pop() ?? file}` : 'All changes';
  const query = new URLSearchParams({ root, ...(file ? { file } : {}) });
  return vscode.Uri.from({ scheme: SCHEME, path: `/${name}.diff`, query: query.toString() });
}

export function historyUri(root: string): vscode.Uri {
  return vscode.Uri.from({ scheme: SCHEME, path: '/History.log', query: new URLSearchParams({ root }).toString() });
}

export class DocumentProvider implements vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  /** Re-read every open PushPilot document (after a save, sync…). */
  refreshOpen(): void {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme === SCHEME) this.changed.fire(doc.uri);
    }
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const query = new URLSearchParams(uri.query);
    const root = query.get('root');
    if (!root) return '';
    const r = reader(root);

    if (uri.path === '/History.log') {
      const result = await history(r, { limit: 200 });
      if (!result.commits.length) return 'No commits yet. Save your first one with "PushPilot: Save (commit) my changes".\n';
      const more = result.commits.length === 200 ? '\n\n(Showing the last 200 commits.)' : '';
      return `${result.graph}${more}\n`;
    }

    const file = query.get('file') ?? undefined;
    const result = await diff(r, { paths: file ? [file] : [] });
    const parts: string[] = [];
    if (result.text.trim()) parts.push(result.text.trimEnd());
    if (result.truncated) parts.push('… the rest was cut off (very large change).');
    if (result.untracked.length) {
      parts.push(file
        ? `${file} is a new file – Git has no earlier version to compare it with.`
        : `New files (not shown above): ${result.untracked.join(', ')}`);
    }
    if (!parts.length) parts.push(file ? `No changes in ${file}.` : 'No unsaved changes.');
    return `${parts.join('\n\n')}\n`;
  }

  dispose(): void {
    this.changed.dispose();
  }
}
