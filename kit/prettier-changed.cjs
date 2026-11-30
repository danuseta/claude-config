#!/usr/bin/env node
// Prettier on the lines a ticket changed, not on whole files: Qonflo files often fail prettier on the base already, so
// `prettier --check <file>` cannot tell whether the ticket's own lines are formatted (QRD-1683, judge: lesson-ignored).
//   node prettier-changed.cjs <base> [file...]
// Run inside the worktree. <base> is the branch the PR goes into (develop, or the parent branch of a stacked ticket); the
// changed lines are those added since the merge base, committed or not, plus every line of an untracked file. With no
// files named, every changed file prettier formats is checked. Uses the worktree's own prettier.
// Prints one `path:line` per changed line prettier would rewrite. Exit 0 clean, 1 lines to format, 2 cannot check.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const EXT = /\.(?:[cm]?[jt]sx?|json|css|scss|md)$/i;

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** Line numbers (1-based) of the new side that `git diff -U0` reports as added. */
function addedLines(diff) {
	const lines = new Set();
	for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		for (let n = start; n < start + count; n += 1) lines.add(n);
	}
	return lines;
}

/** Lines of `a` (1-based) that are not kept in `b`: what prettier rewrites or removes. */
function rewritten(a, b) {
	const n = a.length;
	const m = b.length;
	if (n * m > 25_000_000) return null;
	const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
	const out = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) { i += 1; j += 1; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(i + 1); i += 1; } else j += 1;
	}
	for (; i < n; i += 1) out.push(i + 1);
	return out;
}

function prettierBin(root) {
	try {
		const pkg = require.resolve("prettier/package.json", { paths: [root] });
		const meta = JSON.parse(fs.readFileSync(pkg, "utf8"));
		const bin = typeof meta.bin === "string" ? meta.bin : meta.bin?.prettier;
		return bin ? path.join(path.dirname(pkg), bin) : null;
	} catch {
		return null;
	}
}

function main(argv) {
	const [base, ...named] = argv;
	if (!base) {
		process.stderr.write("usage: node prettier-changed.cjs <base> [file...]\n");
		return 2;
	}
	let root;
	let mergeBase;
	try {
		root = git(["rev-parse", "--show-toplevel"]).trim();
		mergeBase = git(["merge-base", base, "HEAD"]).trim();
	} catch (error) {
		process.stderr.write(`prettier-changed: ${String(error.message || error).split("\n")[0]}\n`);
		return 2;
	}
	const bin = prettierBin(root);
	if (!bin) {
		process.stderr.write("prettier-changed: this worktree has no prettier in node_modules\n");
		return 2;
	}
	// Untracked files of tool folders (.omc, .claude, .playwright-cli) are not the ticket's change.
	const untracked = new Set(git(["-C", root, "ls-files", "--others", "--exclude-standard"]).split("\n").filter((name) => name && !/(^|\/)\./.test(name)));
	const changed = named.length ? named.map((file) => path.relative(root, path.resolve(file)).replace(/\\/g, "/"))
		: [...git(["-C", root, "diff", "--name-only", "--diff-filter=AMR", mergeBase]).split("\n").filter(Boolean), ...untracked];
	const found = [];
	for (const file of [...new Set(changed)].filter((name) => EXT.test(name))) {
		const full = path.join(root, file);
		if (!fs.existsSync(full)) continue;
		const text = fs.readFileSync(full, "utf8");
		let formatted;
		try {
			formatted = execFileSync(process.execPath, [bin, "--stdin-filepath", full], { cwd: root, input: text, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
		} catch (error) {
			process.stderr.write(`prettier-changed: prettier failed on ${file}: ${String(error.stderr || error.message).split("\n")[0]}\n`);
			return 2;
		}
		if (formatted === text) continue;
		const own = untracked.has(file) ? null : addedLines(git(["-C", root, "diff", "-U0", mergeBase, "--", file]));
		const lines = rewritten(text.split("\n"), formatted.split("\n"));
		if (!lines) {
			found.push(`${file}: too large to compare by line; run prettier --check on it`);
			continue;
		}
		for (const n of lines) if (!own || own.has(n)) found.push(`${file}:${n}`);
	}
	if (!found.length) {
		process.stdout.write("prettier-changed: the changed lines are formatted\n");
		return 0;
	}
	process.stdout.write(`${found.join("\n")}\nprettier-changed: ${found.length} changed line(s) prettier would rewrite\n`);
	return 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { addedLines, rewritten, main };
