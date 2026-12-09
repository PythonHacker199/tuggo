// The tuggo://app/ scheme may only ever reach files in the renderer folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { assetPath, contentType, INDEX_URL } from '../src/assets.ts';

const root = resolve('/app/dist/renderer');

test('assetPath serves the page and its files', () => {
  assert.equal(assetPath(root, INDEX_URL), join(root, 'index.html'));
  assert.equal(assetPath(root, 'tuggo://app/app.js'), join(root, 'app.js'));
  assert.equal(assetPath(root, 'tuggo://app/styles.css?v=1#x'), join(root, 'styles.css'));
  assert.equal(assetPath(root, 'tuggo://APP/logo.svg'), join(root, 'logo.svg'));
});

test('assetPath refuses anything outside the renderer folder', () => {
  for (const url of [
    'tuggo://app/../app.mjs',
    'tuggo://app/%2e%2e/app.mjs',
    'tuggo://app/%2e%2e%2fapp.mjs',
    'tuggo://app/..%5capp.mjs',
    'tuggo://app/%5c..%5c..%5cwindows%5cwin.ini',
    'tuggo://app/C:/Windows/win.ini',
    'tuggo://app/',
    'tuggo://app',
    'tuggo://app/index.html%00.png',
    'tuggo://app/%E0%A4%A',
  ]) {
    assert.equal(assetPath(root, url), null, url);
  }
});

test('assetPath refuses other schemes, hosts and file types', () => {
  for (const url of [
    'file:///app/dist/renderer/index.html',
    'https://app/index.html',
    'tuggo://evil/index.html',
    'tuggo://user:pw@app/index.html',
    'tuggo://app:8080/index.html',
    'tuggo://app/preload.cjs',
    'tuggo://app/app.js.map',
    'tuggo://app/settings.json',
    'not a url',
  ]) {
    assert.equal(assetPath(root, url), null, url);
  }
});

test('contentType', () => {
  assert.match(contentType('index.html'), /^text\/html/);
  assert.match(contentType('app.js'), /^text\/javascript/);
  assert.equal(contentType('logo.svg'), 'image/svg+xml');
  assert.equal(contentType('x.bin'), 'application/octet-stream');
});
