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

// macOS and Linux: open the step in a terminal window. These launchers return
// before the step finishes, so the app asks the user when they are done and
// then checks the result itself (e.g. `gh auth status` after sign-in).
// The same allow-list applies: on macOS the words become an AppleScript
// string, and some Linux terminals join their arguments into one command.

export interface TerminalLaunch {
  cmd: string;
  args: string[];
  /** Name to show the user, e.g. "Terminal" or "konsole". */
  name: string;
}

/** Linux terminals in order of preference, and how each is told to run a program. */
export const LINUX_TERMINALS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['gnome-terminal', ['--']],
  ['konsole', ['-e']],
  ['xfce4-terminal', ['-x']],
  ['kitty', []],
  ['alacritty', ['-e']],
  ['xterm', ['-e']],
  ['x-terminal-emulator', ['-e']],
];

/**
 * How to open `cmd args…` in a terminal window on macOS or Linux, or null
 * (unsafe word, Windows, or no known terminal). `has` says whether a program is on PATH.
 */
export function terminalLaunch(platform: string, cmd: string, args: readonly string[], has: (program: string) => boolean): TerminalLaunch | null {
  const words = [cmd, ...args];
  if (!words.every((w) => SAFE_WORD.test(w))) return null;
  if (platform === 'darwin') {
    return {
      cmd: '/usr/bin/osascript',
      args: ['-e', 'tell application "Terminal"', '-e', 'activate', '-e', `do script "${words.join(' ')}"`, '-e', 'end tell'],
      name: 'Terminal',
    };
  }
  if (platform === 'win32') return null;
  const found = LINUX_TERMINALS.find(([program]) => has(program));
  if (!found) return null;
  const [program, prefix] = found;
  return { cmd: program, args: [...prefix, ...words], name: program };
}
