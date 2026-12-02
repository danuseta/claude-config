'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmp, rmrf, KIT } = require('./helpers.cjs');

const LOCAL = path.join(KIT, 'qa-local');
const sandbox = require(path.join(LOCAL, 'lib', 'sandbox.cjs'));
const steward = require(path.join(LOCAL, 'lib', 'steward.cjs'));
const stack = require(path.join(LOCAL, 'lib', 'stack.cjs'));
const report = require(path.join(LOCAL, 'lib', 'report.cjs'));
const MAIN = path.join(LOCAL, 'lib', 'main.cjs');

test('QA_SANDBOX_SLOT: unset is no sandbox, 1-9 is a slot, anything else is refused', () => {
  assert.equal(sandbox.parseSlot(undefined), null);
  assert.equal(sandbox.parseSlot(''), null);
  assert.equal(sandbox.parseSlot(' 2 '), 2);
  for (const bad of ['0', '10', '-1', '1.5', 'two']) assert.throws(() => sandbox.parseSlot(bad), /QA_SANDBOX_SLOT must be/);
});

test('a slot gets ports base + 10*n, database <db>_qa_s<n> and Redis 6379 + 10*n', () => {
  assert.deepEqual(sandbox.slotPorts({ be: 3200, fe: 5300 }, 1), { be: 3210, fe: 5310, redis: 6389 });
  assert.deepEqual(sandbox.slotPorts({ be: 3000, fe: 5000 }, 3), { be: 3230, fe: 5330, redis: 6409 }, 'bases below the ticket ports are raised');
  assert.deepEqual(sandbox.slotPorts(undefined, 2), { be: 3220, fe: 5320, redis: 6399 });
  assert.equal(sandbox.slotDb('qonflo', 2), 'qonflo_qa_s2');
  assert.equal(sandbox.slotDb('qonflo_qa_s1', 2), 'qonflo_qa_s2', 'never stacks suffixes');
  assert.throws(() => sandbox.slotDb('', 1), /MONGO_CONN_DBNAME/);
  assert.equal(sandbox.lockName(4), '.run.lock.s4');
});

test('the plan isolates both sidecars when the binaries exist and names what falls back when one is missing', () => {
  const full = sandbox.plan({ slot: 2, baseDb: 'qonflo', bases: { be: 3200, fe: 5300 }, redisBin: '/usr/bin/redis-server', mongoshBin: '/usr/bin/mongosh' });
  assert.equal(full.db, 'qonflo_qa_s2');
  assert.deepEqual(full.redis, { bin: '/usr/bin/redis-server', port: 6399 });
  assert.deepEqual(full.shared, []);
  assert.deepEqual(sandbox.backendOverrides(full, 6399), { MONGO_CONN_DBNAME: 'qonflo_qa_s2', REDIS_HOST: '127.0.0.1', REDIS_PORT: '6399', REDIS_PASSWORD: '' });
  const noRedis = sandbox.plan({ slot: 1, baseDb: 'qonflo', redisBin: null, mongoshBin: '/usr/bin/mongosh' });
  assert.equal(noRedis.redis, null);
  assert.equal(noRedis.shared.length, 1);
  assert.match(noRedis.shared[0], /^Redis/);
  assert.deepEqual(sandbox.backendOverrides(noRedis, null), { MONGO_CONN_DBNAME: 'qonflo_qa_s1' });
  const none = sandbox.plan({ slot: 1, baseDb: 'qonflo', redisBin: null, mongoshBin: null });
  assert.equal(none.db, 'qonflo', 'without mongosh the database stays the shared one');
  assert.equal(none.shared.length, 2);
});

test('findBin looks only on PATH', () => {
  const dir = tmp('qa-sb-bin');
  try {
    fs.writeFileSync(path.join(dir, 'redis-server'), '');
    assert.equal(sandbox.findBin('redis-server', { PATH: dir, PATHEXT: '.EXE' }), path.join(dir, 'redis-server'));
    assert.equal(sandbox.findBin('mongosh', { PATH: dir, PATHEXT: '.EXE' }), null);
  } finally { rmrf(dir); }
});

test('the clone script writes only into a *_qa_s<n> database other than the source', () => {
  assert.match(sandbox.CLONE_SCRIPT, /src === dst \|\| !\/_qa_s\\d\+\$\/\.test\(dst\)/);
  assert.ok(!/dropDatabase/.test(sandbox.CLONE_SCRIPT));
  assert.deepEqual(sandbox.redisArgs(6389, '/r').slice(0, 4), ['--port', '6389', '--bind', '127.0.0.1']);
});

test('backendEnv: sandbox values win over the .env, which dotenv then does not override', () => {
  const dir = tmp('qa-sb-env');
  try {
    fs.writeFileSync(path.join(dir, '.env'), 'MONGO_CONN_DBNAME=qonflo\nREDIS_PORT=6379\n');
    const env = stack.backendEnv(dir, 3210, { MONGO_CONN_DBNAME: 'qonflo_qa_s1', REDIS_PORT: '6389' });
    assert.equal(env.PORT, '3210');
    assert.equal(env.MONGO_CONN_DBNAME, 'qonflo_qa_s1');
    assert.equal(env.REDIS_PORT, '6389');
    assert.equal(stack.backendEnv(dir, 3210).MONGO_CONN_DBNAME, undefined, 'without a sandbox the .env decides, as before');
  } finally { rmrf(dir); }
});

const run = (data, key, env = {}) => spawnSync(process.execPath, [MAIN, key, '--triage-stop', 'LAINNYA', 'slot test'], { encoding: 'utf8', env: { ...process.env, QA_LOCAL_DIR: data, QA_LOCAL_MAX_RUNS: '', QA_SANDBOX_SLOT: '', ...env }, timeout: 60000 });
const hold = (data, name, body) => fs.writeFileSync(path.join(data, name), JSON.stringify({ pid: process.pid, ...body }));

test('locks per sandbox slot: other slots go on, the same slot waits, the same ticket always waits', () => {
  const data = tmp('qa-sb-lock');
  try {
    hold(data, '.run.lock.1', { key: 'QRD-1' });
    assert.equal(run(data, 'QRD-2').status, 5, 'unsandboxed: the one shared slot is taken');
    assert.equal(run(data, 'QRD-2', { QA_SANDBOX_SLOT: '2' }).status, 3, 'slot 2 runs beside the shared run');
    assert.ok(!fs.existsSync(path.join(data, '.run.lock.s2')), 'the slot lock is released');
    hold(data, '.run.lock.s2', { key: 'QRD-5', slot: 2, sandbox: 2 });
    const same = run(data, 'QRD-6', { QA_SANDBOX_SLOT: '2' });
    assert.equal(same.status, 5);
    assert.match(same.stderr, /sandbox slot 2 is in use by QRD-5/);
    assert.equal(run(data, 'QRD-6', { QA_SANDBOX_SLOT: '3' }).status, 3);
    assert.equal(run(data, 'QRD-5', { QA_SANDBOX_SLOT: '3' }).status, 5, 'never two runs of one ticket');
    fs.writeFileSync(path.join(data, '.run.lock.s2'), JSON.stringify({ pid: 999999999, key: 'QRD-5', sandbox: 2 }));
    assert.equal(run(data, 'QRD-6', { QA_SANDBOX_SLOT: '2' }).status, 3, 'a dead slot lock is taken over');
    const bad = run(data, 'QRD-7', { QA_SANDBOX_SLOT: '12' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /QA_SANDBOX_SLOT must be/);
  } finally { rmrf(data); }
});

test('a sandbox on the shared sidecars runs alone, and everything else waits for it', () => {
  const data = tmp('qa-sb-alone');
  try {
    hold(data, '.run.lock.s1', { key: 'QRD-1', slot: 1, sandbox: 1, sharedSidecars: true });
    const other = run(data, 'QRD-2', { QA_SANDBOX_SLOT: '2' });
    assert.equal(other.status, 5);
    assert.match(other.stderr, /QRD-1 \(sandbox slot 1\) runs on the shared MongoDB or Redis and runs alone/);
    assert.equal(run(data, 'QRD-2').status, 5);
  } finally { rmrf(data); }
});

function ticketDir() {
  const root = tmp('qa-sb-steward');
  const projects = path.join(root, 'projects');
  const dir = path.join(root, 'tests', 'QRD-1689');
  fs.mkdirSync(path.join(dir, 'plan'), { recursive: true });
  fs.mkdirSync(path.join(projects, 'wt-1689-fe'), { recursive: true });
  const ac = { key: 'QRD-1689', ac: [{ n: 1, text: 'a' }], tcs: [{ id: 'QRD-1689-TC001', ac: [1] }, { id: 'QRD-1689-TC002', ac: [1] }] };
  fs.writeFileSync(path.join(dir, 'ac.json'), JSON.stringify(ac));
  fs.writeFileSync(path.join(dir, 'TC.md'), '| TC ID | AC |\n|---|---|\n| QRD-1689-TC001 | AC-1 |\n| TC002 | AC-1 |\n| QRD-1689-TC003 | AC-1 |\n');
  fs.writeFileSync(path.join(dir, 'plan', 'plan.json'), JSON.stringify({ tcs: [{ tc: 'QRD-1689-TC001' }, { tc: 'QRD-1689-TC004' }] }));
  fs.writeFileSync(path.join(dir, 'a.spec.ts'), 'test("QRD-1689-TC001: one", async () => {});\ntest.skip(`QRD-1689-TC009: stray`, async () => {});\n');
  fs.writeFileSync(path.join(dir, 'evidence.ts'), 'const be = process.env.BE || path.join(os.homedir(), "projects", `wt-${KEY}-be`);\nconst fe = "~/projects/wt-1689-fe";\n');
  return { root, projects, dir, ac };
}

test('steward: TCs missing a spec, specs outside ac.json, and TC lists that disagree with ac.json', () => {
  const t = ticketDir();
  try {
    const r = steward.check({ dir: t.dir, key: 'QRD-1689', ac: t.ac, tcFile: path.join(t.dir, 'TC.md'), projects: t.projects });
    assert.deepEqual(r.sources, ['ac.json', 'TC.md', 'plan/plan.json']);
    assert.deepEqual(r.specIds.sort(), ['QRD-1689-TC001', 'QRD-1689-TC009']);
    assert.deepEqual(r.missing.map((m) => m.id).sort(), ['QRD-1689-TC002', 'QRD-1689-TC003', 'QRD-1689-TC004']);
    assert.deepEqual(r.missing.find((m) => m.id === 'QRD-1689-TC002').in, ['ac.json', 'TC.md'], 'a short TC.md id is read with the ticket key');
    assert.deepEqual(r.extra, [{ id: 'QRD-1689-TC009', file: 'a.spec.ts' }]);
    assert.deepEqual(r.notInAc.map((m) => m.id).sort(), ['QRD-1689-TC003', 'QRD-1689-TC004']);
  } finally { rmrf(t.root); }
});

test('steward: flags a worktree default that does not exist (the QRD-1689 helper), not one that does', () => {
  const t = ticketDir();
  try {
    const r = steward.check({ dir: t.dir, key: 'QRD-1689', ac: t.ac, tcFile: null, projects: t.projects });
    assert.equal(r.worktrees.length, 1);
    assert.deepEqual(r.worktrees[0], { file: 'evidence.ts', line: 1, ref: 'wt-${KEY}-be', resolved: path.join(t.projects, 'wt-1689-be') });
    assert.ok(r.warnings.some((w) => /evidence\.ts:1 reads wt-\$\{KEY\}-be/.test(w) && /QA_BE_DIR/.test(w)));
  } finally { rmrf(t.root); }
});

test('summary.md shows the sandbox and the steward warnings', () => {
  const md = report.summaryMd({
    runId: 'r', key: 'QRD-1', counts: { Passed: 0, 'Passed with Note': 0, Failed: 0, Blocked: 0 }, tcs: [], ac: [],
    verdict: { prediction: 'LOLOS', rule: 'J-LOLOS', reasons: [], ruleText: 'x', rulesSource: 'y' },
    stack: { be: {}, fe: {}, stopped: [] },
    sandbox: { slot: 2, database: 'qonflo_qa_s2', redisPort: 6399, shared: [] },
    steward: { warnings: ['QRD-1-TC002 is listed in ac.json but no spec title carries it'] },
  });
  assert.match(md, /- Sandbox: slot 2, database qonflo_qa_s2, Redis 127\.0\.0\.1:6399\./);
  assert.match(md, /## QA steward[\s\S]*- QRD-1-TC002 is listed in ac\.json/);
  const plain = report.summaryMd({ runId: 'r', key: 'QRD-1', counts: { Passed: 0, 'Passed with Note': 0, Failed: 0, Blocked: 0 }, tcs: [], ac: [], verdict: { prediction: 'LOLOS', rule: 'J-LOLOS', reasons: [], ruleText: 'x', rulesSource: 'y' }, stack: { be: {}, fe: {}, stopped: [] }, steward: { warnings: [] } });
  assert.ok(!/Sandbox|QA steward/.test(plain));
});
