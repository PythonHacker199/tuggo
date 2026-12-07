// Terminal prompts and colours. No dependencies.
//
// Answers are read line by line through one readline interface. Lines that
// arrive before a question is asked (piped input, type-ahead) are buffered,
// so scripted runs and tests work the same way as interactive ones.

import readline from 'node:readline';
import { stdin, stdout } from 'node:process';

const colorOn = Boolean(stdout.isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
const paint = (code) => (text) => (colorOn ? `\x1b[${code}m${text}\x1b[0m` : String(text));

export const c = {
  bold: paint(1),
  dim: paint(2),
  red: paint(31),
  green: paint(32),
  yellow: paint(33),
  cyan: paint(36),
};

export const icons = {
  ok: c.green('✓'),
  warn: c.yellow('!'),
  fail: c.red('✗'),
  info: c.cyan('i'),
  step: c.cyan('▸'),
};

/** Thrown when the user cancels or input ends. The CLI turns it into a clean exit. */
export class AbortError extends Error {
  constructor(message = 'Cancelled.') {
    super(message);
    this.name = 'AbortError';
  }
}

let rl = null;
let pending = null;
const buffered = [];
let inputEnded = false;
let closingOnPurpose = false;

function ensureInterface() {
  if (rl) return;
  rl = readline.createInterface({
    input: stdin,
    output: stdout,
    terminal: Boolean(stdin.isTTY && stdout.isTTY),
  });
  rl.on('line', (line) => {
    if (pending) {
      const resolve = pending;
      pending = null;
      resolve(line);
    } else {
      buffered.push(line);
    }
  });
  rl.on('close', () => {
    if (!closingOnPurpose) inputEnded = true;
    closingOnPurpose = false;
    rl = null;
    if (pending) {
      const resolve = pending;
      pending = null;
      resolve(null);
    }
  });
  rl.on('SIGINT', () => {
    stdout.write('\nCancelled.\n');
    process.exit(130);
  });
}

/**
 * Release the terminal. Call this before starting a fully interactive child
 * process (installers, `gh auth login`) and before the program exits.
 */
export function closePrompts() {
  if (rl) {
    closingOnPurpose = true;
    rl.close();
  }
}

async function readLine(promptText) {
  if (!inputEnded) ensureInterface();
  if (rl) {
    rl.setPrompt(promptText);
    rl.prompt();
  } else {
    stdout.write(promptText);
  }

  let line;
  if (buffered.length) line = buffered.shift();
  else if (inputEnded) line = null;
  else line = await new Promise((resolve) => { pending = resolve; });

  if (line === null) {
    stdout.write('\n');
    throw new AbortError('Input ended before an answer was given.');
  }
  // When answers are piped in they are not echoed; print them so logs read well.
  if (!stdin.isTTY) stdout.write(`${line}\n`);
  return line.trim();
}

export async function ask(question, { defaultValue, validate, allowEmpty = false } = {}) {
  for (;;) {
    const hint = defaultValue ? c.dim(` [${defaultValue}]`) : '';
    let answer = await readLine(`${c.cyan('?')} ${question}${hint} `);
    if (!answer && defaultValue !== undefined) answer = defaultValue;
    if (!answer && !allowEmpty) {
      console.log(c.yellow('  Please type an answer (or press Ctrl+C to quit).'));
      continue;
    }
    if (validate) {
      const problem = validate(answer);
      if (problem) {
        console.log(c.yellow(`  ${problem}`));
        continue;
      }
    }
    return answer;
  }
}

export async function confirm(question, { defaultYes = true } = {}) {
  const hint = defaultYes ? 'Y/n' : 'y/N';
  for (;;) {
    const answer = (await readLine(`${c.cyan('?')} ${question} ${c.dim(`(${hint})`)} `)).toLowerCase();
    if (!answer) return defaultYes;
    if (answer === 'y' || answer === 'yes') return true;
    if (answer === 'n' || answer === 'no') return false;
    console.log(c.yellow('  Please answer y or n.'));
  }
}

/** For risky changes: the user must type an exact word. Anything else cancels. */
export async function confirmTyped(question, word) {
  const answer = await readLine(
    `${c.cyan('?')} ${question} ${c.dim(`Type "${word}" to continue (anything else cancels):`)} `,
  );
  return answer === word;
}

export async function choose(question, options, { defaultIndex = 0 } = {}) {
  console.log(`${c.cyan('?')} ${question}`);
  options.forEach((option, i) => {
    const hint = option.hint ? c.dim(`  ${option.hint}`) : '';
    console.log(`  ${c.bold(String(i + 1))}) ${option.label}${hint}`);
  });
  for (;;) {
    const answer = await readLine(`  ${c.dim(`Choose 1-${options.length} [${defaultIndex + 1}]:`)} `);
    if (!answer) return options[defaultIndex].value;
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1].value;
    console.log(c.yellow(`  Please type a number from 1 to ${options.length}.`));
  }
}

/**
 * Parse "1,3,5-8" into zero-based indexes. Returns null if anything is
 * invalid or out of range (1..max).
 */
export function parseSelection(text, max) {
  const picked = new Set();
  const parts = String(text).split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const part of parts) {
    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from < 1 || to > max || from > to) return null;
      for (let n = from; n <= to; n++) picked.add(n - 1);
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n < 1 || n > max) return null;
      picked.add(n - 1);
    } else {
      return null;
    }
  }
  return [...picked].sort((a, b) => a - b);
}

export function heading(text) {
  console.log('');
  console.log(c.bold(text));
}

export function indent(text, spaces = 4) {
  const pad = ' '.repeat(spaces);
  return String(text).split(/\r?\n/).map((line) => pad + line).join('\n');
}
