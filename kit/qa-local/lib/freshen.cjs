"use strict";
const { execFileSync } = require("child_process");

/**
 * A ticket worktree is stale when develop carries a commit of the ticket that is newer than the worktree's HEAD and
 * not part of it: a fix merged after the branch was left behind (QRD-1647 was tested on a 30 Nov branch while its
 * 2 Dec fix sat on develop). A branch still being built is newer than anything of it on develop, so it is kept.
 */
function staleBy({ merged, mergedAt, headAt, inHead }) {
	if (!merged || inHead) return false;
	return mergedAt > headAt;
}

const runGit = (dir, args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60000 }).trim();

/** Moves a stale, clean ticket worktree to origin/develop; returns what it did, or null when the worktree is kept as it is. */
function freshenWorktree(dir, key, git = runGit) {
	try {
		git(dir, ["fetch", "-q", "origin", "develop"]);
		const pattern = `${key.replace(/[^A-Z0-9-]/gi, "")}([^0-9]|$)`;
		const merged = git(dir, ["log", "-1", "-E", "-i", `--grep=${pattern}`, "--format=%H %ct", "origin/develop"]);
		if (!merged) return null;
		const [sha, at] = merged.split(" ");
		let inHead = true;
		try {
			git(dir, ["merge-base", "--is-ancestor", sha, "HEAD"]);
		} catch {
			inHead = false;
		}
		const headAt = Number(git(dir, ["log", "-1", "--format=%ct", "HEAD"]));
		if (!staleBy({ merged: sha, mergedAt: Number(at), headAt, inHead })) return null;
		if (git(dir, ["status", "--porcelain", "--untracked-files=no"])) return `worktree misses ${sha.slice(0, 9)} of ${key} from develop but has uncommitted changes; tested as it is`;
		git(dir, ["checkout", "-q", "--detach", "origin/develop"]);
		return `worktree missed ${sha.slice(0, 9)} of ${key} from develop; moved to origin/develop`;
	} catch {
		return null;
	}
}

module.exports = { staleBy, freshenWorktree, runGit };
