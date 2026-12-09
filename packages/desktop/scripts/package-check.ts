// Checks the packaged app (after `npm run pack -w tuggo-desktop`):
//   1. app.asar holds only what we ship (no source maps, smoke test, sources or node_modules)
//   2. the Electron fuses are set (no ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect; app only from the asar)
//   3. the real executable starts on a temp repo and its window shows the repo
// Step 3 talks to the window over the DevTools protocol on 127.0.0.1 (random
// port) in a throwaway profile; your real Tuggo settings are not touched.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const release = join(root, 'release');
const macDir = join(release, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Tuggo.app', 'Contents');

const unpacked: Record<string, { exe: string; asar: string }> = {
  win32: { exe: join(release, 'win-unpacked', 'Tuggo.exe'), asar: join(release, 'win-unpacked', 'resources', 'app.asar') },
  linux: { exe: join(release, 'linux-unpacked', 'tuggo-desktop'), asar: join(release, 'linux-unpacked', 'resources', 'app.asar') },
  darwin: { exe: join(macDir, 'MacOS', 'Tuggo'), asar: join(macDir, 'Resources', 'app.asar') },
};

let failures = 0;
const check = (ok: boolean, label: string, detail = ''): void => {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` – ${detail}` : ''}`);
};

const paths = unpacked[process.platform];
if (!paths || !existsSync(paths.exe)) {
  console.error('No packaged app found. Run: npm run pack -w tuggo-desktop');
  process.exit(1);
}

// ---------- 1. what is inside app.asar ----------

interface AsarNode {
  files?: Record<string, AsarNode>;
}

function asarFiles(file: Buffer): string[] {
  const jsonLength = file.readUInt32LE(12);
  const header = JSON.parse(file.toString('utf8', 16, 16 + jsonLength)) as AsarNode;
  const out: string[] = [];
  const walk = (node: AsarNode, prefix: string): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (child.files) walk(child, `${prefix}${name}/`);
      else out.push(`${prefix}${name}`);
    }
  };
  walk(header, '');
  return out.sort();
}

const files = asarFiles(readFileSync(paths.asar));
for (const needed of ['package.json', 'dist/app.mjs', 'dist/preload.cjs', 'dist/renderer/index.html', 'dist/renderer/app.js', 'dist/renderer/styles.css']) {
  check(files.includes(needed), `app.asar contains ${needed}`);
}
const unwanted = files.filter((f) => /\.map$|\.ts$|smoke|node_modules\/|^src\/|^test\//.test(f));
check(unwanted.length === 0, 'app.asar has no source maps, sources, tests or node_modules', unwanted.join(', '));
console.log(`  (${files.length} files: ${files.join(', ')})`);

// ---------- 2. fuses ----------

const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
// [name, position in the fuse wire, expected: '1' on / '0' off]
const FUSES: ReadonlyArray<readonly [string, number, '0' | '1']> = [
  ['RunAsNode', 0, '0'],
  ['EnableCookieEncryption', 1, '1'],
  ['EnableNodeOptionsEnvironmentVariable', 2, '0'],
  ['EnableNodeCliInspectArguments', 3, '0'],
  ['EnableEmbeddedAsarIntegrityValidation', 4, '1'],
  ['OnlyLoadAppFromAsar', 5, '1'],
  ['GrantFileProtocolExtraPrivileges', 7, '0'],
];

const binary = readFileSync(paths.exe);
const at = binary.indexOf(SENTINEL);
check(at !== -1, 'Electron fuse wire found');
if (at !== -1) {
  const start = at + SENTINEL.length + 2; // after the version and length bytes
  const wire = binary.subarray(start, start + (binary[at + SENTINEL.length + 1] ?? 0)).toString('latin1');
  for (const [name, index, expected] of FUSES) {
    const actual = wire[index];
    check(actual === expected, `fuse ${name} is ${expected === '1' ? 'on' : 'off'}`, actual === expected ? '' : `found "${actual}"`);
  }
}

// ---------- 3. start the real app ----------

const work = mkdtempSync(join(tmpdir(), 'tuggo-package-check-'));
const repo = join(work, 'my-project');
const profile = join(work, 'profile');
const git = (...args: string[]): void => {
  const r = spawnSync('git', ['-c', 'user.name=Tuggo Check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
};
spawnSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'README.md'), '# My project\n');
git('add', 'README.md');
git('commit', '-q', '-m', 'first');
writeFileSync(join(repo, 'notes.txt'), 'new file\n');

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch {
      // not ready yet
    }
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}

const child = spawn(paths.exe, [repo, `--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: 'ignore' });
let exited = false;
child.on('exit', () => {
  exited = true;
});

try {
  const port = await waitFor('the DevTools port', () => {
    if (exited) throw new Error('the app exited');
    return readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0] || undefined;
  });
  check(true, 'the packaged app started', `pid ${child.pid}`);

  const page = await waitFor('the window', async () => {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    return targets.find((t) => t.type === 'page' && t.url.endsWith('/index.html'));
  });
  check(page.url === 'tuggo://app/index.html', 'the window loads its page from tuggo://app/ (not file://)', page.url);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 1;
  const evaluate = (expression: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const onMessage = (event: MessageEvent): void => {
        const msg = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown } };
        if (msg.id !== id) return;
        ws.removeEventListener('message', onMessage);
        if (msg.result?.exceptionDetails) reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
        else resolve(msg.result?.result?.value);
      };
      ws.addEventListener('message', onMessage);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });

  const branch = await waitFor('the branch chip', async () => {
    const text = await evaluate("(() => { const b = document.getElementById('branch'); return b && !b.hidden ? b.textContent : undefined })()");
    return typeof text === 'string' && text ? text : undefined;
  });
  check(branch.startsWith('main'), 'the window shows the repo branch', branch);

  const folder = await evaluate("document.getElementById('folder').textContent");
  check(typeof folder === 'string' && folder.includes('my-project'), 'the window shows the opened folder', String(folder));

  const changes = await evaluate("document.getElementById('changes-count').textContent");
  check(changes === '1', 'the window counts the changed file', String(changes));

  const isolated = await evaluate("typeof require === 'undefined' && typeof process === 'undefined' && typeof window.tuggo === 'object'");
  check(isolated === true, 'the page has no Node.js, only the tuggo bridge');

  const net = await evaluate("fetch('https://example.com').then(() => 'loaded', () => 'blocked')");
  check(net === 'blocked', 'network requests from the page are blocked', String(net));

  check(existsSync(join(profile, 'settings.json')), 'settings went to the throwaway profile, not yours');
  ws.close();
} catch (error) {
  check(false, 'the packaged app runs', error instanceof Error ? error.message : String(error));
} finally {
  if (!exited) {
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else child.kill();
  }
  await waitFor('the app to exit', () => (exited ? true : undefined), 10_000).catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

console.log(failures === 0 ? '\nPackaged app: all checks passed.' : `\nPackaged app: ${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
