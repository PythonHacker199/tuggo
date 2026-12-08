// UI smoke test, run inside Electron by scripts/smoke.ts (never part of the
// shipped app). It drives the real window the way a person would – clicking
// buttons, typing into dialogs – and checks what the page shows.

import { app } from 'electron';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from './main.ts';

const folder = process.env.TUGGO_SMOKE_REPO;
const secret = process.env.TUGGO_SMOKE_SECRET ?? '';
/** Optional: a folder to save screenshots of each screen into. */
const shots = process.env.TUGGO_SMOKE_SHOTS;
app.setPath('userData', mkdtempSync(join(tmpdir(), 'tuggo-smoke-profile-')));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string): void => {
  results.push({ name, ok, ...(detail ? { detail } : {}) });
};

function finish(code: number): void {
  for (const r of results) console.log(`${r.ok ? '  ✓' : '  ✗'} ${r.name}${r.ok || !r.detail ? '' : ` – ${r.detail}`}`);
  console.log(`SMOKE ${code === 0 ? 'PASS' : 'FAIL'} ${results.filter((r) => r.ok).length}/${results.length}`);
  app.exit(code);
}

setTimeout(() => {
  check('finished in time', false, 'timed out after 90 s');
  finish(1);
}, 90_000).unref();

async function main(): Promise<void> {
  if (!folder) throw new Error('TUGGO_SMOKE_REPO is not set');
  const { window, ready } = await startApp({ folder, show: process.env.TUGGO_SMOKE_SHOW === '1' });
  await ready;

  const js = <T>(code: string): Promise<T> => window.webContents.executeJavaScript(code, true) as Promise<T>;
  const waitFor = async (expr: string, what: string, ms = 20_000): Promise<void> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js<boolean>(`Boolean(${expr})`)) return;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for ${what}`);
  };
  const click = (selector: string) => js<void>(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const text = (selector: string) => js<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const modalKind = () => js<string | null>(`document.getElementById('modal')?.dataset.kind ?? null`);
  const waitModal = (kind: string) => waitFor(`document.getElementById('modal')?.dataset.kind === ${JSON.stringify(kind)}`, `a "${kind}" dialog`);
  const waitIdle = () => waitFor(`!document.getElementById('modal') && document.getElementById('busy').hidden`, 'the workflow to finish');
  const shot = async (name: string): Promise<void> => {
    if (!shots) return;
    await sleep(150);
    writeFileSync(join(shots, `${name}.png`), (await window.webContents.capturePage()).toPNG());
  };
  const typeInto = (value: string) =>
    js<void>(`(() => { const i = document.getElementById('modal-input'); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input')); })()`);

  // --- The window is locked down -------------------------------------------
  check('window has no Node.js', await js<boolean>(`typeof require === 'undefined' && typeof process === 'undefined'`));
  check('only the tuggo bridge is exposed', await js<boolean>(`typeof window.tuggo === 'object' && typeof window.tuggo.run === 'function' && typeof window.ipcRenderer === 'undefined'`));
  check('network requests are blocked', await js<boolean>(`fetch('https://example.com/').then(() => false, () => true)`));
  check('unknown actions are refused', await js<boolean>(`window.tuggo.run('rm -rf', 'x').then((r) => r.ok === false && r.message === 'Unknown action.')`));
  check('diff of a file outside the changes is refused', await js<boolean>(`window.tuggo.diff('../../outside.txt').then((r) => r === null)`));

  // --- Overview ---------------------------------------------------------------
  await waitFor(`document.getElementById('next-reason')`, 'the overview');
  check('overview shows the next step', (await text('#next-reason')).includes('not saved'), await text('#next-reason'));
  await shot('1-overview');
  check('top bar shows the branch', (await text('#branch')).startsWith('main'), await text('#branch'));

  // --- Changes: suggestion and masked diff -----------------------------------
  await click('[data-view="changes"]');
  await waitFor(`document.getElementById('suggestion')`, 'the suggested commit message');
  check('changes view suggests a commit message', (await text('#suggestion')).length > 3, await text('#suggestion'));
  await click('[data-path="config.js"]');
  await waitFor(`document.getElementById('diff-text')`, 'the diff');
  const diff = await text('#diff-text');
  await shot('2-changes');
  check('diff shows the change', diff.includes('+const key'), diff.slice(0, 200));
  check('diff masks the secret', secret.length > 0 && !diff.includes(secret), 'full secret visible in the diff');

  // --- Branches: create via two dialogs (name, then approval) ----------------
  await click('[data-view="branches"]');
  await waitFor(`document.querySelector('[data-action="branch.create"]')`, 'the branches view');
  await click('[data-action="branch.create"]');
  await waitModal('input');
  await typeInto('has space');
  await click('[data-answer="ok"]');
  await waitFor(`document.getElementById('modal-error')`, 'the validation message');
  check('invalid branch name is explained', (await text('#modal-error')).includes('spaces'), await text('#modal-error'));
  await typeInto('smoke-test');
  await click('[data-answer="ok"]');
  await waitModal('approve');
  await shot('3-approval');
  check('approval shows the exact command', (await text('#step-command')) === 'git switch -c smoke-test', await text('#step-command'));
  await click('[data-answer="yes"]');
  await waitIdle();
  await waitFor(`document.querySelector('li.current[data-branch="smoke-test"]')`, 'the new branch to be current');
  check('branch created and switched to', true);

  // --- Switch back with the row's button --------------------------------------
  await click('[data-action="branch.switch"][data-arg="main"]');
  await waitModal('approve');
  await click('[data-answer="yes"]');
  await waitIdle();
  await waitFor(`document.querySelector('li.current[data-branch="main"]')`, 'main to be current again');
  check('switched back to main', true);
  await shot('4-branches');

  // --- Declining an approval changes nothing ----------------------------------
  await click('[data-action="branch.delete"][data-arg="smoke-test"]');
  await waitModal('approve');
  await click('[data-answer="no"]');
  await waitIdle();
  check('declined delete keeps the branch', await js<boolean>(`Boolean(document.querySelector('li[data-branch="smoke-test"]'))`));
  check('no dialog left open', (await modalKind()) === null);

  // --- Command palette ---------------------------------------------------------
  await js<void>(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await waitFor(`document.getElementById('palette-input')`, 'the command palette');
  await shot('5-palette');
  await js<void>(`(() => { const i = document.getElementById('palette-input'); i.value = 'go history'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await waitFor(`document.getElementById('commits')`, 'the history view');
  check('palette opens the history', (await text('#commits')).includes('Initial commit'), await text('#commits'));

  finish(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((error: unknown) => {
  check('ran without errors', false, error instanceof Error ? error.message : String(error));
  finish(1);
});
