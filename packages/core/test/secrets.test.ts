import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFileName, isRiskyFileName, mask, scanText } from '../src/safety/secrets.ts';

// Fake tokens are assembled at runtime so this file never contains a
// real-looking secret (and GitHub push protection never trips on it).
const fake = {
  'aws-access-key': 'AK' + 'IA' + 'Q'.repeat(16),
  'github-token': 'gh' + 'p_' + 'a1B2'.repeat(9),
  'github-pat': 'github' + '_pat_' + 'A1b'.repeat(10),
  'slack-token': 'xo' + 'xb-' + '1234567890-abcdefghij',
  'google-api-key': 'AI' + 'za' + 'S1t'.repeat(11) + 'Ab',
  'stripe-live-key': 'sk' + '_live_' + 'x9'.repeat(12),
  'anthropic-key': 'sk' + '-ant-' + 'api03-' + 'k7'.repeat(20),
  'openai-key': 'sk' + '-proj-' + 'Zq'.repeat(20),
  'npm-token': 'n' + 'pm_' + 'Ab1'.repeat(12),
};

for (const [rule, token] of Object.entries(fake)) {
  test(`detects ${rule} and masks it`, () => {
    const findings = scanText('config.js', `const key = "${token}";`);
    const hit = findings.find((f) => f.rule === rule);
    assert.ok(hit, `expected ${rule} in ${JSON.stringify(findings)}`);
    assert.equal(hit.severity, 'high');
    assert.equal(hit.line, 1);
    for (const f of findings) assert.ok(!f.preview.includes(token), 'full token must never be shown');
    assert.ok(hit.preview.startsWith(token.slice(0, 4)));
  });
}

test('detects private key blocks', () => {
  for (const kind of ['RSA ', 'OPENSSH ', 'EC ', '', 'ENCRYPTED ']) {
    const text = `-----BEGIN ${kind}PRIVATE` + ' KEY-----\nabc\n';
    const [hit] = scanText('key.txt', text);
    assert.equal(hit?.rule, 'private-key', kind);
  }
});

test('reports the right line number', () => {
  const findings = scanText('a.js', `one\ntwo\nconst t = "${fake['github-token']}";\n`);
  assert.equal(findings[0].line, 3);
});

test('skips lines marked tuggo:allow', () => {
  const findings = scanText('a.js', `const t = "${fake['github-token']}"; // tuggo:allow`);
  assert.equal(findings.length, 0);
});

test('still honours the old pushpilot:allow marker', () => {
  const findings = scanText('a.js', `const t = "${fake['github-token']}"; // ${'pushpilot'}:allow`);
  assert.equal(findings.length, 0);
});

test('ignores obvious placeholders', () => {
  assert.equal(scanText('a', 'AWS_KEY=AKIAIOSFODNN7EXAMPLE').length, 0);
  assert.equal(scanText('a', 'api_key = "your_api_key_here"').length, 0);
  assert.equal(scanText('a', 'password = "********"').length, 0);
  assert.equal(scanText('a', 'password: "${DB_PASSWORD}"').length, 0);
});

test('generic hard-coded password is a warning, not a block', () => {
  const [hit] = scanText('db.js', 'const password = "hunter2hunter2";'); // tuggo:allow (fake value)
  assert.equal(hit.severity, 'warn');
  assert.equal(hit.preview, 'hunt**********');
});

test('a real token on a line hides the generic warning for that line', () => {
  const findings = scanText('a.js', `token = "${fake['github-token']}"`);
  assert.deepEqual(findings.map((f) => f.severity), ['high']);
});

test('normal code has no findings', () => {
  const code = 'export function add(a, b) {\n  return a + b;\n}\nconst skLearn = "sk-learn";\n';
  assert.equal(scanText('math.js', code).length, 0);
});

test('risky file names', () => {
  const risky = ['.env', '.env.local', '.env.production', 'config/.env', 'prod.env', 'id_rsa', 'id_ed25519',
    'server.pem', 'cert.p12', 'credentials.json', 'service-account-prod.json', '.git-credentials', 'terraform.tfstate'];
  for (const name of risky) assert.ok(isRiskyFileName(name), name);

  const fine = ['.env.example', '.env.sample', '.env.template', 'id_rsa.pub', 'package.json', 'README.md', 'src\\env.js', 'environment.ts'];
  for (const name of fine) assert.ok(!isRiskyFileName(name), name);
});

test('.npmrc is a warning, not a block', () => {
  assert.equal(checkFileName('.npmrc')?.severity, 'warn');
  assert.equal(isRiskyFileName('.npmrc'), false);
});

test('mask keeps 4 characters', () => {
  assert.equal(mask('abcdefgh'), 'abcd****');
  assert.equal(mask('abc'), '****');
  assert.equal(mask('a'.repeat(50)).length, 16);
});
