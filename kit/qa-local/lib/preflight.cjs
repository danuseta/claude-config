"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { staleBy } = require("./freshen.cjs");

const DEFAULT_MIN_FREE_MB = 1500;

const ticketNumber = (key) => String(key).split("-").pop();

function checkOtherWorktree(dir, key, pair, env) {
	const name = path.basename(dir);
	const m = /^wt-(\d+)/.exec(name);
	if (!m || m[1] === ticketNumber(key)) return null;
	if (env.QA_ALLOW_OTHER_WORKTREE === "1") return null;
	if (pair && ticketNumber(pair) === m[1]) return null;
	return `${name} is a worktree of ${String(key).split("-")[0]}-${m[1]}, not of ${key}; pass --pair <KEY> naming that ticket or set QA_ALLOW_OTHER_WORKTREE=1 to test it on purpose`;
}

function checkWorktreeName(dir, key) {
	const num = ticketNumber(key);
	const name = path.basename(dir);
	if (new RegExp(`(?<!\\d)${num}(?!\\d)`).test(name)) return null;
	return `${name} is not a worktree of ${key} (its name has no ${num}); pass the right --be/--fe, or none to use the ticket worktree`;
}

const STOPPED = "QA stopped; owner/developer must fix the worktree";

const isAncestor = (dir, git, a, b) => {
	try {
		git(dir, ["merge-base", "--is-ancestor", a, b]);
		return true;
	} catch {
		return false;
	}
};

function missingMergedCommit(dir, key, git) {
	try {
		const pattern = `${key.replace(/[^A-Z0-9-]/gi, "")}([^0-9]|$)`;
		const merged = git(dir, ["log", "-1", "-E", "-i", `--grep=${pattern}`, "--format=%H %ct", "origin/develop"]);
		if (!merged) return null;
		const [sha, at] = merged.split(" ");
		const inHead = isAncestor(dir, git, sha, "HEAD");
		const headAt = Number(git(dir, ["log", "-1", "--format=%ct", "HEAD"]));
		return staleBy({ merged: sha, mergedAt: Number(at), headAt, inHead }) ? sha : null;
	} catch {
		return null;
	}
}

function syncWorktree(dir, git, key) {
	const name = path.basename(dir);
	try {
		git(dir, ["fetch", "-q", "origin", "develop"]);
	} catch (e) {
		return { problem: `${name}: git fetch origin develop failed (${String(e.message).split("\n")[0].slice(0, 120)}); cannot tell whether it is behind` };
	}
	let dirty;
	try {
		dirty = git(dir, ["status", "--porcelain", "--untracked-files=no"]);
	} catch (e) {
		return { problem: `${name}: git status failed (${String(e.message).split("\n")[0].slice(0, 120)})` };
	}
	if (dirty) return { problem: `${name} has uncommitted changes; ${STOPPED}` };
	if (!isAncestor(dir, git, "HEAD", "origin/develop")) {
		const sha = missingMergedCommit(dir, key, git);
		if (sha) return { problem: `${name} is missing merged commit ${sha.slice(0, 9)} of ${key}; ${STOPPED}` };
		return { note: `${name}: branch diverged from develop, tested as is` };
	}
	try {
		const before = git(dir, ["rev-parse", "--short", "HEAD"]);
		git(dir, ["merge", "--ff-only", "-q", "origin/develop"]);
		const after = git(dir, ["rev-parse", "--short", "HEAD"]);
		return { note: before === after ? `${name} is at ${after}, not behind origin/develop` : `${name} fast-forwarded ${before} -> ${after} (origin/develop)` };
	} catch (e) {
		return { problem: `${name}: git merge --ff-only origin/develop failed (${String(e.message).split("\n")[0].slice(0, 120)}); ${STOPPED}` };
	}
}

const cgroupFile = (p) => fs.readFileSync(p, "utf8");

function availableMb(read = cgroupFile) {
	try {
		const max = read("/sys/fs/cgroup/memory.max").trim();
		if (max !== "max" && Number.isFinite(Number(max))) {
			let used = Number(read("/sys/fs/cgroup/memory.current").trim());
			try {
				const m = /^inactive_file (\d+)$/m.exec(read("/sys/fs/cgroup/memory.stat"));
				if (m) used -= Number(m[1]);
			} catch {}
			if (Number.isFinite(used)) return Math.max(0, Math.floor((Number(max) - used) / 1048576));
		}
	} catch {}
	try {
		const m = /^MemAvailable:\s+(\d+) kB/m.exec(read("/proc/meminfo"));
		if (m) return Math.floor(Number(m[1]) / 1024);
	} catch {}
	return Math.floor(os.freemem() / 1048576);
}

function minFreeMb(env = process.env) {
	const n = Number(env.QA_PREFLIGHT_MIN_FREE_MB);
	return Number.isFinite(n) && n > 0 ? n : DEFAULT_MIN_FREE_MB;
}

async function run({ key, dirs, ports, git, freePort, freeMb = availableMb, minMb = minFreeMb(), pair = null, env = process.env }) {
	const checks = [];
	const add = (id, problem, detail) => checks.push({ id, state: problem ? "refused" : "ok", detail: problem || detail });
	for (const d of dirs) {
		if (!d.dir || d.how.startsWith("main clone") || !fs.existsSync(d.dir)) {
			checks.push({ id: `${d.part}-worktree`, state: "skipped", detail: `${d.part} uses ${d.how}` });
			continue;
		}
		const wrong = d.how === "flag" ? checkOtherWorktree(d.dir, key, pair, env) : checkWorktreeName(d.dir, key);
		add(`${d.part}-worktree`, wrong, `${path.basename(d.dir)} belongs to ${key}`);
		if (wrong) continue;
		const sync = syncWorktree(d.dir, git, key);
		add(`${d.part}-sync`, sync.problem, sync.note);
	}
	for (const p of ports || []) {
		try {
			const port = await freePort(p.base, p.span);
			add(`${p.name}-port`, null, `${p.name} port ${port} is free`);
		} catch (e) {
			add(`${p.name}-port`, `no free ${p.name} port in ${p.base}-${p.base + p.span - 1}`);
		}
	}
	const free = freeMb();
	add("ram", free < minMb ? `${free} MB of RAM available, the run needs ${minMb} MB (QA_PREFLIGHT_MIN_FREE_MB)` : null, `${free} MB of RAM available`);
	return { ok: checks.every((c) => c.state !== "refused"), at: new Date().toISOString(), checks };
}

const refusal = (result) => result.checks.filter((c) => c.state === "refused").map((c) => c.detail).join("\n");

module.exports = { checkWorktreeName, syncWorktree, availableMb, run, refusal, minFreeMb };
