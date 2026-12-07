// Secret scanner: finds files and text that look like passwords, keys or
// tokens BEFORE they are committed.
//
// - High severity = a known token format or a private-key file. Blocks the commit.
// - Warn severity = looks like a hard-coded password. Asks the user.
// - Values are always masked in output; a full secret is never printed.
// - A line containing "pushpilot:allow" is skipped (for known false alarms).

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { c } from './ui.js';

export const MAX_SCAN_BYTES = 1024 * 1024;

const SAFE_SUFFIX = /\.(example|sample|template|dist|defaults?)$/i;

const FILE_RULES = [
  {
    severity: 'high',
    reason: 'Environment file (.env) – usually holds passwords and API keys',
    test: (n) => (/^\.env(\..+)?$/i.test(n) || /\.env$/i.test(n)) && !SAFE_SUFFIX.test(n),
  },
  {
    severity: 'high',
    reason: 'Private key or certificate file',
    test: (n) => /\.(pem|key|p12|pfx|keystore|jks|ppk)$/i.test(n),
  },
  {
    severity: 'high',
    reason: 'SSH private key',
    test: (n) => /^id_(rsa|dsa|ecdsa|ed25519)$/i.test(n),
  },
  {
    severity: 'high',
    reason: 'Cloud credentials file',
    test: (n) => /^(credentials|client_secret[^/\\]*|service[-_]?account[^/\\]*)\.json$/i.test(n),
  },
  {
    severity: 'high',
    reason: 'Saved Git/HTTP passwords',
    test: (n) => /^\.(git-credentials|netrc)$/i.test(n),
  },
  {
    severity: 'high',
    reason: 'Terraform state – often contains secrets',
    test: (n) => /^terraform\.tfstate(\.backup)?$/i.test(n),
  },
  {
    severity: 'warn',
    reason: 'Package-manager config – can contain auth tokens',
    test: (n) => /^\.(npmrc|pypirc)$/i.test(n),
  },
];

// Every regex must have the g flag (used with matchAll).
const CONTENT_RULES = [
  { id: 'private-key', name: 'Private key', severity: 'high', showMatch: true,
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'aws-access-key', name: 'AWS access key ID', severity: 'high',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'github-token', name: 'GitHub token', severity: 'high',
    re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { id: 'github-pat', name: 'GitHub fine-grained token', severity: 'high',
    re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { id: 'slack-token', name: 'Slack token', severity: 'high',
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'google-api-key', name: 'Google API key', severity: 'high',
    re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { id: 'stripe-live-key', name: 'Stripe live secret key', severity: 'high',
    re: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}/g },
  { id: 'anthropic-key', name: 'Anthropic API key', severity: 'high',
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'openai-key', name: 'OpenAI API key', severity: 'high',
    re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { id: 'npm-token', name: 'npm token', severity: 'high',
    re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'npmrc-auth', name: 'Registry auth token', severity: 'high',
    re: /_authToken\s*=\s*(?<secret>[^\s$][^\s]{7,})/g },
  { id: 'url-password', name: 'Password inside a connection URL', severity: 'warn',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:(?<secret>[^\s@/]{3,})@/gi },
  { id: 'generic-secret', name: 'Possible hard-coded password or key', severity: 'warn',
    re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'](?<secret>[^"'\s]{8,})["']/gi },
];

// Obvious placeholders are not secrets.
const PLACEHOLDER = /(your[_-]?|example|placeholder|changeme|change_me|xxxxx|dummy|redacted|<|>|\$\{|\{\{|\*\*\*)/i;

export function fileBaseName(path) {
  return String(path).split(/[\\/]/).pop();
}

export function mask(value) {
  const s = String(value);
  if (s.length <= 4) return '****';
  return s.slice(0, 4) + '*'.repeat(Math.min(s.length - 4, 12));
}

/** Check a file name. Returns a finding or null. */
export function checkFileName(path) {
  const name = fileBaseName(path);
  for (const rule of FILE_RULES) {
    if (rule.test(name)) {
      return { file: path, line: null, rule: 'risky-file', name: rule.reason, severity: rule.severity, preview: name };
    }
  }
  return null;
}

export function isRiskyFileName(path) {
  const finding = checkFileName(path);
  return Boolean(finding && finding.severity === 'high');
}

/** Scan text content. Returns a list of findings with masked previews. */
export function scanText(file, text) {
  const findings = [];
  if (!text) return findings;
  const lines = String(text).split(/\r?\n/);

  lines.forEach((lineText, index) => {
    if (lineText.includes('pushpilot:allow')) return;
    const lineFindings = [];
    for (const rule of CONTENT_RULES) {
      for (const match of lineText.matchAll(rule.re)) {
        const value = match.groups?.secret ?? match[0];
        if (!rule.showMatch && PLACEHOLDER.test(value)) continue;
        if (/^(.)\1+$/.test(value)) continue; // "aaaaaaaa", "********"
        lineFindings.push({
          file,
          line: index + 1,
          rule: rule.id,
          name: rule.name,
          severity: rule.severity,
          preview: rule.showMatch ? match[0] : mask(value),
        });
      }
    }
    // If a line already has a real token, don't also report the generic warning.
    const hasHigh = lineFindings.some((f) => f.severity === 'high');
    findings.push(...(hasHigh ? lineFindings.filter((f) => f.severity === 'high') : lineFindings));
  });
  return findings;
}

/** Files currently staged for the next commit (added, copied, modified, renamed). */
export async function listStaged(runner) {
  const result = await runner.check('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
  if (result.code !== 0) throw new Error(`Could not list staged files: ${result.stderr.trim()}`);
  return result.stdout.split('\0').filter(Boolean);
}

/** Scan exactly what will be committed (the staged version of each file). */
export async function scanStaged(runner) {
  const files = await listStaged(runner);
  const findings = [];
  const skipped = [];
  for (const file of files) {
    const nameHit = checkFileName(file);
    if (nameHit) findings.push(nameHit);

    const size = await runner.check('git', ['cat-file', '-s', `:${file}`]);
    if (size.code !== 0) {
      skipped.push({ file, reason: 'could not read' });
      continue;
    }
    if (Number(size.stdout.trim()) > MAX_SCAN_BYTES) {
      skipped.push({ file, reason: 'larger than 1 MB' });
      continue;
    }
    const blob = await runner.check('git', ['cat-file', 'blob', `:${file}`]);
    if (blob.code !== 0) {
      skipped.push({ file, reason: 'could not read' });
      continue;
    }
    if (blob.stdout.includes('\u0000')) {
      skipped.push({ file, reason: 'binary' });
      continue;
    }
    findings.push(...scanText(file, blob.stdout));
  }
  return { files, findings, skipped };
}

/** Scan files on disk (used by --dry-run, where nothing is staged yet). */
export function scanWorkingFiles(root, paths) {
  const findings = [];
  const skipped = [];
  for (const file of paths) {
    const nameHit = checkFileName(file);
    if (nameHit) findings.push(nameHit);
    const full = join(root, file);
    try {
      const info = statSync(full);
      if (!info.isFile()) continue;
      if (info.size > MAX_SCAN_BYTES) {
        skipped.push({ file, reason: 'larger than 1 MB' });
        continue;
      }
      const text = readFileSync(full, 'utf8');
      if (text.includes('\u0000')) {
        skipped.push({ file, reason: 'binary' });
        continue;
      }
      findings.push(...scanText(file, text));
    } catch {
      // Deleted files have nothing to scan.
    }
  }
  return { files: paths, findings, skipped };
}

export function printFindings(findings) {
  for (const f of findings) {
    const icon = f.severity === 'high' ? c.red('✗') : c.yellow('!');
    const where = f.line ? `${f.file}:${f.line}` : f.file;
    console.log(`  ${icon} ${c.bold(where)}  ${f.name}  ${c.dim(f.preview)}`);
  }
}
