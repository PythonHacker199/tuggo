// Plain-English explanations for common `git push` failures.

export interface Explanation {
  title: string;
  lines: string[];
}

/** The remote has commits we don't have (safe to fix with pull --rebase). */
export function isRejectedPush(stderr: string): boolean {
  return /\(fetch first\)|\(non-fast-forward\)/i.test(stderr);
}

export function explainPushError(stderr: string): Explanation {
  if (/GH013|push protection|secret/i.test(stderr)) {
    return {
      title: 'GitHub found a secret in your commits and blocked the push (push protection).',
      lines: [
        'Remove the secret from the file, then: git add <file>  and  git commit --amend --no-edit',
        'If it was in an older commit, ask for help before rewriting history. Rotate that key either way.',
      ],
    };
  }
  if (/GH001|exceeds GitHub's file size limit|large files/i.test(stderr)) {
    return {
      title: 'A file is larger than GitHub allows (100 MB).',
      lines: ['Remove it from the commit or use Git LFS: https://git-lfs.com'],
    };
  }
  if (/Authentication failed|could not read Username|403|Permission .*denied|denied to/i.test(stderr)) {
    return {
      title: 'GitHub did not accept your sign-in for this repository.',
      lines: ['Run pushpilot setup (or gh auth login --web), and check you have access to the repo.'],
    };
  }
  if (/Repository not found|does not appear to be a git repository/i.test(stderr)) {
    return {
      title: 'GitHub could not find that repository.',
      lines: ['Check the URL with: git remote -v   (and that you are signed in to the right account)'],
    };
  }
  if (/Could not resolve host|unable to access/i.test(stderr)) {
    return { title: 'Could not reach GitHub.', lines: ['Check your internet connection and try again.'] };
  }
  return { title: 'The push failed.', lines: ['The message from Git is shown above.'] };
}
