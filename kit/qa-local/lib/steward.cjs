"use strict";
const fs = require("fs");
const path = require("path");
const { TC_RE } = require("./report.cjs");

// Pre-run check of a ticket's test folder. It only warns: the run goes on and the warnings land in summary.md.

const CODE_RE = /\.(ts|js|mjs|cjs)$/;
const TEST_TITLE_RE = /\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
const WT_RE = /wt-(?:[A-Za-z0-9._-]|\$\{[^}]*\})*?-(?:be|fe)(?![A-Za-z0-9_-])/g;

function normId(id, key) {
	const up = String(id).toUpperCase();
	return up.startsWith(`${key}-`) ? up : `${key}-${up}`;
}

function codeFiles(dir) {
	const out = [];
	let entries = [];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		if (e.name === "node_modules" || e.name.startsWith(".")) continue;
		const p = path.join(dir, e.name);
		if (e.isDirectory()) out.push(...codeFiles(p));
		else if (CODE_RE.test(e.name)) out.push(p);
	}
	return out;
}

function specIds(text) {
	const ids = [];
	for (const m of text.matchAll(TEST_TITLE_RE)) {
		const hit = m[2].match(TC_RE);
		if (hit) ids.push(hit[1]);
	}
	return ids;
}

/** TC ids from TC.md: the first cell of a table row or a heading that starts with an id. */
function tcMdIds(text) {
	const ids = [];
	for (const line of String(text).split(/\r?\n/)) {
		let head = null;
		if (/^\s*\|/.test(line)) head = line.split("|").map((c) => c.trim()).find(Boolean);
		else if (/^\s*#+\s/.test(line)) head = line.replace(/^\s*#+\s*/, "");
		const m = head && head.match(new RegExp(`^\\**${TC_RE.source}`, "i"));
		if (m) ids.push(m[1]);
	}
	return ids;
}

function planIds(node, out = []) {
	if (Array.isArray(node)) for (const x of node) planIds(x, out);
	else if (node && typeof node === "object") {
		if (typeof node.tc === "string" && TC_RE.test(node.tc)) out.push(node.tc.match(TC_RE)[1]);
		for (const v of Object.values(node)) if (v && typeof v === "object") planIds(v, out);
	}
	return out;
}

function readJson(file) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** Worktree folders named in the test code (wt-<n>-be, wt-${KEY}-fe ...) that do not exist under `projects`. */
function worktreeRefs(files, { dir, key, projects }) {
	const num = key.split("-").pop();
	const out = [];
	for (const file of files) {
		const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
		lines.forEach((line, i) => {
			for (const m of line.matchAll(WT_RE)) {
				const name = m[0].replace(/\$\{[^}]*\}/g, num);
				const resolved = path.join(projects, name);
				if (!fs.existsSync(resolved)) out.push({ file: path.relative(dir, file), line: i + 1, ref: m[0], resolved });
			}
		});
	}
	return out;
}

function check({ dir, key, ac, tcFile, projects }) {
	const files = codeFiles(dir).filter((f) => !f.startsWith(path.join(dir, "plan") + path.sep));
	const specs = files.filter((f) => /\.spec\.(ts|js|mjs|cjs)$/.test(f));
	const inSpecs = new Map();
	for (const f of specs) for (const id of specIds(fs.readFileSync(f, "utf8"))) inSpecs.set(normId(id, key), path.relative(dir, f));
	const lists = { "ac.json": ((ac && ac.tcs) || []).map((t) => t.id) };
	if (tcFile && fs.existsSync(tcFile)) lists[path.basename(tcFile)] = tcMdIds(fs.readFileSync(tcFile, "utf8"));
	const planFile = path.join(dir, "plan", "plan.json");
	const planDoc = fs.existsSync(planFile) ? readJson(planFile) : null;
	if (planDoc) lists["plan/plan.json"] = planIds(planDoc);
	const known = new Map();
	for (const [src, ids] of Object.entries(lists)) for (const id of ids) {
		const n = normId(id, key);
		known.set(n, [...(known.get(n) || []), src]);
	}
	const missing = [...known].filter(([id]) => !inSpecs.has(id)).map(([id, sources]) => ({ id, in: sources }));
	const extra = [...inSpecs].filter(([id]) => !lists["ac.json"].some((x) => normId(x, key) === id)).map(([id, file]) => ({ id, file }));
	const notInAc = [...known].filter(([, sources]) => !sources.includes("ac.json")).map(([id, sources]) => ({ id, in: sources }));
	const worktrees = worktreeRefs(files, { dir, key, projects });
	const warnings = [
		...missing.map((m) => `${m.id} is listed in ${m.in.join(", ")} but no spec title carries it`),
		...extra.map((x) => `${x.id} has a spec (${x.file}) but is not in ac.json, so it counts as an undeclared test`),
		...notInAc.map((x) => `${x.id} is in ${x.in.join(", ")} but not in ac.json, which is the list the runner judges`),
		...worktrees.map((w) => `${w.file}:${w.line} reads ${w.ref}, and ${w.resolved} does not exist; use process.env.QA_BE_DIR / QA_FE_DIR instead of a worktree default`),
	];
	return { sources: Object.keys(lists), specIds: [...inSpecs.keys()], missing, extra, notInAc, worktrees, warnings };
}

module.exports = { check, specIds, tcMdIds, planIds, worktreeRefs };
