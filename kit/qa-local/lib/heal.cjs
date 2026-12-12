"use strict";
const fs = require("fs");
const path = require("path");
const { STATUS_RULES } = require("./judge.cjs");

const MAX_HEALS = 2;
const HISTORY_CAP = 50;

const INFRA_PATTERNS = [
	/ERR_CONNECTION_REFUSED/,
	/net::ERR_/,
	/ECONNREFUSED/,
	/ECONNRESET/,
	/vite[^\n]*(died|exited|crashed|not running)/i,
	/dev server[^\n]*(died|exited|crashed|stopped)/i,
	/Mongo(?:Server)?(?:Selection|Network)Error/i,
	/redis[^\n]*(connection|connect|closed|ECONN)/i,
];

function enabled(env = process.env) {
	return env.QA_AUTO_HEAL !== "0";
}

function isInfraFailure(tc) {
	if (tc.qaStatus === "Passed" || tc.qaStatus === "Passed with Note") return false;
	return INFRA_PATTERNS.some((re) => re.test(String(tc.error || "")));
}

function blockEnvironment(tc) {
	return { ...tc, kind: "environment", qaStatus: "Blocked", finding: null, severity: null, statusRule: STATUS_RULES.environment };
}

async function heal({ tcs, services, rerun, record = () => {}, env = process.env, max = MAX_HEALS, now = () => new Date().toISOString() }) {
	const heals = [];
	const out = tcs.slice();
	if (!enabled(env)) return { tcs: out, heals };
	let used = 0;
	const restarted = new Set();
	const pending = [];
	for (let i = 0; i < out.length; i++) {
		const tc = out[i];
		if (!isInfraFailure(tc) || tc.kind === "missing" || /^NOID-/.test(tc.id)) continue;
		const dead = [];
		for (const [name, svc] of Object.entries(services)) if (!(await svc.check())) dead.push([name, svc]);
		if (dead.length) {
			if (used >= max) break;
			used++;
			for (const [name, svc] of dead) {
				let ok = false;
				try {
					if (svc.restart) {
						await svc.restart();
						ok = await svc.check();
					}
				} catch {}
				restarted.add(name);
				const entry = { tc: tc.id, service: name, at: now(), ok };
				heals.push(entry);
				record(entry);
				if (!ok) {
					out[i] = blockEnvironment(tc);
					return { tcs: out, heals };
				}
			}
		} else if (!heals.length) continue;
		pending.push(i);
	}
	if (pending.length) {
		const ids = [...new Set(pending.map((i) => out[i].id))];
		let rows = null;
		try {
			rows = await rerun(ids, { restarted: [...restarted] });
		} catch {}
		for (const i of pending) {
			const same = (rows || []).filter((row) => row.id === out[i].id);
			const was = out[i];
			const again = same.find((row) => row.title === was.title && row.file === was.file && row.line === was.line) || same.find((row) => row.title === was.title) || same[0];
			if (again) out[i] = { ...again, healed: true };
		}
	}
	return { tcs: out, heals };
}

function rerunFlags(ids, runDir, name) {
	const esc = (id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return ["--grep", `\\b(?:${ids.map(esc).join("|")})\\b`, "--output", path.join(runDir, `pw-output-${name}`)];
}

function partialInfo(tcs) {
	const missingSpecs = tcs.filter((t) => t.kind === "missing").map((t) => t.id);
	return { partial: missingSpecs.length > 0, missingSpecs };
}

function applyPartial(verdict, info) {
	if (!info.partial) return verdict;
	verdict.partial = true;
	verdict.reasons = [`Partial run: ${info.missingSpecs.length} TC without a spec (${info.missingSpecs.join(", ")}); this is not a verdict on the whole ticket`, ...verdict.reasons];
	return verdict;
}

function recordHistory(file, tcs, commit, at = new Date().toISOString()) {
	let list = [];
	try {
		const saved = JSON.parse(fs.readFileSync(file, "utf8"));
		if (Array.isArray(saved)) list = saved;
	} catch {}
	for (const t of tcs) if (t.kind !== "missing") list.push({ tc: t.id, commit, status: t.qaStatus, at });
	const seen = new Map();
	const kept = [];
	for (let i = list.length - 1; i >= 0; i--) {
		const n = (seen.get(list[i].tc) || 0) + 1;
		seen.set(list[i].tc, n);
		if (n <= HISTORY_CAP) kept.push(list[i]);
	}
	kept.reverse();
	fs.writeFileSync(file, JSON.stringify(kept, null, 2) + "\n");
	return kept;
}

function markFlaky(tcs, history, commit) {
	for (const t of tcs) {
		const same = history.filter((h) => h.tc === t.id && h.commit === commit);
		t.flaky = same.some((h) => h.status === "Failed") && same.some((h) => h.status === "Passed" || h.status === "Passed with Note");
	}
	return tcs;
}

module.exports = { INFRA_PATTERNS, MAX_HEALS, HISTORY_CAP, enabled, isInfraFailure, blockEnvironment, heal, rerunFlags, partialInfo, applyPartial, recordHistory, markFlaky };
