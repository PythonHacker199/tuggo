// Secret and large-file scanner: runs BEFORE anything is committed.
//
// - High severity = a known token format, a private-key file, or a file too
//   large for GitHub. Blocks the commit.
// - Warn severity = looks like a hard-coded password, or a large file. Asks.
// - Values are always masked; a full secret is never returned.
// - A line containing "tuggo:allow" is skipped (for known false alarms).
//   The old "pushpilot:allow" marker (from before the rename) still works.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CanCheck } from '../exec/run.ts';
import type { Finding, ScanReport, Severity } from '../types.ts';

/** tuggo:allow, plus the marker used before the rename. */
const ALLOW_MARKERS = ['tuggo:allow', 'pushpilot' + ':allow'];

export const MAX_SCAN_BYTES = 1024 * 1024;
export const LARGE_FILE_WARN_BYTES = 50 * 1024 * 1024;
export const LARGE_FILE_BLOCK_BYTES = 100 * 1024 * 1024;

const SAFE_SUFFIX = /\.(example|sample|template|dist|defaults?)$/i;

interface FileRule {
  severity: Severity;
  reason: string;
  test: (name: string) => boolean;
}

const FILE_RULES: FileRule[] = [
  {
    severity: 'high',
    reason: 'Environment file (.env) – usually holds passwords and API keys',
    test: (n) => (/^\.env(\..+)?$/i.test(n) || /\.env$/i.test(n)) && !SAFE_SUFFIX.test(n),
  },
  { severity: 'high', reason: 'Private key or certificate file', test: (n) => /\.(pem|key|p12|pfx|keystore|jks|ppk)$/i.test(n) },
  { severity: 'high', reason: 'SSH private key', test: (n) => /^id_(rsa|dsa|ecdsa|ed25519)$/i.test(n) },
  {
    severity: 'high',
    reason: 'Cloud credentials file',
    test: (n) => /^(credentials|client_secret[^/\\]*|service[-_]?account[^/\\]*)\.json$/i.test(n),
  },
  { severity: 'high', reason: 'Saved Git/HTTP passwords', test: (n) => /^\.(git-credentials|netrc)$/i.test(n) },
  { severity: 'high', reason: 'Terraform state – often contains secrets', test: (n) => /^terraform\.tfstate(\.backup)?$/i.test(n) },
  { severity: 'warn', reason: 'Package-manager config – can contain auth tokens', test: (n) => /^\.(npmrc|pypirc)$/i.test(n) },
];

interface ContentRule {
  id: string;
  name: string;
  severity: Severity;
  /** Must have the g flag (used with matchAll). A named group "secret" marks the part to mask. */
  re: RegExp;
  /** Show the match itself (it is a marker, not a secret). */
  showMatch?: boolean;
}

const CONTENT_RULES: ContentRule[] = [
  { id: 'private-key', name: 'Private key', severity: 'high', showMatch: true,
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'aws-access-key', name: 'AWS access key ID', severity: 'high', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'github-token', name: 'GitHub token', severity: 'high', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { id: 'github-pat', name: 'GitHub fine-grained token', severity: 'high', re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { id: 'slack-token', name: 'Slack token', severity: 'high', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'google-api-key', name: 'Google API key', severity: 'high', re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { id: 'stripe-live-key', name: 'Stripe live secret key', severity: 'high', re: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}/g },
  { id: 'anthropic-key', name: 'Anthropic API key', severity: 'high', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'openai-key', name: 'OpenAI API key', severity: 'high', re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { id: 'npm-token', name: 'npm token', severity: 'high', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'npmrc-auth', name: 'Registry auth token', severity: 'high', re: /_authToken\s*=\s*(?<secret>[^\s$][^\s]{7,})/g },
  { id: 'url-password', name: 'Password inside a connection URL', severity: 'warn',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:(?<secret>[^\s@/]{3,})@/gi },
  { id: 'generic-secret', name: 'Possible hard-coded password or key', severity: 'warn',
    re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'](?<secret>[^"'\s]{8,})["']/gi },
];

// Obvious placeholders are not secrets.
const PLACEHOLDER = /(your[_-]?|example|placeholder|changeme|change_me|xxxxx|dummy|redacted|<|>|\$\{|\{\{|\*\*\*)/i;

export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function mask(value: string): string {
  if (value.length <= 4) return '****';
  return value.slice(0, 4) + '*'.repeat(Math.min(value.length - 4, 12));
}

/** Check a file name. Returns a finding or null. */
export function checkFileName(path: string): Finding | null {
  const name = fileBaseName(path);
  for (const rule of FILE_RULES) {
    if (rule.test(name)) {
      return { file: path, line: null, rule: 'risky-file', name: rule.reason, severity: rule.severity, preview: name };
    }
  }
  return null;
}

export function isRiskyFileName(path: string): boolean {
  return checkFileName(path)?.severity === 'high';
}

/** Large-file check (GitHub rejects files over 100 MB). */
export function checkFileSize(file: string, bytes: number): Finding | null {
  const mb = `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes > LARGE_FILE_BLOCK_BYTES) {
    return { file, line: null, rule: 'large-file', name: 'Larger than GitHub allows (100 MB) – use Git LFS', severity: 'high', preview: mb };
  }
  if (bytes > LARGE_FILE_WARN_BYTES) {
    return { file, line: null, rule: 'large-file', name: 'Large file (over 50 MB) – consider Git LFS', severity: 'warn', preview: mb };
  }
  return null;
}

/** Scan text content. Findings carry masked previews only. */
export function scanText(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  if (!text) return findings;

  text.split(/\r?\n/).forEach((lineText, index) => {
    if (ALLOW_MARKERS.some((m) => lineText.includes(m))) return;
    const lineFindings: Finding[] = [];
    for (const rule of CONTENT_RULES) {
      for (const match of lineText.matchAll(rule.re)) {
        const value = match.groups?.['secret'] ?? match[0];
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
    // A real token on the line makes the generic warning redundant.
    const hasHigh = lineFindings.some((f) => f.severity === 'high');
    findings.push(...(hasHigh ? lineFindings.filter((f) => f.severity === 'high') : lineFindings));
  });
  return findings;
}

/**
 * Mask every secret value in a block of text (for example a diff) before it is
 * shown. Private-key bodies are replaced as a whole. Placeholders stay visible.
 */
export function maskSecrets(text: string): string {
  let inKey = false;
  return text.split('\n').map((line) => {
    if (inKey) {
      if (/-----END [A-Z0-9 ]*PRIVATE KEY/.test(line)) inKey = false;
      else return line.replace(/^([+\- ]?).*$/, '$1[private key hidden by Tuggo]');
    }
    if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY/.test(line)) inKey = true;
    let masked = line;
    for (const rule of CONTENT_RULES) {
      if (rule.showMatch) continue;
      masked = masked.replace(rule.re, (match: string, ...rest: unknown[]) => {
        const groups = rest.at(-1);
        const secret = typeof groups === 'object' && groups !== null ? (groups as Record<string, string | undefined>)['secret'] : undefined;
        const value = secret ?? match;
        if (PLACEHOLDER.test(value) || /^(.)\1+$/.test(value)) return match;
        return match.replace(value, mask(value));
      });
    }
    return masked;
  }).join('\n');
}

/** Files staged for the next commit (added, copied, modified, renamed). */
export async function listStaged(repo: CanCheck): Promise<string[]> {
  const result = await repo.check('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
  if (result.code !== 0) throw new Error(`Could not list staged files: ${result.stderr.trim()}`);
  return result.stdout.split('\0').filter(Boolean);
}

/** Scan exactly what will be committed: the staged version of each file. */
export async function scanStaged(repo: CanCheck): Promise<ScanReport> {
  const files = await listStaged(repo);
  const findings: Finding[] = [];
  const skipped: ScanReport['skipped'] = [];

  for (const file of files) {
    const nameHit = checkFileName(file);
    if (nameHit) findings.push(nameHit);

    const size = await repo.check('git', ['cat-file', '-s', `:${file}`]);
    if (size.code !== 0) {
      skipped.push({ file, reason: 'could not read' });
      continue;
    }
    const bytes = Number(size.stdout.trim());
    const sizeHit = checkFileSize(file, bytes);
    if (sizeHit) findings.push(sizeHit);
    if (bytes > MAX_SCAN_BYTES) {
      skipped.push({ file, reason: 'larger than 1 MB' });
      continue;
    }

    const blob = await repo.check('git', ['cat-file', 'blob', `:${file}`]);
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

/** Scan files on disk (used by dry runs, where nothing is staged yet). */
export function scanWorkingFiles(root: string, paths: readonly string[]): ScanReport {
  const findings: Finding[] = [];
  const skipped: ScanReport['skipped'] = [];
  for (const file of paths) {
    const nameHit = checkFileName(file);
    if (nameHit) findings.push(nameHit);
    try {
      const info = statSync(join(root, file));
      if (!info.isFile()) continue;
      const sizeHit = checkFileSize(file, info.size);
      if (sizeHit) findings.push(sizeHit);
      if (info.size > MAX_SCAN_BYTES) {
        skipped.push({ file, reason: 'larger than 1 MB' });
        continue;
      }
      const text = readFileSync(join(root, file), 'utf8');
      if (text.includes('\u0000')) {
        skipped.push({ file, reason: 'binary' });
        continue;
      }
      findings.push(...scanText(file, text));
    } catch {
      // Deleted files have nothing to scan.
    }
  }
  return { files: [...paths], findings, skipped };
}
