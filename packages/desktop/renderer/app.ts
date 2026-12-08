// The Tuggo window. It only talks to the main process through `window.tuggo`
// and builds every element with text nodes (never innerHTML), so file names,
// branch names and commit messages can't inject markup.

import { ACTIONS, nextActionId } from '../src/protocol.ts';
import type { ActionId, Answer, DiffView, HistoryView, LogLine, Prompt, RepoState, Snapshot, StepView, TuggoBridge } from '../src/protocol.ts';

declare global {
  interface Window {
    tuggo: TuggoBridge;
  }
}

const api = window.tuggo;

type View = 'overview' | 'changes' | 'history' | 'branches';
type Child = Node | string | null | undefined | false;
type RepoOpen = Extract<RepoState, { kind: 'repo' }>;

let view: View = 'overview';
let snapshot: Snapshot = { state: { kind: 'no-folder' }, busy: null };
let running: string | null = null;
let selectedFile: string | null = null;
let diffView: DiffView | null = null;
let diffLoading = false;
let historyView: HistoryView | null = null;
let historyLoading = false;
let showGraph = false;

function forgetLoaded(): void {
  diffView = null;
  diffLoading = false;
  historyView = null;
  historyLoading = false;
}

// -----------------------------------------------------------------------------
// Tiny DOM helper
// -----------------------------------------------------------------------------

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'value') (el as HTMLInputElement).value = String(value);
    else if (key === 'checked') (el as HTMLInputElement).checked = Boolean(value);
    else if (key === 'disabled') (el as HTMLButtonElement).disabled = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const actionMeta = (id: ActionId) => ACTIONS.find((a) => a.id === id)!;

function actionButton(id: ActionId, options: { label?: string; primary?: boolean; arg?: string; small?: boolean } = {}): HTMLButtonElement {
  const meta = actionMeta(id);
  const cls = [options.primary ? 'primary' : '', options.small ? 'small' : ''].filter(Boolean).join(' ');
  return h(
    'button',
    { class: cls || undefined, 'data-action': id, 'data-arg': options.arg, title: meta.hint, disabled: Boolean(running), onclick: () => void runAction(id, options.arg) },
    options.label ?? meta.title,
  );
}

// -----------------------------------------------------------------------------
// Running workflows
// -----------------------------------------------------------------------------

async function runAction(id: ActionId, arg?: string): Promise<void> {
  if (running) return;
  running = actionMeta(id).title;
  renderAll();
  try {
    const result = await api.run(id, arg);
    if (!result.ok && result.message && result.message !== 'Stopped') appendLog({ kind: 'warn', text: result.message });
  } finally {
    running = null;
    forgetLoaded();
    snapshot = await api.state();
    renderAll();
  }
}

async function openFolder(): Promise<void> {
  if (running) return;
  snapshot = await api.openFolder();
  selectedFile = null;
  forgetLoaded();
  renderAll();
}

async function refresh(): Promise<void> {
  snapshot = await api.state();
  forgetLoaded();
  renderAll();
}

// -----------------------------------------------------------------------------
// Top bar and navigation
// -----------------------------------------------------------------------------

function folderOf(state: RepoState): string | null {
  if (state.kind === 'no-folder') return null;
  return state.kind === 'repo' ? state.summary.root : state.folder;
}

function renderTop(): void {
  const { state } = snapshot;
  const folder = folderOf(state);
  const folderButton = $('folder');
  folderButton.textContent = folder ?? 'Open a folder…';
  folderButton.title = folder ? `${folder}\nClick to open another folder (Ctrl+O)` : 'Open a project folder (Ctrl+O)';

  const branch = $('branch');
  if (state.kind === 'repo') {
    const s = state.summary;
    const arrows = s.upstream ? ` ↑${s.ahead ?? 0} ↓${s.behind ?? 0}` : s.remote ? ' · not on GitHub' : ' · local only';
    branch.textContent = `${s.branch ?? 'detached'}${arrows}`;
    branch.hidden = false;
  } else {
    branch.hidden = true;
  }

  const busy = $('busy');
  const title = running ?? snapshot.busy;
  busy.textContent = title ? `${title}…` : '';
  busy.hidden = !title;

  const count = $('changes-count');
  const n = state.kind === 'repo' ? state.summary.changes.length : 0;
  count.textContent = String(n);
  count.hidden = n === 0;

  for (const button of document.querySelectorAll<HTMLButtonElement>('#nav button')) {
    button.classList.toggle('active', button.dataset.view === view);
  }
}

function setView(next: View): void {
  view = next;
  renderAll();
  $('main').focus();
}

// -----------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------

function emptyState(title: string, text: string, ...buttons: HTMLElement[]): HTMLElement {
  return h('div', { class: 'empty' }, h('img', { src: 'logo.svg', alt: '', width: 72, height: 72 }), h('h1', {}, title), h('p', {}, text), h('div', { class: 'row center' }, ...buttons));
}

function renderNotRepo(state: RepoState): HTMLElement | null {
  switch (state.kind) {
    case 'no-folder':
      return emptyState(
        'Open a project folder',
        'Tuggo helps you save your work and put it on GitHub. It explains every step and asks before it changes anything.',
        h('button', { class: 'primary', id: 'open-folder', onclick: () => void openFolder() }, 'Open a folder…'),
        actionButton('doctor'),
      );
    case 'no-git':
      return emptyState('Git is not installed yet', 'Git keeps the history of your files. Tuggo can install and set it up for you – it shows each step first.', actionButton('setup', { primary: true }), actionButton('doctor'));
    case 'no-repo':
      return emptyState(
        'This folder is not a Git repository yet',
        `${state.folder} – start one here to save versions of your work, or upload it to GitHub in one go (as a private repository).`,
        actionButton('init', { primary: true }),
        actionButton('push', { label: 'Upload to GitHub' }),
      );
    case 'repo':
      return null;
  }
}

function fact(label: string, value: Child, hint?: string): HTMLElement {
  return h('div', { class: 'fact' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), hint ? h('div', { class: 'hint' }, hint) : null);
}

function renderOverview(state: RepoOpen): HTMLElement {
  const s = state.summary;
  const nextId = nextActionId(s.next.command);
  const nextCard = h(
    'section',
    { class: `card next${s.next.command ? '' : ' calm'}` },
    h('div', { class: 'label' }, 'Next step'),
    h('p', { class: 'reason', id: 'next-reason' }, s.next.reason),
    nextId ? actionButton(nextId, { primary: true }) : s.next.command ? h('code', {}, s.next.command) : null,
  );

  const sync = !s.remote
    ? 'Not connected to GitHub'
    : !s.upstream
      ? 'This branch is not on GitHub yet'
      : s.ahead || s.behind
        ? `${s.ahead ?? 0} to upload · ${s.behind ?? 0} to download`
        : 'In step with GitHub';

  const facts = h(
    'section',
    { class: 'facts' },
    fact('Branch', s.branch ?? 'none (detached)'),
    fact('GitHub', sync, s.remote ?? undefined),
    fact('Changes', s.changes.length ? `${s.changes.length} not saved yet` : 'Everything saved'),
    fact('Last save', s.lastCommit ? s.lastCommit.subject : 'No saves yet', s.lastCommit ? `${s.lastCommit.relative} · ${s.lastCommit.author}` : undefined),
  );

  const conflicts = s.conflicts.length
    ? h('section', { class: 'card warn' }, h('div', { class: 'label' }, 'Conflicts to fix'), h('ul', {}, ...s.conflicts.map((c) => h('li', {}, c))))
    : null;

  const quick = h(
    'section',
    { class: 'quick' },
    h('div', { class: 'label' }, 'Do something'),
    h('div', { class: 'row wrap' }, actionButton('save'), actionButton('sync'), actionButton('push'), actionButton('branch.create'), actionButton('scan'), actionButton('doctor'), actionButton('signIn')),
  );

  return h('div', { class: 'overview' }, nextCard, conflicts, facts, quick);
}

const STATUS_LETTER: Record<string, string> = { new: 'N', modified: 'M', deleted: 'D', renamed: 'R', conflict: '!' };

function selectFile(path: string | null): void {
  selectedFile = path;
  diffView = null;
  diffLoading = false;
  render();
}

async function loadDiff(): Promise<void> {
  diffLoading = true;
  const path = selectedFile;
  const result = await api.diff(path ?? undefined);
  if (selectedFile !== path || !diffLoading) return;
  diffView = result ?? { text: '', truncated: false, files: [], untracked: [] };
  diffLoading = false;
  if (view === 'changes') render();
}

function renderDiff(): HTMLElement {
  if (!diffView) {
    if (!diffLoading) void loadDiff();
    return h('div', { class: 'diff muted' }, 'Loading…');
  }
  const body = h('pre', { class: 'diff-text', id: 'diff-text' });
  for (const line of diffView.text.split('\n')) {
    const cls =
      line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : undefined;
    body.append(h('span', { class: cls }, `${line}\n`));
  }
  const untracked = diffView.untracked.filter((u) => !selectedFile || u === selectedFile);
  const hasText = diffView.text.trim().length > 0;
  return h(
    'div',
    { class: 'diff' },
    hasText ? body : null,
    untracked.length ? h('p', { class: 'muted' }, `New file${untracked.length > 1 ? 's' : ''} not tracked by Git yet: ${untracked.join(', ')}. Saving includes ${untracked.length > 1 ? 'them' : 'it'} after a secret scan.`) : null,
    !hasText && !untracked.length ? h('p', { class: 'muted' }, 'No text changes to show.') : null,
    diffView.truncated ? h('p', { class: 'muted' }, 'Only the first part is shown – the change is very large.') : null,
    h('p', { class: 'muted small' }, 'Secrets in changes are masked.'),
  );
}

function renderChanges(state: RepoOpen): HTMLElement {
  const s = state.summary;
  if (!s.changes.length) {
    return emptyState('Nothing to save', 'Every change is saved (committed). Edit some files and they will show up here.', actionButton('sync'));
  }
  const suggestion = state.suggestion
    ? h(
        'section',
        { class: 'card suggestion' },
        h('div', { class: 'label' }, 'Suggested commit message'),
        h('p', { class: 'message', id: 'suggestion' }, state.suggestion.message),
        h('div', { class: 'hint' }, state.suggestion.ambiguous ? 'A guess – you can change it when you save.' : 'Worked out on your computer from your changes. Nothing is sent anywhere.'),
      )
    : null;

  const list = h(
    'ul',
    { class: 'files', id: 'files' },
    h('li', { class: selectedFile === null ? 'selected' : undefined }, h('button', { class: 'file', onclick: () => selectFile(null) }, h('span', { class: 'badge all' }, '∗'), h('span', { class: 'path' }, 'All changes'))),
    ...s.changes.map((c) =>
      h(
        'li',
        { class: selectedFile === c.path ? 'selected' : undefined },
        h(
          'button',
          { class: 'file', 'data-path': c.path, title: c.path, onclick: () => selectFile(c.path) },
          h('span', { class: `badge ${c.status}` }, STATUS_LETTER[c.status] ?? '?'),
          h('span', { class: 'path' }, c.path),
          c.staged ? h('span', { class: 'tag' }, 'staged') : null,
          c.risky ? h('span', { class: 'tag danger', title: 'Looks like it could contain a secret. It is left out unless you pick it.' }, 'private?') : null,
        ),
      ),
    ),
  );

  return h(
    'div',
    { class: 'changes' },
    h('div', { class: 'left' }, suggestion, h('div', { class: 'row' }, actionButton('save', { primary: true, label: 'Save' }), actionButton('stage', { label: 'Choose files' }), actionButton('scan', { label: 'Scan' })), list),
    h('div', { class: 'right' }, renderDiff()),
  );
}

async function loadHistory(): Promise<void> {
  historyLoading = true;
  const result = await api.history();
  if (!historyLoading) return;
  historyView = result ?? { commits: [], graph: '' };
  historyLoading = false;
  if (view === 'history') render();
}

function renderHistory(): HTMLElement {
  if (!historyView) {
    if (!historyLoading) void loadHistory();
    return h('div', { class: 'muted pad' }, 'Loading history…');
  }
  if (!historyView.commits.length) return emptyState('No saves yet', 'When you save (commit) your changes, they show up here.', actionButton('save', { primary: true }));
  const toggle = h(
    'label',
    { class: 'toggle' },
    h('input', { type: 'checkbox', checked: showGraph, onchange: (e: Event) => ((showGraph = (e.target as HTMLInputElement).checked), render()) }),
    ' Show as a graph',
  );
  const body = showGraph
    ? h('pre', { class: 'graph' }, historyView.graph)
    : h(
        'ul',
        { class: 'commits', id: 'commits' },
        ...historyView.commits.map((c) =>
          h(
            'li',
            {},
            h('code', { class: 'hash' }, c.short),
            h('span', { class: 'subject' }, c.subject),
            ...c.refs.map((r) => h('span', { class: 'tag' }, r)),
            c.parents > 1 ? h('span', { class: 'tag' }, 'merge') : null,
            h('span', { class: 'meta' }, `${c.author} · ${c.relative}`),
          ),
        ),
      );
  const more = historyView.commits.length === 200 ? h('p', { class: 'muted' }, 'Showing the last 200 saves.') : null;
  return h('div', { class: 'history' }, h('div', { class: 'row' }, toggle), body, more);
}

function renderBranches(state: RepoOpen): HTMLElement {
  const rows = state.branches.map((b) => {
    const status = b.gone ? 'deleted on GitHub' : b.upstream ? (b.ahead || b.behind ? `↑${b.ahead} ↓${b.behind}` : 'in step with GitHub') : 'only on this computer';
    return h(
      'li',
      { class: b.current ? 'current' : undefined, 'data-branch': b.name },
      h('span', { class: 'name' }, b.current ? '● ' : '', b.name),
      h('span', { class: 'meta' }, status),
      h('span', { class: 'meta grow' }, `${b.lastCommit} · ${b.relative}`),
      b.current
        ? h('span', { class: 'tag' }, 'current')
        : h('span', { class: 'row' }, actionButton('branch.switch', { label: 'Switch', arg: b.name, small: true }), actionButton('branch.delete', { label: 'Delete', arg: b.name, small: true })),
    );
  });
  return h(
    'div',
    { class: 'branches' },
    h('div', { class: 'row' }, actionButton('branch.create', { primary: true })),
    rows.length ? h('ul', { class: 'branch-list', id: 'branches' }, ...rows) : h('p', { class: 'muted' }, 'No branches yet – save your first change to create one.'),
  );
}

function render(): void {
  const { state } = snapshot;
  const notRepo = renderNotRepo(state);
  let content: HTMLElement;
  if (notRepo || state.kind !== 'repo') content = notRepo ?? h('div');
  else if (view === 'overview') content = renderOverview(state);
  else if (view === 'changes') content = renderChanges(state);
  else if (view === 'history') content = renderHistory();
  else content = renderBranches(state);
  $('main').replaceChildren(content);
}

function renderAll(): void {
  renderTop();
  render();
}

// -----------------------------------------------------------------------------
// Activity log
// -----------------------------------------------------------------------------

const MAX_LOG_NODES = 3000;
const LOG_PREFIX: Partial<Record<LogLine['kind'], string>> = { success: '✓ ', warn: '! ', error: '✗ ', step: '▸ ', command: '$ ', info: 'i ' };

function appendLog(line: LogLine): void {
  const log = $('log');
  const last = log.lastElementChild as HTMLElement | null;
  if (line.kind === 'output' && last?.classList.contains('output')) {
    last.append(document.createTextNode(line.text));
  } else {
    log.append(h('div', { class: `line ${line.kind}` }, `${LOG_PREFIX[line.kind] ?? ''}${line.text}`));
  }
  while (log.childElementCount > MAX_LOG_NODES) log.firstElementChild?.remove();
  log.scrollTop = log.scrollHeight;
  if ($('activity').classList.contains('collapsed') && (line.kind === 'error' || line.kind === 'title')) toggleLog(false);
}

function toggleLog(collapse?: boolean): void {
  const activity = $('activity');
  const collapsed = collapse ?? !activity.classList.contains('collapsed');
  activity.classList.toggle('collapsed', collapsed);
  $('toggle-log').textContent = collapsed ? 'Show' : 'Hide';
}

// -----------------------------------------------------------------------------
// Dialogs: questions from workflows
// -----------------------------------------------------------------------------

let closeOverlay: (() => void) | null = null;

function showOverlay(box: HTMLElement, onEscape: () => void): void {
  const overlay = $('overlay');
  overlay.replaceChildren(box);
  overlay.hidden = false;
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onEscape();
    }
  };
  document.addEventListener('keydown', onKey, true);
  closeOverlay = () => {
    document.removeEventListener('keydown', onKey, true);
    overlay.hidden = true;
    overlay.replaceChildren();
    closeOverlay = null;
  };
  const focus = box.querySelector<HTMLElement>('[autofocus]') ?? box.querySelector<HTMLElement>('input, button');
  focus?.focus();
}

function stepBox(step: StepView): HTMLElement {
  const risk = step.risk === 'high' ? 'hard to undo' : step.risk === 'medium' ? 'changes something' : 'read-only';
  return h(
    'div',
    { class: 'step-box' },
    h('div', { class: 'step-title' }, h('span', {}, step.title), h('span', { class: `risk ${step.risk}` }, risk)),
    step.why ? h('p', {}, step.why) : null,
    step.preview?.length ? h('pre', { class: 'preview' }, step.preview.map((l) => `+ ${l}`).join('\n')) : null,
    step.command ? h('div', { class: 'command' }, h('span', { class: 'muted small' }, 'Exact command'), h('code', { id: 'step-command' }, step.command)) : null,
    step.note ? h('p', { class: 'muted' }, step.note) : null,
  );
}

function showPrompt(id: number, prompt: Prompt): void {
  closeOverlay?.();
  let answered = false;
  const reply = (answer: Answer): void => {
    if (answered) return;
    answered = true;
    closeOverlay?.();
    void api.answer(id, answer);
  };
  const cancel = (): void => reply(prompt.kind === 'approve' || prompt.kind === 'confirm' ? { kind: 'yes', yes: false } : { kind: 'cancel' });
  const buttons = (...items: HTMLElement[]): HTMLElement => h('div', { class: 'buttons' }, ...items);
  const parts: Child[] = [];

  switch (prompt.kind) {
    case 'pickOne':
      parts.push(
        h('h2', {}, prompt.question),
        h(
          'div',
          { class: 'options' },
          ...prompt.options.map((o, i) =>
            h('button', { class: 'option', 'data-index': i, autofocus: i === prompt.defaultIndex, onclick: () => reply({ kind: 'index', index: i }) }, h('span', {}, o.label), o.hint ? h('span', { class: 'hint' }, o.hint) : null),
          ),
        ),
        buttons(h('button', { 'data-answer': 'cancel', onclick: cancel }, 'Cancel')),
      );
      break;

    case 'pickMany': {
      const boxes = prompt.options.map((_, i) => h('input', { type: 'checkbox', 'data-index': i }));
      const all = h('input', { type: 'checkbox', onchange: (e: Event) => boxes.forEach((b) => (b.checked = (e.target as HTMLInputElement).checked)) });
      parts.push(
        h('h2', {}, prompt.question),
        h('label', { class: 'check all' }, all, ' Select all'),
        h('div', { class: 'checks' }, ...prompt.options.map((o, i) => h('label', { class: 'check' }, boxes[i]!, h('span', {}, o.label), o.hint ? h('span', { class: 'hint' }, o.hint) : null))),
        buttons(
          h('button', { 'data-answer': 'cancel', onclick: cancel }, 'Cancel'),
          h('button', { class: 'primary', 'data-answer': 'ok', onclick: () => reply({ kind: 'indexes', indexes: boxes.flatMap((b, i) => (b.checked ? [i] : [])) }) }, 'OK'),
        ),
      );
      break;
    }

    case 'input': {
      const input = h('input', { type: 'text', id: 'modal-input', value: prompt.defaultValue ?? '', autofocus: true, spellcheck: 'false' });
      const ok = (): void => reply({ kind: 'text', text: input.value });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') ok();
      });
      parts.push(
        h('h2', {}, prompt.question),
        input,
        prompt.error ? h('p', { class: 'error', id: 'modal-error' }, prompt.error) : null,
        buttons(h('button', { 'data-answer': 'cancel', onclick: cancel }, 'Cancel'), h('button', { class: 'primary', 'data-answer': 'ok', onclick: ok }, 'OK')),
      );
      setTimeout(() => input.select(), 0);
      break;
    }

    case 'confirm':
      parts.push(
        h('h2', {}, prompt.question),
        buttons(
          h('button', { 'data-answer': 'no', autofocus: !prompt.defaultYes, onclick: () => reply({ kind: 'yes', yes: false }) }, 'No'),
          h('button', { class: 'primary', 'data-answer': 'yes', autofocus: prompt.defaultYes, onclick: () => reply({ kind: 'yes', yes: true }) }, 'Yes'),
        ),
      );
      break;

    case 'approve':
      parts.push(
        h('h2', {}, 'Run this?'),
        stepBox(prompt.step),
        buttons(
          h('button', { 'data-answer': 'no', onclick: () => reply({ kind: 'yes', yes: false }) }, "Don't run"),
          h('button', { class: 'primary', 'data-answer': 'yes', autofocus: true, onclick: () => reply({ kind: 'yes', yes: true }) }, prompt.step.command ? 'Run' : 'Make this change'),
        ),
      );
      break;

    case 'confirmTyped': {
      const input = h('input', { type: 'text', id: 'modal-input', autofocus: true, spellcheck: 'false', autocomplete: 'off' });
      const go = h('button', { class: 'danger', 'data-answer': 'ok', disabled: true, onclick: () => reply({ kind: 'text', text: input.value }) }, 'Run');
      input.addEventListener('input', () => (go.disabled = input.value !== prompt.word));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.value === prompt.word) reply({ kind: 'text', text: input.value });
      });
      parts.push(
        h('h2', {}, prompt.question),
        prompt.step ? stepBox(prompt.step) : null,
        h('p', {}, 'This is hard to undo. Type ', h('code', { class: 'word' }, prompt.word), ' to continue.'),
        input,
        buttons(h('button', { 'data-answer': 'cancel', onclick: cancel }, 'Cancel'), go),
      );
      break;
    }
  }

  showOverlay(h('div', { class: 'modal', id: 'modal', role: 'dialog', 'aria-modal': 'true', 'data-kind': prompt.kind }, ...parts), cancel);
}

// -----------------------------------------------------------------------------
// Command palette (Ctrl+K)
// -----------------------------------------------------------------------------

interface Command {
  title: string;
  hint: string;
  run: () => void;
}

function commands(): Command[] {
  const isRepo = snapshot.state.kind === 'repo';
  const list: Command[] = [
    { title: 'Open a folder…', hint: 'Ctrl+O', run: () => void openFolder() },
    { title: 'Refresh', hint: 'F5', run: () => void refresh() },
    { title: 'Go to Overview', hint: 'Alt+1', run: () => setView('overview') },
    { title: 'Go to Changes', hint: 'Alt+2', run: () => setView('changes') },
    { title: 'Go to History', hint: 'Alt+3', run: () => setView('history') },
    { title: 'Go to Branches', hint: 'Alt+4', run: () => setView('branches') },
    { title: 'Show the folder in Explorer', hint: 'Opens your file manager', run: () => void api.showFolder() },
    { title: 'Show or hide the activity log', hint: 'Ctrl+J', run: () => toggleLog() },
  ];
  for (const action of ACTIONS) {
    if ((action.needsRepo && !isRepo) || (action.id === 'init' && isRepo)) continue;
    list.push({ title: action.title, hint: action.hint, run: () => void runAction(action.id) });
  }
  return list;
}

function openPalette(): void {
  if (closeOverlay) return;
  const all = commands();
  let matches = all;
  let active = 0;
  const input = h('input', { type: 'text', id: 'palette-input', placeholder: 'Type a command…', autofocus: true, spellcheck: 'false' });
  const list = h('ul', { class: 'palette-list', role: 'listbox' });

  const choose = (i: number): void => {
    const command = matches[i];
    closeOverlay?.();
    command?.run();
  };
  const draw = (): void => {
    list.replaceChildren(
      ...matches.map((c, i) =>
        h(
          'li',
          { class: i === active ? 'active' : undefined, role: 'option', onmousedown: (e: Event) => (e.preventDefault(), choose(i)) },
          h('span', {}, c.title),
          h('span', { class: 'hint' }, c.hint),
        ),
      ),
    );
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    matches = all.filter((c) => words.every((w) => `${c.title} ${c.hint}`.toLowerCase().includes(w)));
    active = 0;
    draw();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') active = Math.min(active + 1, matches.length - 1);
    else if (e.key === 'ArrowUp') active = Math.max(active - 1, 0);
    else if (e.key === 'Enter') return choose(active);
    else return;
    e.preventDefault();
    draw();
  });
  draw();
  showOverlay(h('div', { class: 'palette', id: 'palette' }, input, list), () => closeOverlay?.());
}

// -----------------------------------------------------------------------------
// Start
// -----------------------------------------------------------------------------

function bindStatic(): void {
  $('folder').addEventListener('click', () => void openFolder());
  $('palette-button').addEventListener('click', openPalette);
  $('clear-log').addEventListener('click', () => $('log').replaceChildren());
  $('toggle-log').addEventListener('click', () => toggleLog());
  for (const button of document.querySelectorAll<HTMLButtonElement>('#nav button')) {
    button.addEventListener('click', () => setView(button.dataset.view as View));
  }
  $('overlay').addEventListener('mousedown', (e) => {
    if (e.target === $('overlay') && document.getElementById('palette')) closeOverlay?.();
  });

  document.addEventListener('keydown', (e) => {
    if (closeOverlay) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if ((ctrl && key === 'k') || (ctrl && e.shiftKey && key === 'p')) openPalette();
    else if (ctrl && key === 'o') void openFolder();
    else if (ctrl && key === 'j') toggleLog();
    else if (e.key === 'F5' || (ctrl && key === 'r')) void refresh();
    else if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) setView((['overview', 'changes', 'history', 'branches'] as const)[Number(e.key) - 1]!);
    else return;
    e.preventDefault();
  });
}

async function start(): Promise<void> {
  bindStatic();
  api.onLog(appendLog);
  api.onPrompt(showPrompt);
  api.onChanged((next) => {
    snapshot = next;
    if (next.state.kind === 'repo' && selectedFile && !next.state.summary.changes.some((c) => c.path === selectedFile)) selectedFile = null;
    forgetLoaded();
    renderAll();
  });
  snapshot = await api.state();
  renderAll();
  document.body.dataset.ready = '1';
  api.ready();
}

void start();
