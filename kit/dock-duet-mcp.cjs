#!/usr/bin/env node
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const push = require('./dock-push.cjs');

const script = String(process.env.DOCK_DUET_MCP || '');
const cfg = push.config();
if (!script || !path.isAbsolute(script) || path.basename(script) !== 'dock-duet-mcp.js') { process.stderr.write('DOCK_DUET_MCP must name dock-duet-mcp.js\n'); process.exit(1); }
if (!cfg) { process.stderr.write('DOCK is not configured: set DOCK_INGEST_URL and DOCK_INGEST_TOKEN, or write dock.json\n'); process.exit(1); }
const child = spawn(process.execPath, [script], { stdio: 'inherit', windowsHide: true, env: { ...process.env, DOCK_INGEST_URL: cfg.url, DOCK_INGEST_TOKEN: cfg.token } });
child.on('exit', (code) => process.exit(code == null ? 1 : code));
