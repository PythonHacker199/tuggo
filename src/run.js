// The only place PushPilot runs other programs.
//
// Safety rules enforced here:
//  - commands are started with shell:false, so user text (commit messages,
//    repo names, paths) is always a plain argument and can never inject
//    another command;
//  - every change goes through step()/change(), which print exactly what will
//    happen and ask first (or only print, in --dry-run mode).

import { spawn } from 'node:child_process';
import { c, confirm, confirmTyped, closePrompts, indent } from './ui.js';

/** Quote one argument for display only. */
export function quoteArg(arg) {
  const s = String(arg);
  if (s === '') return '""';
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

export function formatCommand(cmd, args = []) {
  return [cmd, ...args].map(quoteArg).join(' ');
}

/**
 * Run a program and wait for it.
 * mode: 'capture' – quiet, collect output
 *       'tee'     – show output live and collect it
 *       'inherit' – fully interactive (installers, browser sign-in)
 * Resolves to { code, stdout, stderr, notFound? }. Never rejects.
 */
export function run(cmd, args = [], { cwd, env, input, mode = 'capture' } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    const stdio = mode === 'inherit' ? 'inherit' : [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'];
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: env ? { ...process.env, ...env } : process.env,
        shell: false,
        windowsHide: true,
        stdio,
      });
    } catch (error) {
      finish({ code: -1, stdout: '', stderr: error.message, notFound: error.code === 'ENOENT' });
      return;
    }

    if (mode !== 'inherit') {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        out += d;
        if (mode === 'tee') process.stdout.write(d);
      });
      child.stderr.on('data', (d) => {
        err += d;
        if (mode === 'tee') process.stderr.write(d);
      });
      if (input != null) child.stdin.end(input);
    }

    child.on('error', (error) =>
      finish({ code: -1, stdout: out, stderr: err || error.message, notFound: error.code === 'ENOENT' }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: out, stderr: err }));
  });
}

/**
 * Create the runner every command uses.
 *   check()  – read-only queries, always run, never ask
 *   step()   – runs a command that changes something, after asking
 *   change() – a non-command change (e.g. editing .gitignore), after asking
 */
export function createRunner({ cwd = process.cwd(), dryRun = false, assumeYes = false } = {}) {
  const runner = {
    cwd,
    dryRun,
    assumeYes,

    check(cmd, args = [], options = {}) {
      return run(cmd, args, { cwd: runner.cwd, ...options });
    },

    async step({ title, why, cmd, args = [], note, mode = 'tee', input, env, risky = null, before }) {
      console.log('');
      console.log(`${c.cyan('▸')} ${c.bold(title)}`);
      if (why) console.log(c.dim(indent(why, 2)));
      console.log(`  ${c.yellow('$')} ${formatCommand(cmd, args)}`);
      if (note) console.log(c.dim(indent(note, 4)));

      if (runner.dryRun) {
        console.log(c.dim('  (dry run – not executed)'));
        return { code: 0, stdout: '', stderr: '', dryRun: true };
      }

      let approved;
      if (risky) approved = await confirmTyped(risky.question, risky.word ?? 'yes');
      else approved = runner.assumeYes ? true : await confirm('Run this?');
      if (!approved) {
        console.log(c.dim('  Skipped – nothing was changed.'));
        return { code: null, stdout: '', stderr: '', skipped: true };
      }

      if (before) await before();
      if (mode === 'inherit') closePrompts();
      const result = await run(cmd, args, { cwd: runner.cwd, mode, input, env });

      if (result.code === 0) {
        console.log(c.green('  ✓ Done'));
      } else if (result.notFound) {
        console.log(c.red(`  ✗ Could not start "${cmd}". Is it installed and on your PATH?`));
      } else {
        console.log(c.red(`  ✗ Failed (exit code ${result.code})`));
        if (mode === 'capture' && result.stderr.trim()) console.log(indent(result.stderr.trim()));
      }
      return result;
    },

    async change({ title, why, preview = [], apply }) {
      console.log('');
      console.log(`${c.cyan('▸')} ${c.bold(title)}`);
      if (why) console.log(c.dim(indent(why, 2)));
      for (const line of preview) console.log(`  ${c.yellow('+')} ${line}`);

      if (runner.dryRun) {
        console.log(c.dim('  (dry run – not changed)'));
        return { dryRun: true };
      }
      const approved = runner.assumeYes ? true : await confirm('Make this change?');
      if (!approved) {
        console.log(c.dim('  Skipped – nothing was changed.'));
        return { skipped: true };
      }
      await apply();
      console.log(c.green('  ✓ Done'));
      return { done: true };
    },
  };
  return runner;
}
