// Programs installed after a terminal (or VS Code) started: their folder is in
// the saved PATH but not in the running program's PATH.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunResult } from '../src/exec/run.ts';
import { missingPathEntries, refreshProcessPath, stalePathEntries } from '../src/platform/platform.ts';

test('missingPathEntries finds saved folders this program lacks, once each', () => {
  const current = 'C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Git\\cmd\\';
  const machine = 'C:\\Windows\\system32;C:\\Program Files\\GitHub CLI\\;c:/program files/git/cmd';
  const user = 'C:\\Users\\me\\AppData\\Roaming\\npm;;C:\\program files\\github cli;%USERPROFILE%\\bin';
  assert.deepEqual(missingPathEntries([machine, user], current, 'windows'), [
    'C:\\Program Files\\GitHub CLI\\',
    'C:\\Users\\me\\AppData\\Roaming\\npm',
  ]);
  assert.deepEqual(missingPathEntries([machine], machine, 'windows'), []);
  assert.deepEqual(missingPathEntries(['/usr/local/bin:/opt/x'], '/usr/bin:/usr/local/bin', 'linux'), ['/opt/x']);
});

function registry(machine: string, user: string) {
  return {
    check: async (cmd: string, args: readonly string[] = []): Promise<RunResult> => {
      assert.equal(cmd, 'powershell');
      const script = args.at(-1) ?? '';
      return { code: 0, stdout: `${script.includes("'Machine'") ? machine : user}\r\n`, stderr: '' };
    },
  };
}

test('refreshProcessPath adds only existing saved folders, and only on Windows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tuggo-path-'));
  const saved = process.env['PATH'];
  try {
    const r = registry(`${dir};C:\\does-not-exist-tuggo`, '');
    assert.deepEqual(await stalePathEntries(r, 'linux'), []);
    assert.deepEqual(await stalePathEntries(r, 'windows'), [dir]);
    assert.deepEqual(await refreshProcessPath(r, 'windows'), [dir]);
    assert.ok(process.env['PATH']?.endsWith(dir));
    assert.deepEqual(await refreshProcessPath(r, 'windows'), [], 'nothing new the second time');
  } finally {
    process.env['PATH'] = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
