// The window's page is served from a private scheme, tuggo://app/…, instead of
// file://. Electron's security checklist recommends this: a file:// page could
// read any file on the computer, while tuggo://app/ can only reach the files in
// the renderer folder. It also lets the GrantFileProtocolExtraPrivileges fuse
// stay off in the packaged app. No Electron imports here, so it can be tested.

import { extname, relative, resolve, sep } from 'node:path';

export const SCHEME = 'tuggo';
export const ORIGIN = `${SCHEME}://app`;
export const INDEX_URL = `${ORIGIN}/index.html`;

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** The file inside `root` that a tuggo://app/… URL names, or null for anything else. */
export function assetPath(root: string, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:` || parsed.host.toLowerCase() !== 'app' || parsed.username || parsed.password || parsed.port) return null;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (path.includes('\0') || path.includes('\\')) return null;
  const base = resolve(root);
  const file = resolve(base, `.${path}`);
  const rel = relative(base, file);
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`) || resolve(base, rel) !== file) return null;
  return TYPES[extname(file).toLowerCase()] ? file : null;
}

export function contentType(file: string): string {
  return TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
}
