import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverAgents, unavailable } from "../internal/discover-agents.ts";
import type { HerdrSnapshot } from "../internal/herdr-rpc.ts";

const root = "/checkout";
const coreId = "core";
const space = { id: "local", folder: root, tabs: [] };
const block = (terminal: string) => ({ type: "block", content: { terminal } });
const tab = (id: string, ...addresses: string[]) => ({ id, root: { type: "row", children: addresses.map(block) } });
const live = (address: string, state = "idle") => ({ address, state: "live", labels: {}, status: { state } });
const empty = { status: "available", coreId, agents: [] };
const invalid = unavailable("metadata_unavailable");

function scan(
	spaces: unknown[],
	terminals: HerdrSnapshot["terminals"] = [],
	realpath: (path: string) => Promise<string> = async (path) => path,
) {
	return discoverAgents({ coreId, document: { spaces }, terminals }, root, realpath);
}

function layout(...tabs: unknown[]) {
	return scan([{ ...space, tabs }]);
}

test("checks every space identity and folder before matching, but only reads the selected layout", async () => {
	const other = { id: "other", folder: "/elsewhere", tabs: "unknown" };
	assert.deepEqual(await scan([space, other]), empty);
	assert.deepEqual(await scan([space, { ...other, folder: root }]), unavailable("ambiguous_match"));
	for (const malformed of [null, [], { ...other, id: 2 }, { ...other, folder: {} }]) {
		assert.deepEqual(await scan([space, malformed]), invalid);
	}
	for (const document of [null, {}, { spaces: {} }]) {
		assert.deepEqual(await discoverAgents({ coreId, document, terminals: [] }, root, async (path) => path), invalid);
	}
	assert.deepEqual(await scan([{ ...space, tabs: null }]), invalid);
});

test("rejects malformed selected tabs and nodes rather than silently dropping a pane", async () => {
	for (const id of [null, "", "bad\n", "x".repeat(4096)]) {
		assert.deepEqual(await layout({ id, root: block("t") }), invalid);
		assert.deepEqual(await layout({ id: "tab", root: { type: "block", content: { terminal: id } } }), invalid);
	}
	for (const node of [null, {}, { type: "block" }, { type: "row", children: {} }, { type: "new", children: [] }]) {
		assert.deepEqual(await layout({ id: "tab", root: { type: "stack", children: [block("t"), node] } }), invalid);
	}
	for (const content of [{ mod: 42 }, { unexpected: true }, { terminal: "t", agent: "focused" }]) {
		assert.deepEqual(await layout({ id: "tab", root: { type: "block", content } }), invalid);
	}
	for (const content of [{ mod: "x", props: {} }, { tab: "active" }, { context: "active" }, { agent: "focused" }]) {
		assert.deepEqual(await layout({ id: "tab", root: { type: "block", content } }), empty);
	}
	assert.deepEqual(await layout({ ...tab("tab"), name: 7 }), invalid);
});

test("contradictory terminal records do not select a recipient by list order", async () => {
	const spaces = [{ ...space, tabs: [tab("tab", "t")] }];
	const shell = { ...live("t"), status: null };
	for (const records of [
		[shell, live("t")],
		[live("t"), shell],
	]) {
		assert.deepEqual(await scan(spaces, records), unavailable("core_unavailable"));
	}
});

test("limits depth to 32 levels and total nodes to 1024 across the selected space", async () => {
	let node: unknown = block("t");
	for (let depth = 2; depth <= 33; depth++) {
		node = { type: "column", children: [node] };
		if (depth >= 32) assert.deepEqual(await layout({ id: "first", root: node }), depth === 32 ? empty : invalid);
	}
	const large = tab("first", ...Array(1022).fill("t"));
	assert.deepEqual(await layout(large, { id: "last", root: block("t") }), empty);
	assert.deepEqual(await layout(large, tab("last", "t")), invalid);
});

test("matches original folders only, fast-paths the checkout and resolves absolute aliases", async () => {
	const calls: string[] = [];
	async function realpath(path: string) {
		calls.push(path);
		if (path === "/alias") return root;
		if (path === "/gone" || path === "/file") {
			throw Object.assign(new Error("secret"), { code: path === "/gone" ? "ENOENT" : "ENOTDIR" });
		}
		return path;
	}
	const others = [null, undefined, "", "checkout", "/gone", "/file", "/other/checkout"].map((folder, i) => ({
		id: `other-${i}`,
		folder,
	}));
	assert.deepEqual(await scan([...others, space], [], realpath), empty);
	assert.deepEqual(calls, ["/gone", "/file", "/other/checkout"]);
	assert.deepEqual(await scan(others, [], realpath), unavailable("no_match"));
	const alias = { ...space, id: "alias", folder: "/alias" };
	assert.deepEqual(await scan([alias], [], realpath), empty);
	assert.deepEqual(await scan([alias, space], [], realpath), unavailable("ambiguous_match"));
});

test("unreadable paths prevent proving uniqueness but not ambiguity, without leaking errors", async () => {
	for (const code of ["EACCES", "EIO", "ELOOP"]) {
		async function realpath(path: string) {
			if (path === "/secret") throw Object.assign(new Error(`${code}: /secret`), { code });
			return root;
		}
		const hidden = { id: "unknown", folder: "/secret" };
		assert.deepEqual(await scan([hidden], [], realpath), invalid);
		assert.deepEqual(await scan([space, hidden], [], realpath), invalid);
		const alias = { id: "alias", folder: "/alias" };
		assert.deepEqual(await scan([hidden, space, alias], [], realpath), unavailable("ambiguous_match"));
	}
	assert.doesNotMatch(invalid.diagnostic, /secret|EACCES|EIO|ELOOP/);
});

test("uses native tab and pane order, skips mod blocks, deduplicates and projects only public fields", async () => {
	const first = {
		id: "z",
		name: "  Main\u0000\n ",
		root: {
			type: "column",
			children: [
				{ type: "block", content: { mod: "secret" } },
				{ type: "stack", children: [block("t3"), block("t1"), block("t3")], active: 1 },
				block("t4"),
			],
		},
	};
	const tabs = [first, tab("shell", "shell"), { ...tab("a", "t1", "t5", "t2"), name: "\n \u0080" }];
	const terminals = [
		{ ...live("t1"), status: { state: "working", app: "  \r " } },
		live("t2", "error"),
		{
			...live("t3"),
			labels: { "herdr.space": space.id, "herdr.tab": first.id, private: "secret" },
			status: { state: "idle", app: " P\ti ", records: "secret" },
			argv: ["secret"],
			cwd: "/secret",
			foreground: "secret",
		},
		live("t4", "blocked"),
		live("t5", "done"),
		live("unrelated"),
	];
	const other = { id: "secret", folder: "/secret", tabs: [tab("secret", "unrelated")] };
	assert.deepEqual(await scan([other, { ...space, tabs, extra: "secret" }], terminals), {
		status: "available",
		coreId,
		agents: [
			{ address: "t3", tabId: "z", tabName: "Main", kind: "Pi", state: "idle" },
			{ address: "t1", tabId: "z", tabName: "Main", kind: null, state: "working" },
			{ address: "t4", tabId: "z", tabName: "Main", kind: null, state: "blocked" },
			{ address: "t5", tabId: "a", tabName: "3", kind: null, state: "done" },
			{ address: "t2", tabId: "a", tabName: "3", kind: null, state: "error" },
		],
	});
});

test("withholds remote, hidden, stale, exited and inconsistently labeled terminals", async () => {
	const tabs = [tab("tab", "peer/t", "missing", "shell", "exited", "past", "unknown", "other", "moved")];
	const shell = { address: "shell", labels: {}, state: "live", reported: true };
	const terminals: HerdrSnapshot["terminals"] = [
		live("peer/t"),
		{ ...live("hidden"), labels: { "herdr.space": space.id, "herdr.tab": "tab" } },
		shell,
		{ ...live("exited"), state: "exited" },
		{ ...shell, address: "past", status: null },
		live("unknown", "future"),
		{ ...live("other"), labels: { "herdr.space": "other" } },
		{ ...live("moved"), labels: { "herdr.tab": "previous" } },
	];
	assert.deepEqual(await scan([{ ...space, tabs }], terminals), empty);
});

test("bounds presentation strings without rewriting recipient identifiers", async () => {
	const name = "x".repeat(4096);
	const tabs = [{ ...tab("tab", "t"), name }];
	const terminals = [{ ...live("t"), status: { state: "idle", app: name } }];
	const result = await scan([{ ...space, tabs }], terminals);
	assert.equal(result.status, "available");
	assert.equal(result.agents[0]?.tabName, name.slice(0, 128));
	assert.equal(result.agents[0]?.kind, name.slice(0, 128));
	for (const id of ["", "core\n", name]) {
		const snapshot = { coreId: id, document: { spaces: [space] }, terminals };
		assert.deepEqual(await discoverAgents(snapshot, root, async (path) => path), unavailable("core_unavailable"));
	}
});
