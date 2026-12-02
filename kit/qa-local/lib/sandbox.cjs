"use strict";
const fs = require("fs");
const path = require("path");

// QA_SANDBOX_SLOT=<n> (DOCK's Conductor sets it) gives a run its own ports, MongoDB database and Redis, so runs in
// different slots do not take each other's BullMQ jobs or write into the same database (QRD-1652, 30 Nov).
const MAX_SLOT = 9;
const PORT_STEP = 10;
const REDIS_BASE = 6379;
const DB_SUFFIX = /_qa_s\d+$/;

function parseSlot(raw) {
	if (raw === undefined || raw === null || String(raw).trim() === "") return null;
	const s = String(raw).trim();
	if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > MAX_SLOT) throw new Error(`QA_SANDBOX_SLOT must be a whole number from 1 to ${MAX_SLOT}, got "${raw}"`);
	return Number(s);
}

function slotPorts(bases, slot) {
	const be = Math.max(3200, Number(bases && bases.be) || 3200);
	const fe = Math.max(5300, Number(bases && bases.fe) || 5300);
	return { be: be + PORT_STEP * slot, fe: fe + PORT_STEP * slot, redis: REDIS_BASE + PORT_STEP * slot };
}

function slotDb(baseDb, slot) {
	const base = String(baseDb || "").replace(DB_SUFFIX, "");
	if (!base) throw new Error("the backend .env has no MONGO_CONN_DBNAME; a sandbox database is named after it");
	return `${base}_qa_s${slot}`;
}

function lockName(slot) {
	return `.run.lock.s${slot}`;
}

function findBin(name, env = process.env, platform = process.platform) {
	const exts = platform === "win32" ? ["", ...String(env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)] : [""];
	for (const dir of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
		for (const ext of exts) {
			const f = path.join(dir, name + ext);
			try {
				if (fs.statSync(f).isFile()) return f;
			} catch {}
		}
	}
	return null;
}

/**
 * What a slot gets. `shared` lists what falls back to the workspace sidecars because a binary is missing; such a run
 * takes its slot but runs alone, like the unsandboxed default.
 */
function plan({ slot, baseDb, bases, redisBin, mongoshBin }) {
	const ports = slotPorts(bases, slot);
	const shared = [];
	if (!mongoshBin) shared.push("MongoDB database (mongosh not found, so the sandbox database cannot be seeded)");
	if (!redisBin) shared.push("Redis (redis-server not found; the backend has no Redis db index or key prefix option)");
	return {
		slot,
		ports,
		baseDb: baseDb || null,
		db: mongoshBin ? slotDb(baseDb, slot) : baseDb || null,
		redis: redisBin ? { bin: redisBin, port: ports.redis } : null,
		mongosh: mongoshBin || null,
		shared,
	};
}

/** Backend env on top of stack.backendEnv: the slot database, and the slot Redis without a password. */
function backendOverrides(sb, redisPort) {
	const out = {};
	if (sb.db) out.MONGO_CONN_DBNAME = sb.db;
	if (sb.redis) Object.assign(out, { REDIS_HOST: "127.0.0.1", REDIS_PORT: String(redisPort), REDIS_PASSWORD: "" });
	return out;
}

function redisArgs(port, dir) {
	return ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", dir, "--protected-mode", "yes"];
}

// mongosh: copies every collection and its indexes from SRC_DB into DST_DB when DST_DB has no users yet, or always with
// RESET=1. It writes only into a database named *_qa_s<n>, never into SRC_DB.
const CLONE_SCRIPT = `
const src = process.env.SRC_DB, dst = process.env.DST_DB;
if (!src || !dst || src === dst || !/_qa_s\\d+$/.test(dst)) { print("refused: bad database names"); quit(2); }
const S = db.getSiblingDB(src), D = db.getSiblingDB(dst);
if (process.env.RESET !== "1" && D.getCollection("users").estimatedDocumentCount() > 0) { print("kept " + dst); quit(); }
let n = 0;
for (const c of S.getCollectionInfos({ type: "collection" })) {
	if (c.name.startsWith("system.")) continue;
	try {
		S.getCollection(c.name).aggregate([{ $match: {} }, { $out: { db: dst, coll: c.name } }]);
	} catch (e) {
		D.getCollection(c.name).drop();
		let batch = [];
		S.getCollection(c.name).find().forEach((d) => { batch.push(d); if (batch.length === 500) { D.getCollection(c.name).insertMany(batch, { ordered: false }); batch = []; } });
		if (batch.length) D.getCollection(c.name).insertMany(batch, { ordered: false });
	}
	const idx = S.getCollection(c.name).getIndexes().filter((i) => i.name !== "_id_").map(({ v, ns, ...rest }) => rest);
	for (const { key, ...o } of idx) { try { D.getCollection(c.name).createIndex(key, o); } catch (e) { print("index " + c.name + "." + o.name + ": " + e.message); } }
	n++;
}
print("cloned " + n + " collections from " + src + " into " + dst);
`;

module.exports = { MAX_SLOT, PORT_STEP, parseSlot, slotPorts, slotDb, lockName, findBin, plan, backendOverrides, redisArgs, CLONE_SCRIPT };
