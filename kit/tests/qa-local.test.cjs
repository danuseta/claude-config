'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmp, rmrf, KIT } = require('./helpers.cjs');

const LOCAL = path.join(KIT, 'qa-local');
const { resolveLocalPaths } = require(path.join(LOCAL, 'lib', 'paths.cjs'));

test('code dir is the kit folder, kit is its parent, data stays in ~/qa-local', () => {
  const home = tmp('qa-local-home');
  try {
    const p = resolveLocalPaths({}, home);
    assert.equal(p.code, LOCAL);
    assert.equal(p.kit, KIT);
    assert.equal(p.data, path.join(home, 'qa-local'));
    assert.deepEqual(p.pwCandidates, [
      path.join(home, 'qa', 'node_modules', '@playwright', 'test', 'cli.js'),
      path.join(LOCAL, 'node_modules', '@playwright', 'test', 'cli.js'),
    ]);
  } finally { rmrf(home); }
});

test('QA_LOCAL_DIR overrides the data dir only', () => {
  const p = resolveLocalPaths({ QA_LOCAL_DIR: '/data/x' }, os.homedir());
  assert.equal(p.data, '/data/x');
  assert.equal(p.code, LOCAL);
});

test('compute-verdict resolves only from QA_COMPUTE_VERDICT or the installed skill', () => {
  const home = tmp('qa-local-cv');
  try {
    assert.equal(resolveLocalPaths({}, home).computeVerdict, null);
    const installed = path.join(home, '.claude', 'skills', 'skill-qonflo-qa', 'scripts', 'compute-verdict.mjs');
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, '');
    assert.equal(resolveLocalPaths({}, home).computeVerdict, installed);
    const custom = path.join(home, 'custom.mjs');
    fs.writeFileSync(custom, '');
    assert.equal(resolveLocalPaths({ QA_COMPUTE_VERDICT: custom }, home).computeVerdict, custom);
    assert.equal(resolveLocalPaths({ QA_COMPUTE_VERDICT: path.join(home, 'nope.mjs') }, home).computeVerdict, installed);
  } finally { rmrf(home); }
});

test('the runner help names the data dir and the kit README', () => {
  const home = tmp('qa-local-help');
  try {
    const data = path.join(home, 'data');
    const r = spawnSync(process.execPath, [path.join(LOCAL, 'lib', 'main.cjs'), '--help'], { encoding: 'utf8', env: { ...process.env, QA_LOCAL_DIR: data }, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(`${data}/tests/<KEY>/`) || r.stdout.includes(`${data}${path.sep}tests`), r.stdout.slice(0, 300));
    assert.ok(r.stdout.includes(`${LOCAL}/README.md`));
  } finally { rmrf(home); }
});

test('install.sh links the command to the kit wrapper without needing npm', () => {
  const home = tmp('qa-local-install');
  try {
    const bin = path.join(home, 'bin');
    const env = { ...process.env, QA_LOCAL_BIN_DIR: bin, QA_LOCAL_PW_HOME: path.join(home, 'qa'), QA_LOCAL_SKIP_NPM: '1' };
    const r = spawnSync('bash', [path.join(LOCAL, 'install.sh')], { encoding: 'utf8', env, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    const link = path.join(bin, 'qonflo-qa-local');
    assert.ok(fs.existsSync(link));
    const wrapper = path.join(LOCAL, 'bin', 'qonflo-qa-local');
    if (fs.lstatSync(link).isSymbolicLink()) assert.equal(fs.realpathSync(link), fs.realpathSync(wrapper));
    else assert.equal(fs.readFileSync(link, 'utf8'), fs.readFileSync(wrapper, 'utf8'));
  } finally { rmrf(home); }
});

const MAIN = path.join(LOCAL, 'lib', 'main.cjs');
const runMain = (args, data) => spawnSync(process.execPath, [MAIN, ...args], { encoding: 'utf8', env: { ...process.env, QA_LOCAL_DIR: data }, timeout: 60000 });

test('--triage-stop writes a done ESCALATED run folder with the reason code and starts nothing', () => {
  const data = tmp('qa-local-ts');
  try {
    const r = runMain(['QRD-1234', '--triage-stop', 'PIHAK_KETIGA', 'AC-2 needs a real WhatsApp number'], data);
    assert.equal(r.status, 3, r.stderr + r.stdout);
    const [stamp] = fs.readdirSync(path.join(data, 'runs', 'QRD-1234'));
    const dir = path.join(data, 'runs', 'QRD-1234', stamp);
    const prog = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'));
    assert.equal(prog.schema, 'qonflo-qa-local-progress/1');
    assert.equal(prog.state, 'done');
    assert.equal(prog.verdict, 'ESCALATED');
    assert.equal(prog.rule, 'J-ESCALATED');
    assert.equal(prog.error, null);
    assert.deepEqual(prog.tcs, []);
    assert.deepEqual(prog.steps.map((s) => s.state), ['skipped', 'skipped', 'skipped', 'done']);
    assert.deepEqual(prog.counts, { Passed: 0, 'Passed with Note': 0, Failed: 0, Blocked: 0 });
    const res = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
    assert.equal(res.verdict.prediction, 'ESCALATED');
    assert.equal(res.reasonCode, 'PIHAK_KETIGA');
    assert.equal(res.stoppedAt, 'triage');
    assert.match(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'), /PIHAK_KETIGA[\s\S]*real WhatsApp number/);
    assert.equal(fs.existsSync(path.join(data, '.run.lock')), false);
  } finally { rmrf(data); }
});

test('--triage-stop FE_LINKED --fe writes followsFe and verdict FOLLOWS_FE instead of ESCALATED', () => {
  const data = tmp('qa-local-fe');
  try {
    const r = runMain(['QRD-1579', '--triage-stop', 'FE_LINKED', 'QRD-1579 blocks QRD-1582 [FE] (To Do, no QA result yet)', '--fe', 'qrd-1582', '--fe-status', 'To Do'], data);
    assert.equal(r.status, 3, r.stderr + r.stdout);
    const [stamp] = fs.readdirSync(path.join(data, 'runs', 'QRD-1579'));
    const dir = path.join(data, 'runs', 'QRD-1579', stamp);
    const prog = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'));
    assert.equal(prog.verdict, 'FOLLOWS_FE');
    assert.equal(prog.rule, 'J-FOLLOWS-FE');
    assert.deepEqual(prog.followsFe, { key: 'QRD-1582', status: 'To Do' });
    const res = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
    assert.equal(res.verdict.prediction, 'FOLLOWS_FE');
    assert.equal(res.reasonCode, 'FE_LINKED');
    assert.deepEqual(res.followsFe, { key: 'QRD-1582', status: 'To Do' });
    assert.equal(res.tickets[0].ticketStatus, 'FOLLOWS_FE');
    assert.match(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'), /Follows FE: QRD-1582 \(To Do\)/);
  } finally { rmrf(data); }
});

test('--triage-stop FE_LINKED without --fe stays ESCALATED; --fe needs FE_LINKED and a key', () => {
  const data = tmp('qa-local-fe2');
  try {
    assert.equal(runMain(['QRD-1', '--triage-stop', 'LAINNYA', 'why', '--fe', 'QRD-2'], data).status, 2);
    assert.equal(runMain(['QRD-1', '--triage-stop', 'FE_LINKED', 'why', '--fe', 'wt-2-fe'], data).status, 2);
    assert.equal(runMain(['QRD-1', '--triage-stop', 'FE_LINKED', 'why', '--fe-status', 'To Do'], data).status, 2);
    assert.equal(fs.existsSync(path.join(data, 'runs')), false);
    const r = runMain(['QRD-1', '--triage-stop', 'FE_LINKED', 'candidate QRD-2 not sure'], data);
    assert.equal(r.status, 3, r.stderr);
    const [stamp] = fs.readdirSync(path.join(data, 'runs', 'QRD-1'));
    const res = JSON.parse(fs.readFileSync(path.join(data, 'runs', 'QRD-1', stamp, 'results.json'), 'utf8'));
    assert.equal(res.verdict.prediction, 'ESCALATED');
    assert.equal(res.followsFe, undefined);
  } finally { rmrf(data); }
});

test('--triage-stop refuses an unknown code, a missing reason, and an active run', () => {
  const data = tmp('qa-local-ts2');
  try {
    assert.equal(runMain(['QRD-1', '--triage-stop', 'NOPE', 'x'], data).status, 2);
    assert.equal(runMain(['QRD-1', '--triage-stop', 'LAINNYA'], data).status, 2);
    assert.equal(runMain(['QRD-1', '--triage-stop', 'LAINNYA', '  '], data).status, 2);
    fs.writeFileSync(path.join(data, '.run.lock.1'), JSON.stringify({ pid: process.pid, key: 'QRD-1', at: new Date().toISOString() }));
    const busy = runMain(['QRD-1', '--triage-stop', 'LAINNYA', 'why'], data);
    assert.equal(busy.status, 5);
    assert.equal(fs.existsSync(path.join(data, 'runs')), false);
  } finally { rmrf(data); }
});

test('qa-local judge: most failed TCs stopping on one locator are Blocked as setup out of date, not REVISION', () => {
  const { markSharedSetup, qaStatus } = require('../qa-local/lib/judge.cjs');
  const stale = 'Error: expect(locator).toBeVisible() failed\n\nLocator: getByRole(\'button\', { name: \'New Workflow\' })\nExpected: visible';
  const tc = (id, error) => ({ id, error, kind: 'assertion', ...qaStatus({ kind: 'assertion' }) });
  const tcs = [tc('T1', stale), tc('T2', stale), tc('T3', stale), tc('T4', stale), tc('T5', 'Error: expect(locator).toHaveCount(expected) failed\n\nLocator: getByText(\'qa-folder\')'), { id: 'T6', kind: 'pass', ...qaStatus({ kind: 'pass' }) }];
  assert.deepEqual(markSharedSetup(tcs), { locator: "getByRole('button', { name: 'New Workflow' })", count: 4, failed: 5 });
  assert.deepEqual(tcs.map((t) => t.qaStatus), ['Blocked', 'Blocked', 'Blocked', 'Blocked', 'Failed', 'Passed']);
  assert.equal(tcs[0].kind, 'setup');
  const real = [tc('A', stale), tc('B', 'Error: expect(x).toBe(y)\n\nLocator: getByText(\'a\')'), tc('C', 'Error: expect(x).toBe(y)\n\nLocator: getByText(\'b\')')];
  assert.equal(markSharedSetup(real), null, 'different failures stay REVISION');
  assert.equal(markSharedSetup([tc('A', stale), tc('B', stale)]), null, 'two failures are too few to call it setup');
});

test('one run at a time by default, two with QA_LOCAL_MAX_RUNS=2; never two of one ticket; dead locks are taken over', () => {
  const home = tmp('qa-local-slots');
  try {
    const data = path.join(home, 'data');
    fs.mkdirSync(data, { recursive: true });
    const run = (key, env = {}) => spawnSync(process.execPath, [path.join(LOCAL, 'lib', 'main.cjs'), key, '--triage-stop', 'LAINNYA', 'slot test'], { encoding: 'utf8', env: { ...process.env, QA_LOCAL_DIR: data, QA_LOCAL_MAX_RUNS: '2', ...env }, timeout: 60000 });
    const hold = (name, key) => fs.writeFileSync(path.join(data, name), JSON.stringify({ pid: process.pid, key }));
    hold('.run.lock.1', 'QRD-1');
    const single = run('QRD-2', { QA_LOCAL_MAX_RUNS: '' });
    assert.equal(single.status, 5, 'by default a second ticket waits for the one slot');
    assert.match(single.stderr, /1 runs are active \(QRD-1\); at most 1 at a time/);
    assert.equal(run('QRD-1').status, 5, 'the same ticket waits');
    assert.equal(run('QRD-2').status, 3, 'a second ticket gets slot 2');
    assert.ok(!fs.existsSync(path.join(data, '.run.lock.2')), 'slot 2 is released after the run');
    hold('.run.lock.2', 'QRD-2');
    const full = run('QRD-3');
    assert.equal(full.status, 5);
    assert.match(full.stderr, /2 runs are active \(QRD-1, QRD-2\)/);
    assert.equal(run('QRD-3', { QA_LOCAL_MAX_RUNS: '3' }).status, 3, 'QA_LOCAL_MAX_RUNS raises the limit');
    fs.writeFileSync(path.join(data, '.run.lock.2'), JSON.stringify({ pid: 999999999, key: 'QRD-2' }));
    assert.equal(run('QRD-3').status, 3, 'a lock whose process died is taken over');
    fs.rmSync(path.join(data, '.run.lock.1'));
    hold('.run.lock', 'QRD-9');
    hold('.run.lock.2', 'QRD-2');
    assert.equal(run('QRD-3').status, 5, 'the old single lock of a live older run counts as slot 1');
  } finally { rmrf(home); }
});

test('a run stopped by a signal is written failed with the signal, so DOCK does not start it again; a finished run is left as it is', () => {
  const progress = require(path.join(LOCAL, 'lib', 'progress.cjs'));
  const dir = tmp('qa-local-stop');
  try {
    const p = progress.create(dir, { key: 'QRD-1', runId: 'r1', startedAt: new Date().toISOString(), tcs: [{ id: 'QRD-1-TC001', title: 't', ac: [1] }] });
    p.step('tests', 'running');
    p.testsStarted();
    p.stopped('SIGTERM');
    const prog = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'));
    assert.equal(prog.state, 'failed');
    assert.equal(prog.error, 'Stopped by SIGTERM');
    assert.ok(prog.finishedAt);
    assert.deepEqual(prog.tcs.map((t) => t.state), ['pending']);
    p.stopped('SIGINT');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8')).error, 'Stopped by SIGTERM', 'only the first stop is written');
  } finally { rmrf(dir); }
});

test('the QA stack names MongoDB and Redis from the backend .env and tells a dead one from a live one', async () => {
  const stack = require(path.join(LOCAL, 'lib', 'stack.cjs'));
  const net = require('net');
  const dir = tmp('qa-local-svc');
  try {
    fs.writeFileSync(path.join(dir, '.env'), 'MONGO_CONN_STRING=mongodb://u:p@localhost:27018/qonflo?authSource=admin\nREDIS_HOST=127.0.0.1\nREDIS_PORT=6380\n');
    assert.deepEqual(stack.serviceTargets(dir), [{ name: 'MongoDB', host: 'localhost', port: 27018 }, { name: 'Redis', host: '127.0.0.1', port: 6380 }]);
    fs.writeFileSync(path.join(dir, '.env'), 'MONGO_CONN_STRING=mongodb://mongo/qonflo\nREDIS_URL=redis://redis\n');
    assert.deepEqual(stack.serviceTargets(dir), [{ name: 'MongoDB', host: 'mongo', port: 27017 }, { name: 'Redis', host: 'redis', port: 6379 }]);
    const server = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const { port } = server.address();
    assert.equal(await stack.reachable('127.0.0.1', port), true);
    server.close();
    await new Promise((r) => server.once('close', r));
    assert.equal(await stack.reachable('127.0.0.1', port, 1000), false);
  } finally { rmrf(dir); }
});

test('a ticket worktree behind a newer fix of the ticket on develop is stale; a branch still being built is not', () => {
	const { staleBy } = require('../qa-local/lib/freshen.cjs');
	assert.equal(staleBy({ merged: 'a489db4', mergedAt: 200, headAt: 100, inHead: false }), true);
	assert.equal(staleBy({ merged: 'a489db4', mergedAt: 100, headAt: 200, inHead: false }), false);
	assert.equal(staleBy({ merged: 'a489db4', mergedAt: 200, headAt: 100, inHead: true }), false);
	assert.equal(staleBy({ merged: '', mergedAt: 0, headAt: 100, inHead: false }), false);
});

test('freshenWorktree moves a stale clean worktree to develop and leaves a dirty one as it is', () => {
	const { freshenWorktree } = require('../qa-local/lib/freshen.cjs');
	const fake = (dirty) => {
		const calls = [];
		const git = (_dir, args) => {
			calls.push(args[0]);
			if (args[0] === 'log' && args.includes('origin/develop')) return 'a489db4d9aaaa 200';
			if (args[0] === 'merge-base') throw new Error('not an ancestor');
			if (args[0] === 'log') return '100';
			if (args[0] === 'status') return dirty ? ' M src/a.ts' : '';
			return '';
		};
		return { git, calls };
	};
	const clean = fake(false);
	assert.match(freshenWorktree('/wt', 'QRD-1647', clean.git), /moved to origin\/develop/);
	assert.ok(clean.calls.includes('checkout'));
	const dirty = fake(true);
	assert.match(freshenWorktree('/wt', 'QRD-1647', dirty.git), /uncommitted changes/);
	assert.ok(!dirty.calls.includes('checkout'));
});

test('preflight refuses a worktree of another ticket and accepts the ticket\'s own', () => {
	const { checkWorktreeName } = require('../qa-local/lib/preflight.cjs');
	assert.match(checkWorktreeName('/p/wt-1002-be', 'QRD-1001'), /not a worktree of QRD-1001/);
	assert.equal(checkWorktreeName('/p/wt-1001-fix-be', 'QRD-1001'), null);
	assert.match(checkWorktreeName('/p/wt-10010-be', 'QRD-1001'), /not a worktree/);
});

test('preflight refuses a dirty tree, fast-forwards a behind tree and tests a diverged one as is', async () => {
	const { run } = require('../qa-local/lib/preflight.cjs');
	const dir = tmp('preflight-wt');
	try {
		const wt = path.join(dir, 'wt-1001-be');
		fs.mkdirSync(wt);
		const world = (over) => {
			const calls = [];
			let head = 'aaa1111';
			const git = (_d, args) => {
				calls.push(args.join(' '));
				if (args[0] === 'status') return over.dirty ? ' M src/a.ts' : '';
				if (args[0] === 'rev-parse') return head;
				if (args[0] === 'merge-base' && over.diverged) throw new Error('not ancestor');
				if (args[0] === 'merge' && over.behind) head = 'bbb2222';
				if (args[0] === 'log' && over.missing) return args.includes('--format=%ct') ? '100' : 'abc123def456 200';
				return '';
			};
			return { git, calls };
		};
		const base = (w) => ({ key: 'QRD-1001', dirs: [{ part: 'backend', dir: wt, how: 'worktree wt-1001*-be' }], ports: [], git: w.git, freePort: async (b) => b, freeMb: () => 8000, minMb: 1500 });
		const behind = await run(base(world({ behind: true })));
		assert.equal(behind.ok, true);
		assert.match(behind.checks.find((c) => c.id === 'backend-sync').detail, /fast-forwarded aaa1111 -> bbb2222/);
		const dirty = world({ dirty: true });
		const refused = await run(base(dirty));
		assert.equal(refused.ok, false);
		assert.match(refused.checks.find((c) => c.id === 'backend-sync').detail, /uncommitted changes/);
		assert.ok(!dirty.calls.some((c) => c.startsWith('merge')));
		assert.doesNotMatch(refused.checks.find((c) => c.id === 'backend-sync').detail, /commit or stash/);
		const diverged = await run(base(world({ diverged: true })));
		assert.equal(diverged.ok, true);
		assert.match(diverged.checks.find((c) => c.id === 'backend-sync').detail, /diverged from develop, tested as is/);
		const missing = world({ diverged: true, missing: true });
		const stale = await run(base(missing));
		assert.equal(stale.ok, false);
		assert.match(stale.checks.find((c) => c.id === 'backend-sync').detail, /missing merged commit abc123def of QRD-1001; QA stopped; owner\/developer must fix the worktree/);
		assert.ok(!missing.calls.some((c) => c.startsWith('merge ')));
		const flaggedDirs = [{ part: 'backend', dir: wt, how: 'flag' }];
		const flagged = await run({ ...base(world({})), key: 'QRD-1002', dirs: flaggedDirs, env: {} });
		assert.equal(flagged.ok, false);
		assert.match(flagged.checks[0].detail, /wt-1001-be is a worktree of QRD-1001, not of QRD-1002; pass --pair/);
		const paired = await run({ ...base(world({})), key: 'QRD-1002', dirs: flaggedDirs, pair: 'QRD-1001', env: {} });
		assert.equal(paired.ok, true);
		const otherPair = await run({ ...base(world({})), key: 'QRD-1002', dirs: flaggedDirs, pair: 'QRD-1003', env: {} });
		assert.equal(otherPair.ok, false);
		const allowed = await run({ ...base(world({})), key: 'QRD-1002', dirs: flaggedDirs, env: { QA_ALLOW_OTHER_WORKTREE: '1' } });
		assert.equal(allowed.ok, true);
		const mainWt = path.join(dir, 'qonflo-be');
		fs.mkdirSync(mainWt);
		const plain = await run({ ...base(world({})), key: 'QRD-1002', dirs: [{ part: 'backend', dir: mainWt, how: 'flag' }], env: {} });
		assert.equal(plain.ok, true);
		const wrong = await run({ ...base(world({})), key: 'QRD-1002' });
		assert.equal(wrong.ok, false);
		assert.match(wrong.checks[0].detail, /not a worktree of QRD-1002/);
		const main = await run({ ...base(world({})), dirs: [{ part: 'backend', dir: wt, how: 'main clone; no worktree matched' }] });
		assert.equal(main.checks[0].state, 'skipped');
	} finally { rmrf(dir); }
});

test('preflight refuses busy ports and low RAM, and writes its result into progress.json', async () => {
	const { run, refusal } = require('../qa-local/lib/preflight.cjs');
	const progress = require('../qa-local/lib/progress.cjs');
	const common = { key: 'QRD-1001', dirs: [], git: () => '' };
	const busy = await run({ ...common, ports: [{ name: 'backend', base: 3200, span: 5 }], freePort: async () => { throw new Error('none'); }, freeMb: () => 8000, minMb: 1500 });
	assert.equal(busy.ok, false);
	assert.match(refusal(busy), /no free backend port in 3200-3204/);
	const low = await run({ ...common, ports: [], freePort: async (b) => b, freeMb: () => 400, minMb: 1500 });
	assert.match(refusal(low), /400 MB of RAM available/);
	const dir = tmp('preflight-progress');
	try {
		const p = progress.create(dir, { key: 'QRD-1001', runId: 'r1', startedAt: new Date().toISOString(), tcs: [{ id: 'TC001' }], external: false, preflight: busy });
		p.refused(refusal(busy));
		const saved = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'));
		assert.equal(saved.preflight.ok, false);
		assert.equal(saved.state, 'failed');
		assert.equal(saved.verdict, null);
		assert.match(saved.error, /^Preflight refused/);
	} finally { rmrf(dir); }
});

test('preflight reads cgroup v2 memory first and falls back to /proc/meminfo', () => {
	const { availableMb } = require('../qa-local/lib/preflight.cjs');
	const files = (map) => (p) => { if (p in map) return map[p]; throw new Error('ENOENT'); };
	assert.equal(availableMb(files({ '/sys/fs/cgroup/memory.max': '12884901888\n', '/sys/fs/cgroup/memory.current': '4294967296\n', '/proc/meminfo': 'MemAvailable: 99999999 kB\n' })), 8192);
	assert.equal(availableMb(files({ '/sys/fs/cgroup/memory.max': '12884901888\n', '/sys/fs/cgroup/memory.current': '11811160064\n', '/sys/fs/cgroup/memory.stat': 'anon 1\ninactive_file 8589934592\n' })), 9216);
	assert.equal(availableMb(files({ '/sys/fs/cgroup/memory.max': 'max\n', '/sys/fs/cgroup/memory.current': '1\n', '/proc/meminfo': 'MemAvailable: 2097152 kB\n' })), 2048);
	assert.equal(availableMb(files({ '/proc/meminfo': 'MemAvailable: 1048576 kB\n' })), 1024);
});

const healLib = () => require('../qa-local/lib/heal.cjs');
const tcRow = (id, qaStatus, error = null, kind = qaStatus === 'Passed' ? 'pass' : 'assertion') => ({ id, qaStatus, kind, error, ac: [1], finding: null, severity: null });
const fakeVite = () => {
	const vite = { up: false, restarts: 0 };
	return { vite, svc: { check: async () => vite.up, restart: async () => { vite.restarts++; vite.up = true; } } };
};

test('heal: vite dies mid-run, the fake vite restarts, the TC runs again and passes, the heal is recorded', async () => {
	const { heal } = healLib();
	const { vite, svc } = fakeVite();
	const recorded = [];
	const reruns = [];
	const out = await heal({
		tcs: [tcRow('TC-01', 'Passed'), tcRow('TC-02', 'Blocked', 'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:5300/', 'environment')],
		services: { vite: svc },
		record: (h) => recorded.push(h),
		env: {},
		rerun: async (ids) => { reruns.push(...ids); return ids.map((id) => tcRow(id, 'Passed')); },
	});
	assert.equal(vite.restarts, 1);
	assert.deepEqual(reruns, ['TC-02']);
	assert.equal(out.tcs[1].qaStatus, 'Passed');
	assert.equal(out.tcs[1].healed, true);
	assert.equal(out.tcs[0].healed, undefined);
	assert.equal(out.heals.length, 1);
	assert.deepEqual({ tc: out.heals[0].tc, service: out.heals[0].service, ok: out.heals[0].ok }, { tc: 'TC-02', service: 'vite', ok: true });
	assert.ok(out.heals[0].at);
	assert.deepEqual(recorded, out.heals);
});

test('heal: two tests sharing a TC id are each mapped to their own rerun row by title', async () => {
	const { heal } = healLib();
	const { svc } = fakeVite();
	const refused = 'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:5300/';
	const a = { ...tcRow('TC-02', 'Blocked', refused, 'environment'), title: 'TC-02 desktop', file: 'a.spec.ts', line: 10 };
	const b = { ...tcRow('TC-02', 'Blocked', refused, 'environment'), title: 'TC-02 mobile', file: 'a.spec.ts', line: 30 };
	const out = await heal({
		tcs: [a, b],
		services: { vite: svc },
		env: {},
		rerun: async () => [{ ...tcRow('TC-02', 'Failed', 'expected 1'), title: 'TC-02 mobile', file: 'a.spec.ts', line: 30 }, { ...tcRow('TC-02', 'Passed'), title: 'TC-02 desktop', file: 'a.spec.ts', line: 10 }],
	});
	assert.equal(out.tcs[0].qaStatus, 'Passed');
	assert.equal(out.tcs[1].qaStatus, 'Failed');
});

test('heal: a service that does not come back leaves the TC Blocked environment and stops healing', async () => {
	const { heal } = healLib();
	const dead = { check: async () => false, restart: async () => { throw new Error('spawn failed'); } };
	let reran = 0;
	const out = await heal({
		tcs: [tcRow('TC-01', 'Failed', 'Error: connect ECONNREFUSED 127.0.0.1:6379'), tcRow('TC-02', 'Failed', 'net::ERR_CONNECTION_REFUSED')],
		services: { redis: dead },
		env: {},
		rerun: async () => { reran++; return tcRow('TC-01', 'Passed'); },
	});
	assert.equal(reran, 0);
	assert.equal(out.heals.length, 1);
	assert.equal(out.heals[0].ok, false);
	assert.equal(out.tcs[0].qaStatus, 'Blocked');
	assert.equal(out.tcs[0].kind, 'environment');
	assert.equal(out.tcs[0].finding, null);
	assert.equal(out.tcs[1].qaStatus, 'Failed');
});

test('heal: one restart serves every infra TC, a product failure is never healed, one rerun covers the ids', async () => {
	const { heal } = healLib();
	const { vite, svc } = fakeVite();
	const calls = [];
	const out = await heal({
		tcs: [tcRow('TC-01', 'Blocked', 'ECONNREFUSED', 'environment'), tcRow('TC-02', 'Failed', 'expect(locator).toHaveText Expected: a Received: b'), tcRow('TC-03', 'Blocked', 'ECONNREFUSED', 'environment'), tcRow('TC-01', 'Blocked', 'ECONNREFUSED', 'environment'), tcRow('NOID-4', 'Blocked', 'ECONNREFUSED', 'environment')],
		services: { vite: svc },
		env: {},
		rerun: async (ids) => { calls.push(ids); return ids.map((id) => tcRow(id, 'Passed')); },
	});
	assert.equal(vite.restarts, 1);
	assert.deepEqual(calls, [['TC-01', 'TC-03']]);
	assert.equal(out.tcs[1].qaStatus, 'Failed');
	assert.equal(out.tcs[0].healed, true);
	assert.equal(out.tcs[3].healed, true);
	assert.equal(out.tcs[4].qaStatus, 'Blocked');
	assert.equal(out.tcs[4].healed, undefined);
});

test('heal: a rerun that throws keeps every original failure and the heals', async () => {
	const { heal } = healLib();
	const { svc } = fakeVite();
	const out = await heal({
		tcs: [tcRow('TC-01', 'Blocked', 'ECONNREFUSED', 'environment')],
		services: { vite: svc },
		env: {},
		rerun: async () => { throw new Error('playwright gone'); },
	});
	assert.equal(out.tcs[0].qaStatus, 'Blocked');
	assert.equal(out.tcs[0].healed, undefined);
	assert.equal(out.heals.length, 1);
});

test('heal: the rerun learns which services restarted, so a redis or backend restart logs in again', async () => {
	const { heal } = healLib();
	const be = { up: false };
	let seen = null;
	await heal({
		tcs: [tcRow('TC-01', 'Blocked', 'ECONNREFUSED', 'environment')],
		services: { be: { check: async () => be.up, restart: async () => { be.up = true; } } },
		env: {},
		rerun: async (ids, info) => { seen = info.restarted; return []; },
	});
	assert.deepEqual(seen, ['be']);
});

test('heal rerun: one grep with escaped ids and word boundaries, output in its own folder so pw-output stays', () => {
	const { rerunFlags } = healLib();
	const flags = rerunFlags(['TC-1', 'QRD.2-TC3'], '/runs/QRD-1/r1', 'heal-1');
	assert.equal(flags[0], '--grep');
	const re = new RegExp(flags[1]);
	assert.ok(re.test('QRD-1-TC-1: login'));
	assert.ok(!re.test('TC-10: other'));
	assert.ok(re.test('QRD.2-TC3: x'));
	assert.ok(!re.test('QRDx2-TC3: x'));
	assert.deepEqual(flags.slice(2), ['--output', path.join('/runs/QRD-1/r1', 'pw-output-heal-1')]);
	assert.notEqual(flags[3], path.join('/runs/QRD-1/r1', 'pw-output'));
});

test('heal: QA_AUTO_HEAL=0 turns healing off', async () => {
	const { heal, enabled } = healLib();
	assert.equal(enabled({ QA_AUTO_HEAL: '0' }), false);
	assert.equal(enabled({}), true);
	const { vite, svc } = fakeVite();
	let reran = 0;
	const tcs = [tcRow('TC-01', 'Blocked', 'net::ERR_CONNECTION_REFUSED', 'environment')];
	const out = await heal({ tcs, services: { vite: svc }, env: { QA_AUTO_HEAL: '0' }, rerun: async () => { reran++; return null; } });
	assert.equal(vite.restarts, 0);
	assert.equal(reran, 0);
	assert.deepEqual(out.heals, []);
	assert.equal(out.tcs[0].qaStatus, 'Blocked');
});

test('partial: a TC without a spec marks the run partial and the verdict says so', () => {
	const { partialInfo, applyPartial } = healLib();
	const info = partialInfo([tcRow('TC-01', 'Passed'), { ...tcRow('TC-02', 'Blocked', null, 'missing'), kind: 'missing' }]);
	assert.deepEqual(info, { partial: true, missingSpecs: ['TC-02'] });
	const verdict = applyPartial({ prediction: 'LOLOS', reasons: ['1 TC Passed'] }, info);
	assert.equal(verdict.partial, true);
	assert.equal(verdict.prediction, 'LOLOS');
	assert.match(verdict.reasons[0], /^Partial run: 1 TC without a spec \(TC-02\)/);
	assert.deepEqual(partialInfo([tcRow('TC-01', 'Passed')]), { partial: false, missingSpecs: [] });
	const whole = { prediction: 'LOLOS', reasons: ['ok'] };
	assert.equal(applyPartial(whole, { partial: false, missingSpecs: [] }).partial, undefined);
});

test('flaky: a TC that passed and failed on the same commit is flaky; history is capped at 50 per TC', () => {
	const { recordHistory, markFlaky, HISTORY_CAP } = healLib();
	const dir = tmp('qa-local-flaky');
	try {
		const file = path.join(dir, 'tc-history.json');
		recordHistory(file, [tcRow('TC-01', 'Passed'), tcRow('TC-02', 'Passed')], 'abc1234');
		const history = recordHistory(file, [tcRow('TC-01', 'Failed', 'x'), tcRow('TC-02', 'Passed')], 'abc1234');
		const tcs = markFlaky([tcRow('TC-01', 'Failed'), tcRow('TC-02', 'Passed')], history, 'abc1234');
		assert.equal(tcs[0].flaky, true);
		assert.equal(tcs[1].flaky, false);
		const other = markFlaky([tcRow('TC-01', 'Failed')], history, 'def5678');
		assert.equal(other[0].flaky, false);
		let last;
		for (let i = 0; i < HISTORY_CAP + 10; i++) last = recordHistory(file, [tcRow('TC-01', 'Passed')], `c${i}`);
		assert.equal(last.filter((h) => h.tc === 'TC-01').length, 50);
		assert.equal(last.filter((h) => h.tc === 'TC-02').length, 2);
		assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))[0]).sort(), ['at', 'commit', 'status', 'tc']);
	} finally { rmrf(dir); }
});

test('progress.json records heals and the partial flag', () => {
	const progress = require('../qa-local/lib/progress.cjs');
	const dir = tmp('qa-local-heal-progress');
	try {
		const p = progress.create(dir, { key: 'QRD-1001', runId: 'r1', startedAt: new Date().toISOString(), tcs: [{ id: 'TC-01' }], external: false });
		p.heal({ tc: 'TC-01', service: 'vite', at: 'now', ok: true });
		p.done({ tcs: [], verdict: { prediction: 'ESCALATED', rule: 'J-ESCALATED' }, counts: {}, partial: true, missingSpecs: ['TC-02'] });
		const saved = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'));
		assert.deepEqual(saved.heals, [{ tc: 'TC-01', service: 'vite', at: 'now', ok: true }]);
		assert.equal(saved.partial, true);
		assert.deepEqual(saved.missingSpecs, ['TC-02']);
	} finally { rmrf(dir); }
});
