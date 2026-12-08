// Electron main process: one locked-down window, the controller, and the IPC
// between them. Security model:
// - The window is sandboxed, context-isolated and has no Node.js. It can only
//   call the small `window.tuggo` API from the preload script.
// - Every IPC call is checked: it must come from our own window and page, and
//   its arguments are validated before anything runs.
// - The window can't navigate, open windows, load anything from the network,
//   or ask for permissions (camera, notifications…). Strict CSP in the page.
// - Workflows still ask before every change, exactly like the CLI.

import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createController } from './controller.ts';
import type { Controller } from './controller.ts';
import { CH, isActionId, isValidAnswer } from './protocol.ts';
import type { Answer, LogLine, Prompt, Snapshot } from './protocol.ts';
import { consoleCommandLine } from './terminal.ts';

const here = dirname(fileURLToPath(import.meta.url));
const RENDERER = join(here, 'renderer');
const INDEX_URL = pathToFileURL(join(RENDERER, 'index.html')).href;
const RENDERER_URL = pathToFileURL(RENDERER).href + '/';
const REFRESH_DELAY_MS = 600;

export interface StartOptions {
  /** Open this folder instead of the last one. */
  folder?: string;
  /** Show the window (false for tests). */
  show?: boolean;
}

export interface App {
  window: BrowserWindow;
  controller: Controller;
  /** Resolves when the page has loaded and drawn its first state. */
  ready: Promise<void>;
}

/** Same rule as the VS Code extension: ignore Git's own busywork, keep HEAD/refs moves. */
export function isRelevantChange(path: string): boolean {
  const p = `/${path.replace(/\\/g, '/')}`;
  const i = p.indexOf('/.git/');
  if (i < 0) return !p.endsWith('/.git') && !p.includes('/node_modules/');
  const inside = p.slice(i + '/.git/'.length);
  return inside === 'HEAD' || inside === 'MERGE_HEAD' || inside.startsWith('refs/');
}

function settingsFile(): string {
  return join(app.getPath('userData'), 'settings.json');
}

function readLastFolder(): string | undefined {
  try {
    const data = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { lastFolder?: unknown };
    return typeof data.lastFolder === 'string' ? data.lastFolder : undefined;
  } catch {
    return undefined;
  }
}

function writeLastFolder(folder: string): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ lastFolder: folder }, null, 2));
  } catch {
    // Remembering the folder is a convenience only.
  }
}

function lockDownSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Only our own files. No network, ever: Git and gh do the talking, after approval.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const ok = details.url.startsWith(RENDERER_URL) || details.url.startsWith('devtools://');
    callback({ cancel: !ok });
  });
}

function applicationMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
}

let started = false;

export async function startApp(options: StartOptions = {}): Promise<App> {
  if (started) throw new Error('startApp can only run once');
  started = true;

  app.enableSandbox();
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.on('will-navigate', (e) => e.preventDefault());
    contents.on('will-redirect', (e) => e.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  await app.whenReady();
  lockDownSession();
  applicationMenu();

  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    title: 'Tuggo',
    show: false,
    backgroundColor: '#0f1720',
    icon: join(RENDERER, 'logo.png'),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  });
  if (options.show !== false) window.once('ready-to-show', () => window.show());

  // ---------------------------------------------------------------------------
  // Questions from workflows → the window → answers back
  // ---------------------------------------------------------------------------
  let nextId = 1;
  const pending = new Map<number, { prompt: Prompt; resolve: (answer: Answer) => void }>();

  const send = (channel: string, ...args: unknown[]): void => {
    if (!window.isDestroyed()) window.webContents.send(channel, ...args);
  };
  const emit = (line: LogLine): void => send(CH.log, line);

  const ask = (prompt: Prompt): Promise<Answer> =>
    new Promise((resolve) => {
      if (window.isDestroyed()) return resolve({ kind: 'cancel' });
      const id = nextId++;
      pending.set(id, { prompt, resolve });
      send(CH.prompt, id, prompt);
    });

  window.on('closed', () => {
    for (const { resolve } of pending.values()) resolve({ kind: 'cancel' });
    pending.clear();
  });

  const runInteractive = (cmd: string, args: readonly string[], cwd: string): Promise<number | null> =>
    new Promise((resolve) => {
      const line = process.platform === 'win32' ? consoleCommandLine(cmd, args) : null;
      if (!line) {
        emit({ kind: 'warn', text: `Run this in a terminal, then come back: ${[cmd, ...args].join(' ')}` });
        return resolve(null);
      }
      emit({ kind: 'info', text: 'Opened a console window for this step – follow the instructions there.' });
      const child = spawn(process.env.ComSpec ?? 'cmd.exe', [line], { cwd, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, shell: false });
      child.on('error', () => resolve(null));
      child.on('exit', (code) => resolve(code));
    });

  const controller = createController({ ask, emit, runInteractive });

  // ---------------------------------------------------------------------------
  // Refreshing: after each workflow, when files change, when the window is focused
  // ---------------------------------------------------------------------------
  let watcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;

  const pushState = async (): Promise<Snapshot> => {
    const snapshot = await controller.snapshot();
    send(CH.changed, snapshot);
    return snapshot;
  };
  const scheduleRefresh = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!controller.busy) void pushState();
    }, REFRESH_DELAY_MS);
  };

  async function openFolder(folder: string): Promise<Snapshot> {
    controller.setFolder(folder);
    writeLastFolder(folder);
    watcher?.close();
    watcher = undefined;
    const root = (await controller.root()) ?? folder;
    try {
      watcher = watch(root, { recursive: true }, (_event, file) => {
        if (!file || isRelevantChange(String(file))) scheduleRefresh();
      });
      watcher.on('error', () => undefined);
    } catch {
      // No live updates on this file system; focus and actions still refresh.
    }
    if (!window.isDestroyed()) window.setTitle(`Tuggo – ${root}`);
    return controller.snapshot();
  }

  window.on('focus', () => {
    if (!controller.busy) void pushState();
  });
  window.on('closed', () => {
    watcher?.close();
    clearTimeout(timer);
  });

  // ---------------------------------------------------------------------------
  // IPC: only from our window and page, with checked arguments
  // ---------------------------------------------------------------------------
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent): boolean =>
    !window.isDestroyed() && event.sender === window.webContents && event.senderFrame?.url === INDEX_URL;

  function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('Refused: not the Tuggo window.');
      return fn(...args);
    });
  }

  handle(CH.state, () => controller.snapshot());
  handle(CH.openFolder, async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Open a project folder', properties: ['openDirectory'] });
    const folder = result.canceled ? undefined : result.filePaths[0];
    return folder ? openFolder(folder) : controller.snapshot();
  });
  handle(CH.run, async (action, arg) => {
    if (!isActionId(action)) return { ok: false, message: 'Unknown action.' };
    if (arg !== undefined && arg !== null && (typeof arg !== 'string' || arg.length > 255)) return { ok: false, message: 'Invalid argument.' };
    const result = await controller.run(action, typeof arg === 'string' ? arg : undefined);
    await pushState();
    return result;
  });
  handle(CH.diff, (file) => {
    if (file !== undefined && file !== null && (typeof file !== 'string' || file.length > 4096)) return null;
    return controller.diff(typeof file === 'string' ? file : undefined);
  });
  handle(CH.history, () => controller.history());
  handle(CH.showFolder, async () => {
    const root = await controller.root();
    if (root) await shell.openPath(root);
  });
  handle(CH.answer, (id, answer) => {
    const entry = typeof id === 'number' ? pending.get(id) : undefined;
    if (!entry) return;
    pending.delete(id as number);
    entry.resolve(isValidAnswer(entry.prompt, answer) ? answer : { kind: 'cancel' });
  });

  const ready = new Promise<void>((resolve) => {
    const onReady = (event: IpcMainEvent): void => {
      if (!trusted(event)) return;
      ipcMain.off(CH.ready, onReady);
      resolve();
    };
    ipcMain.on(CH.ready, onReady);
  });

  const first = options.folder ?? readLastFolder();
  if (first) await openFolder(first);
  await window.loadURL(INDEX_URL);
  return { window, controller, ready };
}
