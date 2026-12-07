// `pushpilot scan` – check staged files for secrets. Read-only.

import { c, icons } from '../ui.js';
import * as git from '../git.js';
import { printFindings, scanStaged } from '../secrets.js';

export async function scan(runner) {
  if (!(await git.gitVersion(runner))) {
    console.log(c.red('Git is not installed or not on your PATH. Run: pushpilot setup'));
    return 1;
  }
  if (!(await git.isRepo(runner))) {
    console.log('This folder is not a Git repository.');
    return 1;
  }
  runner.cwd = await git.repoRoot(runner);

  const { files, findings, skipped } = await scanStaged(runner);
  if (!files.length) {
    console.log('Nothing is staged. Stage files with "git add" first, or use pushpilot push.');
    return 0;
  }
  if (skipped.length) {
    console.log(c.dim(`Skipped ${skipped.length} file(s): ${skipped.map((s) => `${s.file} (${s.reason})`).join(', ')}`));
  }
  if (!findings.length) {
    console.log(`${icons.ok} No secrets found in ${files.length} staged file(s).`);
    return 0;
  }
  printFindings(findings);
  const high = findings.filter((f) => f.severity === 'high').length;
  console.log('');
  if (high) {
    console.log(c.red(`${high} likely secret(s). Do not commit these – unstage with: git restore --staged <file>`));
    return 1;
  }
  console.log(c.yellow('Possible secrets – check them before committing.'));
  return 0;
}
