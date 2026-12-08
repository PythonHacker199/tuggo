// Programs that need a console of their own (GitHub sign-in, installers) open
// in a new console window. On Windows that needs `cmd /c start`, so every word
// is checked against a strict allow-list first: no spaces, quotes, %, &, |, <,
// >, ^ or parentheses can reach cmd. The words come from core steps
// (e.g. `gh auth login --web`), never from the window.

const SAFE_WORD = /^[A-Za-z0-9@+=:,./_-]+$/;

/** The cmd.exe command line that runs `cmd args…` in a new console and waits, or null if a word is unsafe. */
export function consoleCommandLine(cmd: string, args: readonly string[]): string | null {
  const words = [cmd, ...args];
  if (!words.every((w) => SAFE_WORD.test(w))) return null;
  return `/d /c start "Tuggo" /wait ${words.join(' ')}`;
}
