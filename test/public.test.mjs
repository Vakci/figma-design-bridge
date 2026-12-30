// Privacy scan: nothing personal may enter a tracked file. Private words (client names, real names)
// live in the untracked .private-words.txt so that this test does not publish them itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const S = '[\\\\/]+'; // one or more slashes or backslashes, so JSON-escaped paths match too
const PATTERNS = [
  ['Windows user path', new RegExp(`[A-Za-z]:${S}Users${S}[^\\\\/\\s"'<>]+`)],
  ['macOS user path', /\/Users\/[A-Za-z0-9._-]+\//],
  ['Linux user path', /\/home\/[A-Za-z0-9._-]+\//],
  ['64-hex secret', /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i],
];
const EMAIL = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g; // alphabetic TLD, so name@1.2.3 is not an address
const EMAIL_OK = /@(users\.noreply\.github\.com|noreply\.github\.com|example\.(com|org))$/i;

const privateWords = () => {
  const file = new URL('.private-words.txt', root);
  return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean) : [];
};

export function findings(text, words = []) {
  const found = PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  if ((text.match(EMAIL) || []).some(address => !EMAIL_OK.test(address))) found.push('email address');
  const lower = text.toLowerCase();
  if (words.some(word => lower.includes(word))) found.push('private word');
  return found;
}

test('scan catches each kind of private data', () => {
  const bs = String.fromCharCode(92);
  assert.deepEqual(findings(['C:', 'Users', 'someone', 'x'].join(bs)), ['Windows user path']);
  assert.deepEqual(findings(['C:', 'Users', 'someone', 'x'].join(bs + bs)), ['Windows user path']);
  assert.ok(findings('C:/' + 'Users/someone/x').includes('Windows user path'));
  assert.deepEqual(findings('see /' + 'Users/someone/x'), ['macOS user path']);
  assert.deepEqual(findings('/' + 'home/someone/x'), ['Linux user path']);
  assert.deepEqual(findings('ab'.repeat(32)), ['64-hex secret']);
  assert.deepEqual(findings('someone' + '@' + 'mail.net'), ['email address']);
  assert.deepEqual(findings('1+user@users.noreply.github.com and a@example.com'), []);
  assert.deepEqual(findings('The Client Name brief', ['client name']), ['private word']);
  assert.deepEqual(findings('plugin-react@4.3.1'), []);
});

test('tracked files contain no private data', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(files.length > 0, 'git lists no files');
  const words = privateWords();
  const problems = [];
  for (const file of files) {
    const bytes = readFileSync(new URL(file, root));
    if (bytes.includes(0)) continue; // binary
    for (const kind of findings(bytes.toString('utf8'), words)) problems.push(`${file}: ${kind}`);
  }
  assert.deepEqual(problems, []);
});
