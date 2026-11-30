// kit/prettier-changed.cjs: only the lines a ticket added count, and a worktree without prettier cannot be checked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { addedLines, rewritten, main } = require('../prettier-changed.cjs');

test('added lines come from the new side of each -U0 hunk', () => {
  const diff = ['diff --git a/x b/x', '@@ -3,0 +4,2 @@', '+a', '+b', '@@ -10 +12 @@', '-c', '+d', '@@ -20,2 +21,0 @@', '-e', '-f'].join('\n');
  assert.deepStrictEqual([...addedLines(diff)].sort((a, b) => a - b), [4, 5, 12]);
});

test('rewritten lists the lines prettier changes or removes, not the ones it keeps', () => {
  assert.deepStrictEqual(rewritten(['a', 'b  ', 'c'], ['a', 'b', 'c']), [2]);
  assert.deepStrictEqual(rewritten(['a', 'x', 'c'], ['a', 'c']), [2]);
  assert.deepStrictEqual(rewritten(['a', 'b'], ['a', 'b']), []);
  assert.deepStrictEqual(rewritten(['f(a,', 'b)'], ['f(a, b)']), [1, 2]);
});

test('no base, or a worktree without prettier, exits 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prettier-changed-'));
  const cwd = process.cwd();
  const err = process.stderr.write;
  try {
    execFileSync('git', ['init', '-q', '-b', 'develop'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'a.ts'), 'const a = 1\n');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', 'a.ts'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], { cwd: dir });
    process.stderr.write = () => true;
    assert.strictEqual(main([]), 2);
    process.chdir(dir);
    assert.strictEqual(main(['develop']), 2);
  } finally {
    process.stderr.write = err;
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
