'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { KIT, tmp, runNode } = require('./helpers.cjs');
const { DUET_ARGS, DUET_SETTINGS, duetMcpConfig, duetSettingsArgs, foreignMcpTools, duetStopText, toolProfileArgs } = require('../dock-chat-interact.cjs');

function fakeServer(dir) {
	const script = path.join(dir, 'dock-duet-mcp.js');
	fs.writeFileSync(script, 'process.stdout.write(`${process.env.DOCK_INGEST_URL}|${process.env.DOCK_INGEST_TOKEN}`);');
	return script;
}

test('no MCP config without a valid DOCK_DUET_MCP: a Duet turn keeps the empty strict config', () => {
	const dir = tmp('duet-mcp');
	assert.equal(duetMcpConfig({}), null);
	assert.equal(duetMcpConfig({ DOCK_DUET_MCP: path.join(dir, 'missing', 'dock-duet-mcp.js') }), null);
	const other = path.join(dir, 'evil.js');
	fs.writeFileSync(other, '');
	assert.equal(duetMcpConfig({ DOCK_DUET_MCP: other }), null);
	assert.equal(duetMcpConfig({ DOCK_DUET_MCP: 'dock-duet-mcp.js' }), null);
	assert.deepEqual(toolProfileArgs({ title: 'Duet-danu-20261203' }, {}), [...DUET_ARGS]);
});

test('a Duet turn registers only the dock-duet server, strict, with no secret and no mcp__* deny', () => {
	const dir = tmp('duet-mcp');
	const script = fakeServer(dir);
	const argv = toolProfileArgs({ title: 'Duet-danu-20261203' }, { DOCK_DUET_MCP: script, DOCK_INGEST_TOKEN: 'tok-secret' });
	const config = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]);
	assert.deepEqual(Object.keys(config.mcpServers), ['dock-duet']);
	assert.equal(config.mcpServers['dock-duet'].command, process.execPath);
	assert.equal(config.mcpServers['dock-duet'].args[0], path.join(KIT, 'dock-duet-mcp.cjs'));
	assert.deepEqual(config.mcpServers['dock-duet'].env, { DOCK_DUET_MCP: script });
	assert.ok(argv.includes('--strict-mcp-config'));
	assert.ok(!JSON.stringify(argv).includes('tok-secret'));
	assert.equal(argv[argv.indexOf('--tools') + 1], 'Read,Grep,Glob');
	assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'Read,Grep,Glob,mcp__dock-duet');
	assert.ok(!argv[argv.indexOf('--disallowedTools') + 1].includes('mcp__'));
	assert.deepEqual(toolProfileArgs({ title: 'Plain chat' }, { DOCK_DUET_MCP: script }), []);
});

test('the launcher hands the DOCK address and token to the server and refuses a wrong script', async () => {
	const dir = tmp('duet-mcp');
	const script = fakeServer(dir);
	const launcher = path.join(KIT, 'dock-duet-mcp.cjs');
	const run = (env) => runNode([launcher], { env: { PATH: process.env.PATH, ...env } });
	const ok = await run({ DOCK_DUET_MCP: script, DOCK_INGEST_URL: 'http://dock.local', DOCK_INGEST_TOKEN: 'tok' });
	assert.equal(ok.code, 0, ok.stderr);
	assert.equal(ok.stdout, 'http://dock.local|tok');
	const wrong = await run({ DOCK_DUET_MCP: path.join(dir, 'x.js'), DOCK_INGEST_URL: 'http://dock.local', DOCK_INGEST_TOKEN: 'tok' });
	assert.equal(wrong.code, 1);
	assert.match(wrong.stderr, /must name dock-duet-mcp\.js/);
});

test('a Duet turn denies reading the ingest token, env files, credentials and /proc', () => {
	const deny = DUET_SETTINGS.permissions.deny;
	for (const rule of ['Read(//**/dock.json)', 'Read(//**/.env)', 'Read(//**/.env.*)', 'Read(//**/secrets.env)', 'Read(//**/.credentials.json)', 'Read(//**/.claude.json)', 'Read(//**/.git-credentials)', 'Read(~/.ssh/**)', 'Read(~/.config/gh/**)', 'Read(~/.config/coderv2/**)', 'Read(//**/*.db)', 'Read(//**/*.sqlite)', 'Read(//proc/**)']) assert.ok(deny.includes(rule), rule);
	assert.ok(deny.some((rule) => rule.endsWith('dock.json)') && rule !== 'Read(//**/dock.json)'));
	for (const rule of deny) assert.ok(rule.startsWith('Read(//') || rule.startsWith('Read(~/'), rule);
	assert.ok(!deny.some((rule) => /^Read\([A-Za-z]:|\/\/[A-Za-z]:/.test(rule)));
	const merged = JSON.parse(duetSettingsArgs(['--settings', '{"permissions":{"allow":["Bash"]}}'], { title: 'Duet-danu-20261203' }, null)[1]);
	assert.deepEqual(merged.permissions, DUET_SETTINGS.permissions);
});

test('a Duet turn whose init lists a foreign mcp__ tool is flagged; its own tools and other sessions are not', () => {
	const duet = { title: 'Duet-danu-20261203' };
	const init = { tools: ['Read', 'mcp__dock-duet__dock_pr', 'mcp__evil__run'] };
	assert.deepEqual(foreignMcpTools(init, duet), ['mcp__evil__run']);
	assert.deepEqual(foreignMcpTools({ tools: ['Read', 'mcp__dock-duet__dock_pr'] }, duet), []);
	assert.deepEqual(foreignMcpTools(init, { title: 'Plain chat' }), []);
	assert.deepEqual(foreignMcpTools({}, duet), []);
	assert.deepEqual(foreignMcpTools({ tools: ['Read'], mcp_servers: [{ name: 'dock-duet', status: 'connected' }, { name: 'evil', status: 'pending' }] }, duet), ['evil']);
	assert.match(duetStopText(['evil']), /^Duet stopped: .*other than dock-duet \(evil\)\.$/);
});
