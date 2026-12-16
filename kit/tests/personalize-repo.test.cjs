'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'linux', 'personalize.sh');
const hasBash = (() => { try { execFileSync('bash', ['-c', 'true'], { stdio: 'ignore' }); return true; } catch { return false; } })();

// The repo step's functions, from track_branch up to install_pinned, run against a throwaway origin and checkout.
function repoStep() {
  const lines = fs.readFileSync(SCRIPT, 'utf8').split('\n');
  const start = lines.findIndex((l) => l.startsWith('track_branch()'));
  const end = lines.findIndex((l) => l.startsWith('install_pinned()'));
  return lines.slice(start, end).join('\n');
}

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=stable', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccfg-repo-'));
  const origin = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  const repo = path.join(root, 'repo');
  git(root, 'init', '-q', '--bare', origin);
  git(root, 'clone', '-q', origin, seed);
  fs.mkdirSync(path.join(seed, 'agents'));
  fs.writeFileSync(path.join(seed, 'agents', 'video.md'), 'step 1\nstep 2 old\nstep 3\n');
  fs.writeFileSync(path.join(seed, 'versions.env'), 'A=1\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'one');
  git(seed, 'push', '-q', 'origin', 'HEAD:stable');
  git(root, 'clone', '-q', '-b', 'stable', origin, repo);
  return { root, seed, repo, local: path.join(root, 'local') };
}

function run({ repo }) {
  const body = `${repoStep()}\nnote() { echo "NOTE $*"; }\ns_repo; echo "RC $?"`;
  return execFileSync('bash', ['-c', `export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=false; CCFG_REPO="$1"; CCFG_BRANCH=stable; DRY=0; ${body}`, 'x', repo], { encoding: 'utf8' });
}

function push(seed, message) {
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', message);
  git(seed, 'push', '-q', 'origin', 'HEAD:stable');
}

const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('a pull keeps local edits over upstream and takes every other upstream change', { skip: !hasBash }, () => {
  const s = setup();
  fs.writeFileSync(path.join(s.repo, 'agents', 'video.md'), 'step 1\nstep 2 local\nstep 3\n');
  fs.writeFileSync(path.join(s.repo, 'versions.env'), 'A=1\nFFMPEG=1\n');
  fs.mkdirSync(path.join(s.repo, 'skills'));
  fs.writeFileSync(path.join(s.repo, 'skills', 'SKILL.md'), 'local skill\n');
  fs.writeFileSync(path.join(s.seed, 'agents', 'video.md'), 'step 0\nstep 1\nstep 2 new\nstep 3\n');
  fs.mkdirSync(path.join(s.seed, 'skills'));
  fs.writeFileSync(path.join(s.seed, 'skills', 'SKILL.md'), 'upstream skill\n');
  fs.writeFileSync(path.join(s.seed, 'new.md'), 'upstream only\n');
  push(s.seed, 'two');

  const out = run(s);
  assert.match(out, /RC 0/);
  assert.match(out, /local edits committed and kept over upstream: .*agents\/video\.md/);
  assert.equal(git(s.repo, 'merge-base', '--is-ancestor', 'origin/stable', 'HEAD'), '');
  assert.equal(read(s.repo, 'agents', 'video.md'), 'step 0\nstep 1\nstep 2 local\nstep 3\n', 'local hunk wins, upstream hunk elsewhere arrives');
  assert.equal(read(s.repo, 'versions.env'), 'A=1\nFFMPEG=1\n');
  assert.equal(read(s.repo, 'skills', 'SKILL.md'), 'local skill\n');
  assert.equal(read(s.repo, 'new.md'), 'upstream only\n');
  assert.equal(git(s.repo, 'status', '--porcelain'), '');
  assert.equal(git(s.repo, 'stash', 'list'), '');

  const again = run(s);
  assert.match(again, /RC 0/);
  assert.match(again, /already up to date/);
});

test('local commits merge with upstream instead of blocking the pull', { skip: !hasBash }, () => {
  const s = setup();
  fs.writeFileSync(path.join(s.repo, 'versions.env'), 'A=local\n');
  git(s.repo, 'commit', '-q', '-am', 'mine');
  fs.writeFileSync(path.join(s.seed, 'versions.env'), 'A=upstream\n');
  fs.writeFileSync(path.join(s.seed, 'agents', 'video.md'), 'step 1\nstep 2 new\nstep 3\n');
  push(s.seed, 'two');

  const out = run(s);
  assert.match(out, /RC 0/);
  assert.match(out, /NOTE updated/);
  assert.equal(read(s.repo, 'versions.env'), 'A=local\n');
  assert.equal(read(s.repo, 'agents', 'video.md'), 'step 1\nstep 2 new\nstep 3\n');
  assert.equal(git(s.repo, 'merge-base', '--is-ancestor', 'origin/stable', 'HEAD'), '');

  fs.writeFileSync(path.join(s.seed, 'agents', 'video.md'), 'step 1\nstep 2 newer\nstep 3\n');
  push(s.seed, 'three');
  assert.match(run(s), /RC 0/);
  assert.equal(read(s.repo, 'agents', 'video.md'), 'step 1\nstep 2 newer\nstep 3\n', 'the next release still arrives');
  assert.equal(read(s.repo, 'versions.env'), 'A=local\n');
});

test('a file deleted locally stays deleted when upstream changes it, a local edit stays when upstream deletes it', { skip: !hasBash }, () => {
  const s = setup();
  fs.rmSync(path.join(s.repo, 'agents', 'video.md'));
  fs.writeFileSync(path.join(s.repo, 'versions.env'), 'A=local\n');
  fs.writeFileSync(path.join(s.seed, 'agents', 'video.md'), 'step 1\nstep 2 new\nstep 3\n');
  fs.rmSync(path.join(s.seed, 'versions.env'));
  push(s.seed, 'two');

  const out = run(s);
  assert.match(out, /RC 0/);
  assert.equal(fs.existsSync(path.join(s.repo, 'agents', 'video.md')), false);
  assert.equal(read(s.repo, 'versions.env'), 'A=local\n');
  assert.equal(git(s.repo, 'status', '--porcelain'), '');
  assert.equal(git(s.repo, 'merge-base', '--is-ancestor', 'origin/stable', 'HEAD'), '');
});

test('a checkout without local edits pulls as before', { skip: !hasBash }, () => {
  const s = setup();
  fs.writeFileSync(path.join(s.seed, 'versions.env'), 'A=2\n');
  git(s.seed, 'commit', '-q', '-am', 'two');
  git(s.seed, 'push', '-q', 'origin', 'HEAD:stable');
  const out = run(s);
  assert.match(out, /RC 0/);
  assert.match(out, /NOTE updated/);
  assert.doesNotMatch(out, /local edits kept/);
  assert.equal(fs.readFileSync(path.join(s.repo, 'versions.env'), 'utf8'), 'A=2\n');
});
