import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs, { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request, type ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type {
	ChunkPlanCatalog,
	CrossWorkspaceAgents,
	CurrentIssueDocuments,
	WorkspaceAgents,
	WorkspaceAnalysis,
	WorkspaceChanges,
	WorkspaceFileDiff,
	WorkspaceSummaries,
	WorkspaceSummary,
} from "../../components/api-contract/index.ts";
import { rootedCodebases } from "../../components/workspace-config/index.ts";
import { start } from "../startup.ts";

async function availablePort(): Promise<number> {
	const socket = createServer();
	await new Promise<void>((resolve, reject) => {
		socket.once("error", reject);
		socket.listen(0, "127.0.0.1", resolve);
	});
	const address = socket.address();
	assert.ok(address && typeof address !== "string");
	await new Promise<void>((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
	return address.port;
}

async function writeFixtureFile(path: string, content: string | Uint8Array) {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, content);
}

async function fixture(t: TestContext, { git = true } = {}) {
	const directory = await mkdtemp(join(tmpdir(), "forge-startup-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	if (git) execFileSync("git", ["init", "-q", directory]);
	const root = join(directory, "workspace");
	await mkdir(join(root, "docs/forge/workspace"), { recursive: true });
	const configPath = join(root, "docs/forge/workspace/forge-workspace.yaml");
	await writeFixtureFile(configPath, `repositories: ${git ? "['.']" : "[]"}\ncodebases: []\n`);
	return {
		directory,
		root,
		configPath,
		options: {
			workspace: root,
			cwd: directory,
			env: {
				ZD_AI_FORGE_PORT: String(await availablePort()),
				XDG_CONFIG_HOME: join(directory, "user-config"),
				XDG_RUNTIME_DIR: join(directory, "run"),
				XDG_STATE_HOME: join(directory, "state"),
			},
		},
	};
}

test("agent discovery matches a symlink on demand, independently of reload and summary, and drains on shutdown", async (t) => {
	const input = await fixture(t, { git: false });
	const folder = join(input.directory, "alias");
	await symlink(input.root, folder, "dir");
	const endpoint = join(input.directory, "core.sock");
	await writeFile(join(input.root, ".env"), `HC_SOCKET=${join(input.directory, "decoy.sock")}\n`);
	const options = { ...input.options, env: { ...input.options.env, HC_SOCKET: endpoint } };
	const root = { type: "row", children: [{ type: "block", content: { terminal: "t1" } }] };
	const spaces = [{ id: "space", folder, tabs: [{ id: "tab", name: "First", root }] }];
	const terminals = [{ address: "t1", state: "live", labels: {}, status: { state: "idle", app: "Pi" } }];
	const replies = new Map<string, unknown>([
		["hello", { generation: 1, framed: false, core: { id: "core" }, methods: ["doc.get", "terminal.list"] }],
		["doc.get", { version: 1, value: { spaces } }],
		["terminal.list", { terminals }],
	]);
	let connections = 0;
	let block = false;
	const core = createServer((socket) => {
		connections++;
		if (block) return;
		createInterface({ input: socket }).on("line", (line) => {
			const { id, method } = JSON.parse(line);
			socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: replies.get(method) })}\n`);
		});
	});
	core.listen(endpoint);
	await once(core, "listening");
	t.after(() => {
		core.close();
	});
	const server = await start(options);
	t.after(server.close);
	await reloadAt(server.address);
	const summary = await fetch(`${server.address}/api/workspace/summary`);
	assert.equal(summary.status, 200);
	assert.deepEqual(((await summary.json()) as WorkspaceSummary).outgoingCommits.repositories, []);
	assert.equal(connections, 0);
	const response = await fetch(`${server.address}/api/workspace/agents`);
	assert.equal(response.status, 200);
	const result = (await response.json()) as WorkspaceAgents;
	assert.equal(new Date(result.observedAt).toISOString(), result.observedAt);
	assert.deepEqual(result, {
		status: "available",
		observedAt: result.observedAt,
		coreId: "core",
		agents: [{ address: "t1", tabId: "tab", tabName: "First", kind: "Pi", state: "idle" }],
	});
	assert.equal(connections, 1);
	await server.close();

	// A fresh owner avoids satisfying the blocked read from the first scan's cache.
	block = true;
	const second = await start(options);
	t.after(second.close);
	const connected = once(core, "connection", { signal: AbortSignal.timeout(2000) });
	const pending = fetch(`${second.address}/api/workspace/agents`).catch(() => undefined);
	const [socket] = (await connected) as [Socket];
	await once(socket, "data", { signal: AbortSignal.timeout(2000) });
	const closed = once(socket, "close", { signal: AbortSignal.timeout(1500) });
	await Promise.all([second.close(), closed, pending]);
});

test("agent sends refresh the tab, wait for delivery, and drain on POST disconnect or shutdown", {
	timeout: 10000,
}, async (t) => {
	const { root, directory, options } = await fixture(t, { git: false });
	const endpoint = join(directory, "core.sock");
	const tab = { id: "tab", name: "First", root: { type: "block", content: { terminal: "t1" } } };
	const spaces = [{ id: "space", folder: root, tabs: [tab] }];
	const terminals = [{ address: "t1", state: "live", labels: {}, status: { state: "working", app: "Pi" } }];
	const methods = ["doc.get", "terminal.list", "terminal.send"];
	const replies = new Map<string, unknown>([
		["hello", { generation: 1, framed: false, core: { id: "core" }, methods }],
		["doc.get", { version: 1, value: { spaces } }],
		["terminal.list", { terminals }],
	]);
	const submissions = new EventEmitter();
	const core = createServer((socket) => {
		createInterface({ input: socket }).on("line", (line) => {
			const { id, method, params } = JSON.parse(line);
			const reply = (result: unknown) => socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
			if (method === "terminal.send") submissions.emit("send", socket, params, reply);
			else reply(replies.get(method));
		});
	});
	core.listen(endpoint);
	await once(core, "listening");
	t.after(() => {
		core.close();
	});
	const server = await start({ ...options, env: { ...options.env, HC_SOCKET: endpoint } });
	t.after(server.close);
	const url = `${server.address}/api/workspace/agents`;
	const warm = (await (await fetch(url)).json()) as WorkspaceAgents;
	assert.equal(warm.status, "available");
	assert.equal(warm.agents[0]?.tabName, "First");
	tab.name = "Renamed";
	const input = { coreId: "core", address: "t1", text: " Привет\n🌍\n" };
	async function heldSend() {
		const sent = once(submissions, "send", { signal: AbortSignal.timeout(2000) });
		const controller = new AbortController();
		let settled = false;
		const pending = fetch(`${url}/send`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(input),
			signal: controller.signal,
		}).finally(() => {
			settled = true;
		});
		void pending.catch(() => {});
		const [socket, params, reply] = (await sent) as [Socket, unknown, (result: unknown) => void];
		assert.deepEqual(params, { terminal: input.address, text: input.text });
		assert.equal(settled, false);
		return { controller, pending, reply, closed: once(socket, "close", { signal: AbortSignal.timeout(1500) }) };
	}
	const first = await heldSend();
	first.reply({ turn: 1, started: false });
	const response = await first.pending;
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { status: "accepted", coreId: "core", address: "t1", tabName: "Renamed" });
	await first.closed;

	const disconnected = await heldSend();
	disconnected.controller.abort();
	await Promise.all([assert.rejects(disconnected.pending, { name: "AbortError" }), disconnected.closed]);

	const last = await heldSend();
	await Promise.all([server.close(), last.closed, last.pending.catch(() => undefined)]);
});

function signalListeners() {
	return { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
}

test("current issue follows explicit reload, retains failed selections and recovers without issue filesystem reads", async (t) => {
	const input = await fixture(t);
	const statePath = join(input.root, "docs/forge/workspace/.local/state.json");
	const server = await start(input.options);
	t.after(server.close);
	const inspect = async () => {
		const response = await fetch(`${server.address}/api/issues/current`);
		assert.equal(response.status, 200);
		return response.json();
	};
	assert.deepEqual(await inspect(), { status: "none", issue: null, stale: false });
	const contents = JSON.stringify({ current_issue: { directory: "plans/30476-NotCreated" }, private: "not exposed" });
	await writeFixtureFile(statePath, contents);
	assert.deepEqual(await inspect(), { status: "none", issue: null, stale: false });
	await reloadAt(server.address);
	const selected = {
		status: "selected",
		issue: { id: "30476", forgeDirectory: "plans/30476-NotCreated" },
		stale: false,
	};
	assert.deepEqual(await inspect(), selected);
	assert.equal(await readFile(statePath, "utf8"), contents);
	await writeFile(statePath, "{broken");
	assert.equal((await reloadAt(server.address)).concerns.currentIssue.status, "rejected");
	assert.deepEqual(await inspect(), { ...selected, stale: true });
	await writeFile(
		statePath,
		JSON.stringify({ current_issue: { directory: join(input.directory, "outside/17-External") } }),
	);
	await reloadAt(server.address);
	assert.deepEqual(await inspect(), {
		status: "selected",
		issue: { id: "17", forgeDirectory: join(input.directory, "outside/17-External") },
		stale: false,
	});
	await rm(statePath);
	await reloadAt(server.address);
	assert.deepEqual(await inspect(), { status: "none", issue: null, stale: false });
});

test("current issue chooser persists the exact path, keeps unrelated state and rejects a live ineligible target", async (t) => {
	const input = await fixture(t);
	const first = "plans/Dev/42-Alpha";
	const second = "plans/Dev/42-Beta";
	const other = "plans/Other/42-Beta";
	for (const issue of [first, second, other]) await mkdir(join(input.root, issue), { recursive: true });
	await writeFixtureFile(join(input.root, ".env"), "BC_AI_AGENT_DEV_NAME=Dev\n");
	const statePath = join(input.root, "docs/forge/workspace/.local/state.json");
	await writeFixtureFile(
		statePath,
		`{"current_issue":{"directory":"${first}"},"private":{"value":9007199254740993}}\n`,
	);
	const server = await start(input.options);
	t.after(server.close);
	const choices = await fetch(`${server.address}/api/issues/choices`);
	assert.equal(choices.status, 200);
	assert.deepEqual(await choices.json(), {
		status: "available",
		plansDirectory: "plans/Dev",
		entries: [first, second].map((forgeDirectory) => ({ forgeDirectory })),
	});
	const url = `${server.address}/api/issues/current`;
	const save = (forgeDirectory: string) =>
		fetch(url, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ forgeDirectory }),
		});
	const saved = await save(second);
	assert.equal(saved.status, 200);
	const accepted = { status: "selected", issue: { id: "42", forgeDirectory: second }, stale: false };
	assert.deepEqual(await saved.json(), accepted);
	const before = await readFile(statePath, "utf8");
	assert.equal(JSON.parse(before).current_issue.directory, second);
	assert.match(before, /"value": 9007199254740993/);
	await rm(join(input.root, first), { recursive: true });
	await symlink(join(input.root, other), join(input.root, first), "dir");
	for (const ineligible of [first, other]) {
		const denied = await save(ineligible);
		assert.equal(denied.status, 400);
		assert.deepEqual(await denied.json(), { error: { code: "invalid_request", message: "Invalid request" } });
	}
	assert.equal(await readFile(statePath, "utf8"), before);
	assert.deepEqual(await (await fetch(url)).json(), accepted);
	await reloadAt(server.address);
	assert.deepEqual(await (await fetch(url)).json(), accepted);
});

test("shutdown drains an admitted current issue write after its HTTP client disconnects", {
	timeout: 5000,
}, async (t) => {
	const input = await fixture(t);
	const selected = "plans/Dev/42-Issue";
	const statePath = join(input.root, "docs/forge/workspace/.local/state.json");
	await mkdir(join(input.root, selected), { recursive: true });
	const server = await start({ ...input.options, env: { ...input.options.env, BC_AI_AGENT_DEV_NAME: "Dev" } });
	const began = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const originalRename = fs.rename;
	t.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
		if (args[1] === statePath) {
			began.resolve();
			await release.promise;
		}
		return originalRename(...args);
	});
	syncBuiltinESMExports();
	t.after(async () => {
		release.resolve();
		await server.close();
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	const client = request(`${server.address}/api/issues/current`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
	});
	client.on("error", () => {});
	const disconnected = Promise.withResolvers<void>();
	client.once("close", () => disconnected.resolve());
	client.end(JSON.stringify({ forgeDirectory: selected }));
	await began.promise;
	client.destroy();
	await disconnected.promise;
	const closing = server.close();
	assert.equal(await Promise.race([closing.then(() => true), delay(100, false)]), false);
	await assert.rejects(readFile(statePath), { code: "ENOENT" });
	release.resolve();
	await closing;
	assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { current_issue: { directory: selected } });
});

test("catalog and documents follow accepted reloads while exact-path comparisons stay independent", async (t) => {
	const input = await fixture(t);
	const issueA = "plans/30476-A",
		issueB = "plans/72-B";
	const planA = `${issueA}/02-A/ChunkPlan.md`,
		planB = `${issueB}/10-B/ChunkPlan.md`;
	for (const path of [planA, planB])
		await writeFixtureFile(join(input.root, path), "# Plan\n\n## Files\n\n- CREATE `new.txt`\n  - New content\n");
	const roadmap = `${issueA}/IssueRoadmap.md`;
	const spec = `${issueB}/IssueSpec.md`;
	const content = "- Chunk 1: Initial";
	await writeFile(join(input.root, roadmap), content);
	await writeFile(join(input.root, spec), "Second");
	execFileSync("git", ["-C", input.root, "add", "plans"]);
	const status = () =>
		execFileSync("git", ["-C", input.root, "--no-optional-locks", "status", "--porcelain=v1", "--", "plans"]);
	const statePath = join(input.root, "docs/forge/workspace/.local/state.json");
	await writeFixtureFile(statePath, JSON.stringify({ current_issue: { directory: issueA } }));
	const server = await start(input.options);
	t.after(server.close);
	const list = async () => {
		const response = await fetch(`${server.address}/api/issues/current/chunk-plans`);
		assert.equal(response.status, 200);
		return response.json() as Promise<ChunkPlanCatalog>;
	};
	const documents = async () => {
		const response = await fetch(`${server.address}/api/issues/current/documents`);
		assert.equal(response.status, 200);
		return response.json() as Promise<CurrentIssueDocuments>;
	};
	const before = status();
	assert.equal((await list()).defaultPlanPath, planA);
	const initial = await documents();
	assert.equal(initial.status, "available");
	assert.deepEqual(initial.documents.roadmap, {
		status: "available",
		path: roadmap,
		content,
		structure: {
			status: "valid",
			intro: [],
			items: [{ kind: "chunk", number: 1, title: "Initial", status: "planned", line: 1, details: [] }],
		},
	});
	assert.deepEqual(initial.documents.spec, { status: "missing", path: `${issueA}/IssueSpec.md` });
	assert.deepEqual(status(), before);
	await writeFile(join(input.root, roadmap), "Edited");
	const edited = status();
	await writeFile(statePath, JSON.stringify({ current_issue: { directory: issueB } }));
	assert.equal((await list()).defaultPlanPath, planA);
	assert.deepEqual((await documents()).documents?.roadmap, {
		status: "available",
		path: roadmap,
		content: "Edited",
		structure: { status: "invalid", diagnostics: [{ line: 1, message: "Add at least one '- Chunk N: title' item." }] },
	});
	await reloadAt(server.address);
	const accepted = await list();
	assert.equal(accepted.defaultPlanPath, planB);
	assert.equal(accepted.issue?.id, "72");
	const switched = await documents();
	assert.deepEqual(switched.issue, accepted.issue);
	assert.equal(switched.stale, false);
	assert.deepEqual(switched.documents?.spec, { status: "available", path: spec, content: "Second" });
	await writeFile(statePath, "{broken");
	await reloadAt(server.address);
	assert.deepEqual(await list(), { ...accepted, stale: true });
	assert.deepEqual(await documents(), { ...switched, stale: true });
	const analysis = await fetch(
		`${server.address}/api/changes/analysis?comparison=chunk-plan&planPath=${encodeURIComponent(planA)}`,
	);
	assert.equal(analysis.status, 200);
	const { comparison } = (await analysis.json()) as WorkspaceAnalysis;
	assert.equal(comparison?.kind === "chunk-plan" && comparison.planPath, planA);
	await rm(statePath);
	await reloadAt(server.address);
	assert.equal((await list()).status, "none");
	assert.deepEqual(await documents(), { status: "none", issue: null, stale: false, documents: null });
	assert.deepEqual(status(), edited);
});

test("startup loads one configuration and publishes an ordered repository snapshot without per-request effects", async (t) => {
	const input = await fixture(t);
	for (const name of ["nested", "undeclared"]) {
		execFileSync("git", ["init", "-q", join(input.root, name)]);
	}
	await writeFixtureFile(input.configPath, "repositories: [nested, absent, '.']\ncodebases: []\n");
	const previous = signalListeners();
	const server = await start(input.options);
	t.after(server.close);
	const repositories = [
		{ path: "nested", status: "available", gitRoot: await realpath(join(input.root, "nested")) },
		{ path: "absent", status: "missing" },
		{ path: ".", status: "available", gitRoot: await realpath(input.directory) },
	];
	assert.equal(server.snapshot.root, await realpath(input.root));
	assert.deepEqual(server.snapshot.repositories, repositories);
	assert.equal(Object.isFrozen(server.snapshot), true);
	assert.equal(process.listenerCount("SIGINT"), previous.SIGINT.length + 1);
	assert.equal(process.listenerCount("SIGTERM"), previous.SIGTERM.length + 1);
	for (let request = 0; request < 2; request++) {
		const response = await fetch(`${server.address}/api/workspace`);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			workspace: { root: await realpath(input.root), name: "workspace" },
			repositories,
		});
		await rm(join(input.root, "nested"), { recursive: true, force: true });
	}
	assert.strictEqual(server.close(), server.close());
	await server.close();
	assert.deepEqual(signalListeners(), previous);
});

test("workspace summary combines cached counts with live issue state and refreshes without changing Git state", async (t) => {
	const input = await fixture(t);
	const nested = join(input.root, "nested");
	const forgeDirectory = "plans/Dev/42-Alpha";
	await mkdir(join(input.root, forgeDirectory), { recursive: true });
	await writeFile(join(input.root, ".env"), "BC_AI_AGENT_DEV_NAME=Dev\n");
	await writeFile(input.configPath, "repositories: [nested, absent, '.']\ncodebases: []\n");
	const git = (cwd: string, ...args: string[]) => execFileSync("git", ["--no-optional-locks", ...args], { cwd });
	const commit = (cwd: string) =>
		git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "fixture");
	git(input.root, "init", "-q", nested);
	for (const cwd of [input.root, nested]) {
		await writeFile(join(cwd, "tracked.txt"), "baseline\n");
		git(cwd, "add", "tracked.txt");
		commit(cwd);
		git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
	}
	const server = await start(input.options);
	t.after(server.close);
	const summary = async (query = "") => {
		const response = await fetch(`${server.address}/api/workspace/summary${query}`);
		assert.equal(response.status, 200);
		return (await response.json()) as WorkspaceSummary;
	};
	const initial = await summary();
	assert.deepEqual(initial.currentIssue, { status: "none", issue: null, stale: false });
	const available = { status: "available", count: 0, base: "origin-main" };
	assert.equal(initial.outgoingCommits.max, 0);
	assert.deepEqual(initial.outgoingCommits.repositories, [
		{ path: "nested", ...available },
		{ path: ".", ...available },
	]);
	const tracked = join(input.root, "tracked.txt");
	await writeFile(tracked, "committed\n");
	git(input.root, "add", "tracked.txt");
	commit(input.root);
	const saved = await fetch(`${server.address}/api/issues/current`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ forgeDirectory }),
	});
	assert.equal(saved.status, 200);
	const selected = { status: "selected", issue: { id: "42", forgeDirectory }, stale: false };
	assert.deepEqual(await saved.json(), selected);
	assert.deepEqual(await summary(), { currentIssue: selected, outgoingCommits: initial.outgoingCommits });
	await writeFile(join(input.root, "docs/forge/workspace/.local/state.json"), "{broken");
	assert.equal((await reloadAt(server.address)).concerns.currentIssue.status, "rejected");
	const stale = { ...selected, stale: true };
	assert.deepEqual(await summary(), { currentIssue: stale, outgoingCommits: initial.outgoingCommits });

	await writeFile(tracked, "staged\n");
	git(input.root, "add", "tracked.txt");
	await writeFile(tracked, "unstaged\n");
	const indexPath = join(input.directory, ".git/index");
	const index = await readFile(indexPath);
	const status = git(input.directory, "status", "--porcelain=v1");
	const refreshed = await summary("?refresh=1");
	assert.deepEqual(await readFile(indexPath), index);
	assert.deepEqual(git(input.directory, "status", "--porcelain=v1"), status);
	assert.deepEqual(refreshed.currentIssue, stale);
	assert.equal(refreshed.outgoingCommits.max, 1);
	const ahead = { path: ".", ...available, count: 1 };
	assert.deepEqual(refreshed.outgoingCommits.repositories, [{ path: "nested", ...available }, ahead]);

	await rm(join(nested, ".git"), { recursive: true });
	const partial = await summary("?refresh=1");
	assert.deepEqual(partial.currentIssue, stale);
	assert.equal(partial.outgoingCommits.max, 1);
	assert.deepEqual(partial.outgoingCommits.repositories, [
		{ path: "nested", status: "unavailable", reason: "unavailable" },
		ahead,
	]);
});

test("socket requests collect fresh changes with startup routing and fail safely after repository loss", async (t) => {
	const input = await fixture(t);
	const nested = join(input.root, "nested");
	execFileSync("git", ["init", "-q", nested]);
	await mkdir(join(input.root, "guidance"));
	await mkdir(join(nested, "guidance"));
	await writeFixtureFile(join(input.root, "guidance/forge-codebase.yaml"), "id: workspace-owner\nroot: ..\n");
	await writeFixtureFile(join(nested, "guidance/forge-codebase.yaml"), "id: nested-owner\nroot: ..\n");
	await writeFixtureFile(
		input.configPath,
		"repositories: [nested, absent, '.']\ncodebases: [../../../guidance/forge-codebase.yaml, ../../../nested/guidance/forge-codebase.yaml]\n",
	);
	await writeFixtureFile(join(input.root, ".gitignore"), "docs/\nguidance/\nnested/\nabsent/\n");
	await writeFixtureFile(join(input.root, "tracked.txt"), "baseline\n");
	await writeFixtureFile(join(nested, "child.txt"), "baseline\n");
	for (const directory of [input.directory, nested]) {
		execFileSync("git", ["-C", directory, "add", "."]);
		execFileSync("git", [
			"-C",
			directory,
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.com",
			"commit",
			"-qm",
			"baseline",
		]);
	}
	await writeFixtureFile(join(input.root, "tracked.txt"), "first\n");
	await writeFixtureFile(join(nested, "child.txt"), "child\n");
	const indexes = await Promise.all(
		[input.directory, nested].map((directory) => readFile(join(directory, ".git/index"))),
	);
	const status = execFileSync("git", ["-C", input.directory, "status", "--porcelain=v1"]);
	const server = await start(input.options);
	t.after(server.close);
	const identity = {
		workspace: { root: await realpath(input.root), name: "workspace" },
		repositories: server.snapshot.repositories,
	};
	const expectedChange = (repo: string, path: string) => ({
		repo,
		path,
		kind: "modified",
		codebases: [repo],
	});
	assert.deepEqual(await (await fetch(`${server.address}/api/changes`)).json(), {
		codebases: {
			nested: { id: "nested-owner", root: "nested", guidance: "nested/guidance" },
			".": { id: "workspace-owner", root: ".", guidance: "guidance" },
		},
		changes: [expectedChange("nested", "nested/child.txt"), expectedChange(".", "tracked.txt")],
	});
	await writeFixtureFile(join(input.root, "tracked.txt"), "second\nextra\n");
	await writeFixtureFile(input.configPath, "not: [valid YAML");
	execFileSync("git", ["init", "-q", join(input.root, "absent")]);
	await writeFixtureFile(join(input.root, "absent/ignored.txt"), "not a startup participant\n");
	assert.deepEqual(await (await fetch(`${server.address}/api/changes`)).json(), {
		codebases: {
			nested: { id: "nested-owner", root: "nested", guidance: "nested/guidance" },
			".": { id: "workspace-owner", root: ".", guidance: "guidance" },
		},
		changes: [expectedChange("nested", "nested/child.txt"), expectedChange(".", "tracked.txt")],
	});
	assert.deepEqual(await (await fetch(`${server.address}/api/workspace`)).json(), identity);
	assert.deepEqual(
		await Promise.all([input.directory, nested].map((directory) => readFile(join(directory, ".git/index")))),
		indexes,
	);
	await rm(join(nested, ".git"), { recursive: true });
	const failed = await fetch(`${server.address}/api/changes`);
	assert.equal(failed.status, 500);
	assert.deepEqual(await failed.json(), { error: { code: "internal_error", message: "Internal server error" } });
	assert.deepEqual(await (await fetch(`${server.address}/api/workspace`)).json(), identity);
	await server.close();
	assert.deepEqual(await readFile(join(input.directory, ".git/index")), indexes[0]);
	assert.equal(await readFile(join(input.root, "tracked.txt"), "utf8"), "second\nextra\n");
	assert.equal(await readFile(join(nested, "child.txt"), "utf8"), "child\n");
	assert.deepEqual(execFileSync("git", ["-C", input.directory, "status", "--porcelain=v1"]), status);
});

test("analysis publishes startup guidance for unchanged owners and keeps it across configuration edits", async (t) => {
	const input = await fixture(t);
	await mkdir(join(input.root, "app"));
	await writeFixtureFile(join(input.root, "guides/base/forge-codebase.yaml"), "id: base\n");
	await writeFixtureFile(
		join(input.root, "guides/app/forge-codebase.yaml"),
		"id: app\nroot: ../../app\nparents: [base]\n",
	);
	await writeFixtureFile(
		input.configPath,
		"display_name: Selected workspace\nrepositories: ['.']\nparents: [base]\ncodebases: [../../../guides/base/forge-codebase.yaml, ../../../guides/app/forge-codebase.yaml]\n",
	);
	const server = await start(input.options);
	t.after(server.close);
	const workspace = [
		{ id: "codebase:base", name: "base", guidance: "guides/base", source: "workspace-parent" },
		{ id: "workspace", name: "Selected workspace", root: ".", guidance: "docs/forge/workspace", source: "workspace" },
	];
	const guidance = {
		workspace,
		codebases: {
			app: [
				...workspace,
				{ id: "codebase:app", name: "app", root: "app", guidance: "guides/app", source: "project-folder" },
			],
		},
	};
	for (let request = 0; request < 2; request++) {
		const response = await fetch(`${server.address}/api/changes/analysis`);
		assert.equal(response.status, 200);
		const body = (await response.json()) as WorkspaceAnalysis;
		assert.deepEqual(body.guidance, guidance);
		assert.deepEqual(body.codebases, {});
		assert.deepEqual(server.snapshot.guidance, guidance);
		await writeFixtureFile(input.configPath, "not: [valid YAML");
	}
	for (const path of ["workspace", "changes", "changes/file?path=not-changed.txt"]) {
		const response = await fetch(`${server.address}/api/${path}`);
		assert.equal(response.status, 200);
		assert.equal("guidance" in ((await response.json()) as object), false);
	}
});

test("termination signals dispose the listener and remove both owned signal handlers", async (t) => {
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		const input = await fixture(t);
		const previous = signalListeners();
		const server = await start(input.options);
		t.after(server.close);
		process.emit(signal);
		await server.close();
		assert.deepEqual(signalListeners(), previous);
		await assert.rejects(fetch(`${server.address}/api/workspace`));
	}
});

test("fresh startup reads current configuration declarations from its selected checkout", async (t) => {
	for (const missing of ["first", "second"]) {
		const input = await fixture(t);
		await writeFixtureFile(input.configPath, `repositories: [${missing}]\ncodebases: []\n`);
		const server = await start(input.options);
		t.after(server.close);
		assert.deepEqual(server.snapshot.repositories, [{ path: missing, status: "missing" }]);
		await server.close();
	}
});

test("configuration and repository failures refuse startup before installing termination hooks", async (t) => {
	for (const failure of ["malformed", "import", "nested", "git"] as const) {
		const input = await fixture(t);
		if (failure === "malformed") await writeFixtureFile(input.configPath, "repositories: invalid\n");
		if (failure === "import") await writeFixtureFile(input.configPath, "not: [valid YAML");
		if (failure === "nested") {
			await mkdir(join(input.root, "nested"));
			await writeFixtureFile(input.configPath, "repositories: [nested]\ncodebases: []\n");
		}
		if (failure === "git") await rm(join(input.directory, ".git"), { recursive: true });
		const previous = signalListeners();
		await assert.rejects(start(input.options));
		assert.deepEqual(signalListeners(), previous);
	}
});

test("startup publishes explicit literal configuration name instead of checkout basename", async (t) => {
	const input = await fixture(t);
	const name = "BiCo <script> & 🛠️";
	await writeFixtureFile(input.configPath, `display_name: ${JSON.stringify(name)}\nrepositories: []\ncodebases: []\n`);
	const server = await start(input.options);
	t.after(server.close);
	assert.deepEqual(await (await fetch(`${server.address}/api/workspace`)).json(), {
		workspace: { root: await realpath(input.root), name },
		repositories: [],
	});
});

test("startup handler failures affect analysis only and never expose their private cause", async (t) => {
	for (const failure of ["missing", "export", "classify", "invalid", "annotate"] as const) {
		const input = await fixture(t);
		await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: []\n");
		await mkdir(join(input.root, "docs/forge/workspace/forge-extension"), { recursive: true });
		if (failure !== "missing")
			await writeFixtureFile(
				join(input.root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
				failure === "export"
					? "export default 1;"
					: failure === "invalid"
						? "export default { api: 1, classifyNode(ctx) { ctx.classify('private-invalid-value'); } };"
						: `export default { api: 1, ${failure === "classify" ? "classifyNode" : "annotateNode"}() { throw new Error('/private/secret detail'); } };`,
			);
		const server = await start(input.options);
		t.after(server.close);
		const response = await fetch(`${server.address}/api/changes/analysis`);
		assert.equal(response.status, 500);
		const body = (await response.json()) as { error: { code: string; handler: string } };
		assert.equal(body.error.code, "internal_error");
		assert.equal(body.error.handler, failure === "annotate" ? "workspace#annotateNode" : "workspace#classifyNode");
		assert.doesNotMatch(JSON.stringify(body), /private|secret|forge-extension.ts|stack/);
		assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
		assert.equal((await fetch(`${server.address}/api/workspace`)).status, 200);
		await server.close();
	}
});

test("invocation diagnostics stay in bounded sanitized server logs, not HTTP errors", async (t) => {
	for (const asynchronous of [false, true]) {
		await t.test(asynchronous ? "async rejection" : "sync throw", async (t) => {
			const input = await fixture(t);
			const diagnostic = `/private/secret detail\n\t\u001b${"x".repeat(2000)}`;
			await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: []\n");
			await writeFixtureFile(
				join(input.root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
				`export default { api: 1, annotateNode: ${asynchronous ? "async " : ""}() => { throw new Error(${JSON.stringify(diagnostic)}); } };`,
			);
			const logged = t.mock.method(console, "error", () => {});
			const server = await start(input.options);
			t.after(server.close);
			const response = await fetch(`${server.address}/api/changes/analysis`);
			assert.equal(response.status, 500);
			assert.deepEqual(await response.json(), {
				error: { code: "internal_error", message: "Internal server error", handler: "workspace#annotateNode" },
			});
			assert.equal(logged.mock.calls.length, 1);
			const message = logged.mock.calls[0]?.arguments[0];
			assert.equal(typeof message, "string");
			assert.match(
				message,
				/^Forge workspace request failed: Analysis handler failed: workspace#annotateNode: \/private\/secret detail {3}x+$/,
			);
			assert.doesNotMatch(message, /\p{Cc}/u);
			assert.equal(message.length, "Forge workspace request failed: ".length + 1600);
			assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
			await server.close();
		});
	}
});

test("simultaneous analysis runs and light requests remain independent", async (t) => {
	const input = await fixture(t);
	await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: []\n");
	await writeFixtureFile(
		join(input.root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
		"export default { api: 1, async annotateNode(ctx) { if (ctx.node.path !== '.') return; await new Promise(resolve => setTimeout(resolve, 20)); ctx.node.notice('one invocation'); } };",
	);
	const server = await start(input.options);
	t.after(server.close);
	const [first, second, light] = await Promise.all([
		fetch(`${server.address}/api/changes/analysis`),
		fetch(`${server.address}/api/changes/analysis`),
		fetch(`${server.address}/api/changes`),
	]);
	for (const response of [first, second]) {
		assert.equal(response.status, 200);
		const body = (await response.json()) as WorkspaceAnalysis;
		assert.deepEqual(body.nodes["."]?.signalCounts, { notice: 1, warning: 0 });
		assert.equal(body.nodes["."]?.signals.length, 1);
	}
	assert.equal(light.status, 200);
	assert.equal("nodes" in ((await light.json()) as WorkspaceChanges), false);
});

test("a disconnected analysis client aborts its cooperative handler while light requests remain available", async (t) => {
	const input = await fixture(t);
	const started = join(input.directory, "analysis-started");
	const cancelled = join(input.directory, "analysis-cancelled");
	await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: []\n");
	await writeFixtureFile(
		join(input.root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
		`import { writeFile } from 'node:fs/promises'; export default { api: 1, async annotateNode(ctx) { await writeFile(${JSON.stringify(started)}, 'started'); await new Promise(resolve => ctx.signal.addEventListener('abort', resolve, {once:true})); await writeFile(${JSON.stringify(cancelled)}, 'cancelled'); ctx.signal.throwIfAborted(); } };`,
	);
	const server = await start(input.options);
	t.after(server.close);
	const client = new AbortController();
	const request = fetch(`${server.address}/api/changes/analysis`, { signal: client.signal }).catch(() => undefined);
	async function waitFor(path: string) {
		for (let attempt = 0; attempt < 100; attempt++) {
			try {
				return await readFile(path, "utf8");
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		}
		throw new Error("Handler observation timed out");
	}
	assert.equal(await waitFor(started), "started");
	client.abort();
	await request;
	assert.equal(await waitFor(cancelled), "cancelled");
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
});

test("assembled file routes return live patches and context while isolating analysis failures", async (t) => {
	const input = await fixture(t);
	const git = (args: string[]) => execFileSync("git", ["-C", input.directory, ...args]);
	await writeFixtureFile(join(input.root, "tracked.txt"), "old\n");
	git(["add", "."]);
	git(["-c", "user.name=Fixture", "-c", "user.email=f@example.com", "commit", "-qm", "baseline"]);
	await writeFixtureFile(join(input.root, "tracked.txt"), "new\n");
	await writeFixtureFile(
		join(input.root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
		"export default { api: 1, annotateNode() { throw new Error('private handler failure') } };\n",
	);
	await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: []\n");
	const index = await readFile(join(input.directory, ".git/index"));
	const server = await start(input.options);
	t.after(server.close);
	const diffResponse = await fetch(`${server.address}/api/changes/file?path=tracked.txt`);
	assert.equal(diffResponse.status, 200);
	const diff = (await diffResponse.json()) as import("../../components/api-contract/index.ts").WorkspaceFileDiff;
	assert.equal(diff.kind, "text");
	if (diff.kind !== "text") throw new Error("Expected text diff");
	assert.match(diff.patch, /-old\n\+new\n/);
	assert.equal(diff.context, 3);
	const full = (await (
		await fetch(`${server.address}/api/changes/file?path=tracked.txt&context=all`)
	).json()) as typeof diff;
	assert.equal(full.context, "all");
	assert.equal(full.patch, diff.patch);
	assert.equal((await fetch(`${server.address}/api/changes/analysis`)).status, 500);
	assert.equal((await fetch(`${server.address}/api/changes/file?path=tracked.txt`, { method: "HEAD" })).status, 200);
	await writeFixtureFile(join(input.root, "tracked.txt"), "old\n");
	const readKind = async () =>
		((await (await fetch(`${server.address}/api/changes/file?path=tracked.txt`)).json()) as { kind: string }).kind;
	assert.equal(await readKind(), "metadata_only", "the selected patch uses live bytes and retained membership");
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
	assert.equal(await readKind(), "not_changed");
	assert.deepEqual(await readFile(join(input.directory, ".git/index")), index);
	await rm(join(input.directory, ".git"), { recursive: true });
	const failed = await fetch(`${server.address}/api/changes/file?path=tracked.txt`);
	assert.equal(failed.status, 500);
	assert.deepEqual(await failed.json(), { error: { code: "internal_error", message: "Internal server error" } });
	await server.close();
});

test("disconnecting an assembled file request drains its filter and scratch while light collection stays usable", {
	timeout: 10_000,
}, async (t) => {
	const input = await fixture(t);
	const { lstat } = await import("node:fs/promises");
	const marker = join(input.directory, "file-filter-started.json");
	const script = join(input.directory, "file-filter.mjs");
	await writeFixtureFile(join(input.root, ".gitattributes"), "file.slow filter=hanging\n");
	await writeFixtureFile(join(input.root, "file.slow"), "baseline\n");
	const git = (args: string[]) => execFileSync("git", ["-C", input.directory, ...args]);
	git(["add", "workspace"]);
	git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "baseline"]);
	await writeFixtureFile(join(input.root, "file.slow"), "updated\n");
	await writeFixtureFile(
		script,
		`import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
if (!process.env.GIT_INDEX_FILE) process.stdin.pipe(process.stdout);
else {
  process.on('SIGTERM', () => {});
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.stdout.write('ready');setInterval(()=>{},1000)"], {stdio: ['ignore', 'pipe', 'ignore']});
  child.stdout.once('data', () => writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pids: [process.pid, child.pid], index: process.env.GIT_INDEX_FILE, objects: process.env.GIT_OBJECT_DIRECTORY})));
  setInterval(() => {}, 1000);
}
`,
	);
	git(["config", "filter.hanging.clean", `${process.execPath} ${script}`]);
	git(["config", "filter.hanging.required", "true"]);
	const index = await readFile(join(input.directory, ".git/index"));
	const server = await start(input.options);
	t.after(server.close);
	const client = new AbortController();
	t.after(() => client.abort());
	let observed: { pids: number[]; index: string; objects?: string } | undefined;
	t.after(() => {
		for (const pid of observed?.pids ?? []) {
			try {
				process.kill(pid, "SIGKILL");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
		}
	});
	const request = fetch(`${server.address}/api/changes/file?path=file.slow`, {
		signal: client.signal,
	});
	const disconnected = assert.rejects(request, /abort/i);
	for (let attempt = 0; attempt < 200; attempt++) {
		try {
			observed = JSON.parse(await readFile(marker, "utf8"));
			break;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
	assert.ok(observed, "normalization filter started");
	assert.equal(observed.pids.length, 2);
	assert.ok(observed.index);
	assert.equal(observed.objects, undefined);
	// The pending patch does not own this client's collection.
	const light = await fetch(`${server.address}/api/changes`, { signal: AbortSignal.timeout(2000) });
	assert.equal(light.status, 200);
	assert.deepEqual(await light.json(), {
		codebases: {},
		changes: [{ repo: ".", path: "file.slow", kind: "modified", codebases: [] }],
	});
	client.abort();
	await disconnected;
	let drained = false;
	for (let attempt = 0; attempt < 200; attempt++) {
		try {
			await lstat(observed.index);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			drained = true;
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.ok(drained, "disconnect drained the source operation and removed its scratch index");
	await assert.rejects(lstat(observed.index), { code: "ENOENT" });
	for (const pid of observed.pids) {
		try {
			const stat = await readFile(`/proc/${pid}/stat`, "utf8");
			assert.match(stat.slice(stat.lastIndexOf(")") + 2), /^[ZX] /);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	git(["config", "filter.hanging.clean", "cat"]);
	const recovered = await fetch(`${server.address}/api/changes/file?path=file.slow`, {
		signal: AbortSignal.timeout(2000),
	});
	assert.equal(recovered.status, 200);
	const recoveredDiff = (await recovered.json()) as { kind: string; patch: string };
	assert.equal(recoveredDiff.kind, "text");
	assert.match(recoveredDiff.patch, /-baseline\n\+updated\n/);
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
	assert.deepEqual(await readFile(join(input.directory, ".git/index")), index);
	assert.equal(await readFile(join(input.root, "file.slow"), "utf8"), "updated\n");
	await server.close();
});

test("startup validates all rooted chains and workspace ancestry before importing handlers or listening", async (t) => {
	for (const failure of ["rooted", "workspace", "missing-root", "merge"] as const) {
		const input = await fixture(t);
		const guide = join(input.root, "docs/forge/workspace");
		const imported = join(input.directory, "imported");
		await writeFixtureFile(
			join(guide, "forge-extension/forge-extension.ts"),
			`import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(imported)},'executed'); export default { api: 1, annotateNode() {} };`,
		);
		await mkdir(join(guide, "api"));
		await mkdir(join(guide, "a"));
		await mkdir(join(guide, "b"));
		await writeFixtureFile(
			join(guide, "api/forge-codebase.yaml"),
			`id: api\nroot: .\nparents: [${failure === "merge" ? "a, b" : failure === "rooted" || failure === "missing-root" ? "missing" : ""}]\n`,
		);
		await writeFixtureFile(join(guide, "a/forge-codebase.yaml"), "id: a\n");
		await writeFixtureFile(join(guide, "b/forge-codebase.yaml"), "id: b\n");
		await writeFixtureFile(join(guide, "forge-codebase.yaml"), "id: missing\nroot: absent\n");
		await writeFixtureFile(
			input.configPath,
			`repositories: []\nparents: [${failure === "workspace" ? "missing" : failure === "merge" ? "b, a" : ""}]\ncodebases: [${failure === "workspace" ? "" : "api/forge-codebase.yaml, a/forge-codebase.yaml, b/forge-codebase.yaml, forge-codebase.yaml"}]\n`,
		);
		const before = signalListeners();
		await assert.rejects(
			start(input.options),
			failure === "merge" ? /Contradictory ordering/ : /requires unavailable parent.*missing/,
		);
		await assert.rejects(readFile(imported), { code: "ENOENT" });
		assert.deepEqual(signalListeners(), before);
		const probe = createServer();
		await new Promise<void>((resolve, reject) => {
			probe.once("error", reject);
			probe.listen(Number(input.options.env.ZD_AI_FORGE_PORT), "127.0.0.1", resolve);
		});
		await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
	}
});

test("startup leaves unrelated rootless ancestry unresolved and skips optional unavailable registrations", async (t) => {
	const input = await fixture(t);
	const guide = join(input.root, "docs/forge/workspace");
	await writeFixtureFile(join(guide, "forge-codebase.yaml"), "id: unused\nparents: [missing]\n");
	await writeFixtureFile(
		input.configPath,
		"repositories: []\ncodebases: [forge-codebase.yaml, missing/forge-codebase.yaml]\n",
	);
	const server = await start(input.options);
	t.after(server.close);
	assert.deepEqual(rootedCodebases(server.snapshot.workspaceConfig), []);
	assert.equal(server.snapshot.workspaceConfig.guides[0]?.id, "unused");
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
});

test("a broken rooted participant fails analysis only after Refresh finds an owned change", async (t) => {
	const input = await fixture(t);
	const guide = join(input.root, "docs/forge/workspace/broken");
	await mkdir(join(input.root, "owned"));
	await writeFixtureFile(join(input.root, ".gitignore"), "docs/\n");
	await writeFixtureFile(join(guide, "forge-codebase.yaml"), "id: broken\nroot: ../../../../owned\n");
	await writeFixtureFile(
		join(guide, "forge-extension/forge-extension.ts"),
		"throw new Error('/private/broken extension');\n",
	);
	await writeFixtureFile(input.configPath, "repositories: ['.']\ncodebases: [broken/forge-codebase.yaml]\n");
	execFileSync("git", ["-C", input.directory, "add", "."]);
	execFileSync("git", [
		"-C",
		input.directory,
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.com",
		"commit",
		"-qm",
		"baseline",
	]);
	await writeFixtureFile(join(input.root, "outside.txt"), "unassigned\n");
	const index = await readFile(join(input.directory, ".git/index"));
	const server = await start(input.options);
	t.after(server.close);
	const initial = await fetch(`${server.address}/api/changes/analysis`);
	assert.equal(initial.status, 200);
	const analysis = (await initial.json()) as WorkspaceAnalysis;
	assert.deepEqual(analysis.handlers, {});
	await writeFixtureFile(join(input.root, "owned/change.txt"), "now applicable\n");
	const refreshed = await fetch(`${server.address}/api/changes/analysis`);
	assert.equal(refreshed.status, 500);
	assert.deepEqual(await refreshed.json(), {
		error: { code: "internal_error", message: "Internal server error", handler: "codebase:broken#classifyNode" },
	});
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
	assert.equal((await fetch(`${server.address}/api/workspace`)).status, 200);
	assert.deepEqual(await readFile(join(input.directory, ".git/index")), index);
});

test("protected reload recovers independent local concerns while startup declarations stay fixed", async (t) => {
	const input = await fixture(t);
	const userDirectory = join(input.directory, "user-config/zd-forge");
	await mkdir(userDirectory, { recursive: true });
	await writeFile(join(userDirectory, "config.yaml"), "serverHubUrl: null\n");
	const diagnostics = t.mock.method(console, "error", () => {});
	const server = await start(input.options);
	t.after(server.close);
	assert.equal(diagnostics.mock.calls.length, 1);
	assert.match(String(diagnostics.mock.calls[0]?.arguments[0]), /configuration unavailable.*config.yaml.*serverHubUrl/);
	const statePath = join(dirname(input.configPath), ".local/state.json");
	await assert.rejects(readFile(statePath), { code: "ENOENT" });
	const identity = await (await fetch(`${server.address}/api/workspace`)).json();
	const reload = async () => {
		const response = await fetch(`${server.address}/api/configuration/reload`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		assert.equal(response.status, 200);
		return (await response.json()) as {
			ok: boolean;
			concerns: Record<
				string,
				{
					status: "accepted" | "rejected";
					source: { scope: string; path: string; provenance: string };
					retainedPriorValue: boolean;
				}
			>;
		};
	};
	const rejected = await reload();
	assert.equal(rejected.ok, false);
	assert.equal(rejected.concerns.serverHubUrl?.status, "rejected");
	assert.equal(rejected.concerns.serverHubUrl?.retainedPriorValue, false);
	assert.equal(rejected.concerns.servers?.status, "accepted");
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
	await writeFile(
		join(userDirectory, "config.yaml"),
		`serverHubUrl: http://127.0.0.1:${await availablePort()}/base/\n`,
	);
	await writeFile(join(userDirectory, "server-hub.yaml"), "servers: []\n");
	const recovered = await reload();
	assert.equal(recovered.ok, true);
	assert.deepEqual(recovered.concerns.serverHubUrl?.source, {
		scope: "user",
		path: join(userDirectory, "config.yaml"),
		provenance: "file",
	});
	assert.deepEqual(recovered.concerns.currentIssue?.source, {
		scope: "workspace",
		path: statePath,
		provenance: "default",
	});
	await writeFile(join(userDirectory, "config.yaml"), "serverHubUrl: null\n");
	await mkdir(dirname(statePath));
	await writeFile(statePath, '{"current_issue":{"directory":"plans/stale"}}');
	await writeFile(input.configPath, "not: [valid YAML");
	await writeFile(join(input.root, ".env"), "ZD_AI_FORGE_PORT=not-a-port\n");
	Object.assign(input.options.env, {
		XDG_CONFIG_HOME: join(input.directory, "another-user"),
		ZD_AI_FORGE_WORKSPACE_GUIDE: "another-guide",
		ZD_AI_FORGE_PORT: "invalid",
	});
	const partial = await reload();
	assert.equal(partial.ok, false);
	assert.equal(partial.concerns.serverHubUrl?.status, "rejected");
	assert.equal(partial.concerns.serverHubUrl?.retainedPriorValue, true);
	assert.equal(partial.concerns.currentIssue?.status, "accepted");
	assert.equal(partial.concerns.currentIssue?.source.path, statePath);
	assert.deepEqual(await (await fetch(`${server.address}/api/workspace`)).json(), identity);
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
});

async function readHub(address: string, send = fetch) {
	const response = await send(`${address}/api/server-hub/servers`, { signal: AbortSignal.timeout(2000) });
	assert.equal(response.status, 200);
	return (await response.json()) as import("../../components/server-hub/index.ts").ServerHubSnapshot;
}

async function waitForHub(
	address: string,
	accept: (snapshot: import("../../components/server-hub/index.ts").ServerHubSnapshot) => boolean,
	send = fetch,
) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const snapshot = await readHub(address, send);
		if (accept(snapshot)) return snapshot;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("Hub observation timed out");
}

test("a hosted hub probes explicit remote and self registrations and applies independent reloads", async (t) => {
	const remoteInput = await fixture(t);
	const hostInput = await fixture(t);
	const remote = await start({ ...remoteInput.options, serverHub: true });
	t.after(remote.close);
	const userDirectory = join(hostInput.directory, "user-config/zd-forge");
	const registrationsPath = join(userDirectory, "server-hub.yaml");
	const selfUrl = `http://127.0.0.1:${hostInput.options.env.ZD_AI_FORGE_PORT}/`;
	const unavailableUrl = `http://127.0.0.1:${await availablePort()}/`;
	const registrations = [
		{ id: "remote", name: "Remote workspace", url: `${remote.address}/` },
		{ id: "self", name: "Explicit self", url: selfUrl },
		{ id: "unavailable", name: "Unavailable workspace", url: unavailableUrl },
	];
	await writeFixtureFile(registrationsPath, JSON.stringify({ servers: registrations }));

	const host = await start({ ...hostInput.options, serverHub: true });
	t.after(host.close);
	assert.deepEqual(await readSelection(host.address), {
		source: { status: "unconfigured", url: null },
		servers: null,
		lastSuccessAt: null,
		error: null,
		stale: false,
	});
	await writeFixtureFile(join(userDirectory, "config.yaml"), `serverHubUrl: ${selfUrl}\n`);
	await reloadAt(host.address);
	await waitForSelection(host.address, (snapshot) => snapshot.servers?.length === 3);
	const observed = await waitForHub(host.address, (snapshot) =>
		snapshot.servers.every((server) => server.availability.status !== "unknown"),
	);
	assert.deepEqual(
		observed.servers.map(({ availability: _availability, workspaceRoot: _workspaceRoot, ...server }) => server),
		registrations,
	);
	assert.deepEqual(
		observed.servers.map((server) => server.workspaceRoot),
		[remote.snapshot.root, host.snapshot.root, null],
	);
	assert.deepEqual(
		observed.servers.map((server) => server.availability.status),
		["reachable", "reachable", "unavailable"],
	);
	assert.deepEqual(await readHub(remote.address), { servers: [] });
	for (const server of [remote, host]) {
		assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
		assert.equal((await fetch(`${server.address}/api/workspace`)).status, 200);
	}
	assert.equal(
		(await fetch(`${host.address}/api/server-hub/servers`, { headers: { origin: "http://foreign.invalid" } })).status,
		403,
	);
	const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
		const probe = request(
			`${host.address}/api/server-hub/servers`,
			{ headers: { host: "foreign.invalid" } },
			(response) => {
				response.resume();
				response.once("end", () => resolve(response.statusCode));
			},
		);
		probe.once("error", reject);
		probe.end();
	});
	assert.equal(foreignHost, 403);
	const reload = async () => {
		const response = await fetch(`${host.address}/api/configuration/reload`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
			signal: AbortSignal.timeout(2000),
		});
		assert.equal(response.status, 200);
		return (await response.json()) as import("../../components/configuration/index.ts").ConfigurationReloadResult;
	};
	await writeFixtureFile(registrationsPath, "servers: null\n");
	const rejected = await reload();
	assert.equal(rejected.concerns.servers.status, "rejected");
	assert.equal(rejected.concerns.servers.retainedPriorValue, true);
	assert.deepEqual(await readHub(host.address), observed);
	await writeFixtureFile(join(userDirectory, "config.yaml"), "serverHubUrl: null\n");
	const renamed = { ...registrations[0], name: "Renamed workspace" };
	await writeFixtureFile(registrationsPath, JSON.stringify({ servers: [renamed] }));
	const partial = await reload();
	assert.equal(partial.ok, false);
	assert.equal(partial.concerns.serverHubUrl.status, "rejected");
	assert.equal(partial.concerns.servers.status, "accepted");
	const retained = await readHub(host.address);
	assert.equal(retained.servers.length, 1);
	const retainedServer = retained.servers[0];
	assert.ok(retainedServer);
	assert.deepEqual({ id: retainedServer.id, name: retainedServer.name, url: retainedServer.url }, renamed);
	assert.equal(retainedServer.availability.status, "reachable");
	assert.ok(retainedServer.availability.lastReachableAt);
	assert.ok(retainedServer.availability.lastReachableAt >= (observed.servers[0]?.availability.lastReachableAt ?? ""));
	await writeFixtureFile(join(userDirectory, "config.yaml"), `serverHubUrl: ${remote.address}/\n`);
	await writeFixtureFile(registrationsPath, JSON.stringify({ servers: [registrations[1]] }));
	assert.equal((await reload()).ok, true);
	const learnedRemote = await waitForSelection(host.address, (snapshot) => snapshot.servers?.length === 0);
	assert.equal(learnedRemote.source.url, `${remote.address}/`);
	await waitForHub(host.address, (snapshot) => snapshot.servers[0]?.availability.status === "reachable");
	assert.equal((await fetch(`${host.address}/api/changes`)).status, 200);
});

test("host inspection distinguishes an unavailable initial list from valid empty defaults and recovers", async (t) => {
	for (const initial of [undefined, "servers: []\n", "servers: null\n"]) {
		const input = await fixture(t);
		const registrations = join(input.directory, "user-config/zd-forge/server-hub.yaml");
		if (initial !== undefined) await writeFixtureFile(registrations, initial);
		const diagnostics = t.mock.method(console, "error", () => {});
		const server = await start({ ...input.options, serverHub: true });
		t.after(server.close);
		const response = await fetch(`${server.address}/api/server-hub/servers`);
		assert.equal(response.status, initial === "servers: null\n" ? 503 : 200);
		if (response.status === 503) {
			assert.equal(diagnostics.mock.calls.length, 1);
			assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
			await writeFixtureFile(registrations, "servers: []\n");
			const reloaded = await fetch(`${server.address}/api/configuration/reload`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			});
			assert.equal(reloaded.status, 200);
			assert.deepEqual(await readHub(server.address), { servers: [] });
		} else {
			assert.deepEqual(await response.json(), { servers: [] });
		}
		await server.close();
		diagnostics.mock.restore();
	}
});

test("app serializes overlapping reloads through accepted-list application and superseded work drainage", {
	timeout: 10000,
}, async (t) => {
	const input = await fixture(t);
	const registrations = join(input.directory, "user-config/zd-forge/server-hub.yaml");
	await writeFixtureFile(registrations, "servers: [{id: old, name: Old, url: 'http://old.invalid/'}]\n");
	const nativeFetch = globalThis.fetch;
	let began: (() => void) | undefined;
	const started = new Promise<void>((resolve) => {
		began = resolve;
	});
	let release: (() => void) | undefined;
	let superseded: (() => void) | undefined;
	const aborted = new Promise<void>((resolve) => {
		superseded = resolve;
	});
	t.mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		if (String(url) !== "http://old.invalid/api/workspace") {
			return Promise.resolve(Response.json({ workspace: { root: "/remote", name: "Remote" }, repositories: [] }));
		}
		began?.();
		return new Promise<Response>((_resolve, reject) => {
			release = () => reject(new Error("Superseded probe drained"));
			options?.signal?.addEventListener("abort", () => superseded?.(), { once: true });
		});
	});
	const server = await start({ ...input.options, serverHub: true });
	t.after(async () => {
		release?.();
		await server.close();
	});
	await started;
	const reload = () =>
		nativeFetch(`${server.address}/api/configuration/reload`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
			signal: AbortSignal.timeout(2000),
		});
	await writeFixtureFile(registrations, "servers: [{id: first, name: First, url: 'http://first.invalid/'}]\n");
	const first = reload();
	await aborted;
	await writeFixtureFile(registrations, "servers: []\n");
	let secondCompleted = false;
	const second = reload().then((response) => {
		secondCompleted = true;
		return response;
	});
	const during = await nativeFetch(`${server.address}/api/server-hub/servers`);
	assert.equal(during.status, 200);
	assert.equal(((await during.json()) as { servers: { id: string }[] }).servers[0]?.id, "first");
	assert.equal(secondCompleted, false);
	release?.();
	for (const response of await Promise.all([first, second])) {
		assert.equal(response.status, 200);
		assert.equal(((await response.json()) as { ok: boolean }).ok, true);
	}
	const final = await nativeFetch(`${server.address}/api/server-hub/servers`);
	assert.deepEqual(await final.json(), { servers: [] });
	await server.close();
});

test("occupied-port host startup creates no probe or consumer work or signal handlers", async (t) => {
	const input = await fixture(t);
	await writeFixtureFile(
		join(input.directory, "user-config/zd-forge/server-hub.yaml"),
		"servers: [{id: remote, name: Remote, url: 'http://never-probed.invalid/'}]\n",
	);
	await writeFixtureFile(
		join(input.directory, "user-config/zd-forge/config.yaml"),
		"serverHubUrl: http://never-fetched.invalid/\n",
	);
	const port = createServer();
	await new Promise<void>((resolve, reject) => {
		port.once("error", reject);
		port.listen(Number(input.options.env.ZD_AI_FORGE_PORT), "127.0.0.1", resolve);
	});
	t.after(() => new Promise<void>((resolve) => port.close(() => resolve())));
	const fetches = t.mock.method(globalThis, "fetch", async () => {
		throw new Error("Unexpected hub probe");
	});
	const previous = signalListeners();
	await assert.rejects(start({ ...input.options, serverHub: true }), { code: "EADDRINUSE" });
	assert.equal(fetches.mock.calls.length, 0);
	assert.deepEqual(signalListeners(), previous);
});

async function readSelection(address: string, send = fetch) {
	const response = await send(`${address}/api/server-hub/selection`, { signal: AbortSignal.timeout(2000) });
	assert.equal(response.status, 200);
	return (await response.json()) as import("../../components/server-hub/index.ts").SelectedHubSnapshot;
}

async function waitForSelection(
	address: string,
	accept: (snapshot: import("../../components/server-hub/index.ts").SelectedHubSnapshot) => boolean,
	send = fetch,
) {
	const deadline = Date.now() + 2000;
	while (Date.now() < deadline) {
		const snapshot = await readSelection(address, send);
		if (accept(snapshot)) return snapshot;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("Selected hub observation timed out");
}

async function reloadAt(address: string, send = fetch) {
	const response = await send(`${address}/api/configuration/reload`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{}",
		signal: AbortSignal.timeout(2000),
	});
	assert.equal(response.status, 200);
	return (await response.json()) as import("../../components/configuration/index.ts").ConfigurationReloadResult;
}

test("cross-workspace agents use only selected peers on demand and drain stalled peer reads on shutdown", {
	timeout: 15_000,
}, async (t) => {
	const nativeFetch = globalThis.fetch;
	const outbound: string[] = [];
	t.mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		outbound.push(url instanceof Request ? url.url : String(url));
		return nativeFetch(url, options);
	});
	const workspace = async (coreId: string) => {
		const input = await fixture(t, { git: false });
		const endpoint = join(input.directory, "core.sock");
		const root = { type: "block", content: { terminal: "t1" } };
		const spaces = [{ id: "space", folder: input.root, tabs: [{ id: "tab", name: "First", root }] }];
		const terminals = [{ address: "t1", state: "live", labels: {}, status: { state: "idle", app: "Pi" } }];
		const replies = new Map<string, unknown>([
			["hello", { generation: 1, framed: false, core: { id: coreId }, methods: ["doc.get", "terminal.list"] }],
			["doc.get", { version: 1, value: { spaces } }],
			["terminal.list", { terminals }],
		]);
		let connections = 0;
		const core = createServer((socket) => {
			connections++;
			createInterface({ input: socket }).on("line", (line) => {
				const { id, method } = JSON.parse(line);
				socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: replies.get(method) })}\n`);
			});
		});
		core.listen(endpoint);
		await once(core, "listening");
		t.after(() => {
			core.close();
		});
		return {
			options: { ...input.options, env: { ...input.options.env, HC_SOCKET: endpoint } },
			connections: () => connections,
		};
	};
	const noMatch = { status: "no_match", observedAt: new Date().toISOString(), diagnostic: "No matching space." };
	const stalled = Promise.withResolvers<ServerResponse>();
	let block = false;
	const stub = createHttpServer((request, response) => {
		if (request.url === "/legacy/api/workspace" || request.url === "/nomatch/api/workspace") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ workspace: { root: "/stub", name: "Stub" }, repositories: [] }));
		} else if (request.url === "/nomatch/api/workspace/agents") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(noMatch));
		} else if (block && request.url === "/legacy/api/workspace/agents") {
			stalled.resolve(response);
		} else {
			response.writeHead(404);
			response.end("private legacy diagnostics");
		}
	});
	stub.listen(0, "127.0.0.1");
	await once(stub, "listening");
	t.after(async () => {
		stub.closeAllConnections();
		await new Promise<void>((resolve, reject) => stub.close((error) => (error ? reject(error) : resolve())));
	});
	const address = stub.address();
	assert.ok(address && typeof address !== "string");
	const legacyUrl = `http://127.0.0.1:${address.port}/legacy/`;
	const noMatchUrl = `http://127.0.0.1:${address.port}/nomatch/`;
	const coreB = await workspace("core-b");
	const peer = await start(coreB.options);
	t.after(peer.close);
	const coreA = await workspace("core-a");
	const user = join(coreA.options.env.XDG_CONFIG_HOME, "zd-forge");
	const selfUrl = `http://127.0.0.1:${coreA.options.env.ZD_AI_FORGE_PORT}/`;
	const registrations = [
		{ id: "self", name: "Active", url: selfUrl },
		{ id: "peer", name: "Peer B", url: `${peer.address}/` },
		{ id: "legacy", name: "Legacy", url: legacyUrl },
		{ id: "alias", name: "Legacy alias", url: legacyUrl },
		{ id: "nomatch", name: "No match", url: noMatchUrl },
	];
	await writeFixtureFile(join(user, "server-hub.yaml"), JSON.stringify({ servers: registrations }));
	const active = await start({ ...coreA.options, serverHub: true });
	t.after(active.close);
	const reachable = await waitForHub(
		active.address,
		({ servers }) =>
			servers.length === registrations.length && servers.every((entry) => entry.availability.status === "reachable"),
		nativeFetch,
	);
	assert.equal(coreA.connections(), 0);
	assert.equal(coreB.connections(), 0);
	const url = `${active.address}/api/workspaces/agents`;
	const agents = async () => {
		outbound.length = 0;
		const response = await nativeFetch(url);
		assert.equal(response.status, 200);
		return (await response.json()) as CrossWorkspaceAgents;
	};
	const unconfigured = await agents();
	assert.equal(unconfigured.servers, null);
	assert.equal(unconfigured.current.status, "available");
	assert.equal(unconfigured.current.coreId, "core-a");
	assert.equal(outbound.length, 0);
	assert.equal(coreA.connections(), 1);

	await writeFixtureFile(join(user, "config.yaml"), `serverHubUrl: ${selfUrl}\n`);
	assert.equal((await reloadAt(active.address, nativeFetch)).ok, true);
	const learned = await waitForSelection(active.address, (snapshot) => snapshot.servers !== null, nativeFetch);
	assert.deepEqual(learned.servers, reachable.servers);
	const summary = await nativeFetch(`${active.address}/api/workspaces/summaries?refresh=1`);
	assert.equal(summary.status, 200);
	assert.equal(((await summary.json()) as WorkspaceSummaries).servers?.[1]?.status, "available");
	assert.ok(outbound.includes(`${peer.address}/api/workspace/summary`));
	assert.equal(coreA.connections(), 1);
	assert.equal(coreB.connections(), 0);

	const { current, servers } = await agents();
	assert.deepEqual(
		outbound.sort(),
		[
			`${peer.address}/api/workspace/agents`,
			`${legacyUrl}api/workspace/agents`,
			`${noMatchUrl}api/workspace/agents`,
		].sort(),
	);
	assert.ok(coreA.connections() >= 1 && coreA.connections() <= 2);
	assert.equal(coreB.connections(), 1);
	assert.equal(current.status, "available");
	assert.equal(current.coreId, "core-a");
	assert.deepEqual(current.agents, [{ address: "t1", tabId: "tab", tabName: "First", kind: "Pi", state: "idle" }]);
	assert.ok(servers);
	assert.deepEqual(
		servers.map(({ id, name, url }) => ({ id, name, url })),
		registrations,
	);
	assert.deepEqual(servers[0], { ...registrations[0], status: "available", observation: current, error: null });
	const remote = servers[1];
	assert.ok(remote);
	assert.equal(remote.status, "available");
	assert.equal(remote.observation.status, "available");
	assert.equal(remote.observation.coreId, "core-b");
	assert.deepEqual(remote.observation.agents, current.agents);
	for (const entry of servers.slice(2, 4)) {
		assert.equal(entry.status, "unavailable");
		assert.equal(entry.observation, null);
		assert.ok(entry.error && entry.error.length <= 320);
		assert.doesNotMatch(entry.error, /private/);
	}
	assert.deepEqual(servers[4], { ...registrations[4], status: "available", observation: noMatch, error: null });
	assert.deepEqual(await readSelection(active.address, nativeFetch), learned);
	assert.deepEqual(await readHub(active.address, nativeFetch), reachable);

	block = true;
	const pending = nativeFetch(url).catch(() => undefined);
	const response = await stalled.promise;
	assert.ok(response.socket);
	const closed = once(response.socket, "close", { signal: AbortSignal.timeout(1500) });
	await Promise.all([active.close(), closed, pending]);
	assert.equal(response.writableEnded, false);
});

test("workspace summaries read only selected peers and refresh only the active workspace", {
	timeout: 15_000,
}, async (t) => {
	const nativeFetch = globalThis.fetch;
	const outbound: string[] = [];
	t.mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		outbound.push(url instanceof Request ? url.url : String(url));
		return nativeFetch(url, options);
	});
	const legacy = createHttpServer((request, response) => {
		if (request.url === "/api/workspace") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ workspace: { root: "/legacy", name: "Legacy" }, repositories: [] }));
		} else {
			response.writeHead(404);
			response.end("private legacy diagnostics");
		}
	});
	await new Promise<void>((resolve) => legacy.listen(0, "127.0.0.1", resolve));
	t.after(async () => {
		legacy.closeAllConnections();
		await new Promise<void>((resolve, reject) => legacy.close((error) => (error ? reject(error) : resolve())));
	});
	const address = legacy.address();
	assert.ok(address && typeof address !== "string");
	const legacyUrl = `http://127.0.0.1:${address.port}/`;

	const commit = (cwd: string) =>
		execFileSync(
			"git",
			["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "--allow-empty", "-qm", "fixture"],
			{ cwd },
		);
	const workspace = async (directory: string) => {
		const input = await fixture(t);
		commit(input.root);
		execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: input.root });
		const state = join(input.root, "docs/forge/workspace/.local/state.json");
		await writeFixtureFile(state, JSON.stringify({ current_issue: { directory } }));
		return { ...input, state };
	};
	const peerInput = await workspace("plans/22-Peer");
	const peer = await start(peerInput.options);
	t.after(peer.close);
	const input = await workspace("plans/11-Active");
	const user = join(input.directory, "user-config/zd-forge");
	const selfUrl = `http://127.0.0.1:${input.options.env.ZD_AI_FORGE_PORT}/`;
	const registrations = [
		{ id: "self", name: "Active", url: selfUrl },
		{ id: "peer", name: "Peer B", url: `${peer.address}/` },
		{ id: "legacy", name: "Legacy", url: legacyUrl },
		{ id: "alias", name: "Legacy alias", url: legacyUrl },
	];
	await writeFixtureFile(join(user, "server-hub.yaml"), JSON.stringify({ servers: registrations }));
	const active = await start({ ...input.options, serverHub: true });
	t.after(active.close);
	await waitForHub(
		active.address,
		({ servers }) =>
			servers.length === registrations.length && servers.every((entry) => entry.availability.status === "reachable"),
		nativeFetch,
	);
	const summaries = async (query = "") => {
		outbound.length = 0;
		const response = await nativeFetch(`${active.address}/api/workspaces/summaries${query}`);
		assert.equal(response.status, 200);
		return (await response.json()) as WorkspaceSummaries;
	};
	const unconfigured = await summaries();
	assert.deepEqual(outbound, []);
	assert.equal(unconfigured.servers, null);
	assert.equal(unconfigured.current.outgoingCommits.max, 0);
	const selected = { status: "selected", issue: { id: "11", forgeDirectory: "plans/11-Active" }, stale: false };
	assert.deepEqual(unconfigured.current.currentIssue, selected);

	await writeFile(input.state, "{broken");
	await writeFixtureFile(join(user, "config.yaml"), `serverHubUrl: ${selfUrl}\n`);
	assert.equal((await reloadAt(active.address, nativeFetch)).concerns.currentIssue.status, "rejected");
	const learned = await waitForSelection(active.address, (snapshot) => snapshot.servers !== null, nativeFetch);
	assert.deepEqual(
		learned.servers?.map((entry) => entry.availability.status),
		Array(4).fill("reachable"),
	);
	const readSelected = async (query = "") => {
		const { current, servers } = await summaries(query);
		assert.deepEqual(
			outbound.sort(),
			[`${peer.address}/api/workspace/summary`, `${legacyUrl}api/workspace/summary`].sort(),
		);
		assert.deepEqual(current.currentIssue, { ...selected, stale: true });
		assert.ok(servers);
		assert.deepEqual(
			servers.map(({ id, name, url }) => ({ id, name, url })),
			registrations,
		);
		assert.deepEqual(servers[0], { ...registrations[0], status: "available", summary: current, error: null });
		const remote = servers[1];
		assert.ok(remote);
		assert.equal(remote.status, "available");
		assert.deepEqual(remote.summary.currentIssue, {
			status: "selected",
			issue: { id: "22", forgeDirectory: "plans/22-Peer" },
			stale: false,
		});
		for (const entry of servers.slice(2)) {
			assert.equal(entry.status, "unavailable");
			assert.equal(entry.summary, null);
			assert.ok(entry.error && entry.error.length <= 320);
			assert.doesNotMatch(entry.error, /private/);
		}
		return { current, peer: remote.summary };
	};
	const initial = await readSelected();
	assert.equal(initial.current.outgoingCommits.max, 0);
	assert.equal(initial.peer.outgoingCommits.max, 0);
	commit(input.root);
	commit(peerInput.root);
	const refreshed = await readSelected("?refresh=1");
	assert.equal(refreshed.current.outgoingCommits.max, 1);
	assert.deepEqual(refreshed.peer, initial.peer);
	assert.deepEqual(await readSelection(active.address, nativeFetch), learned);
});

test("selected hub applies independent accepted reloads, retains identical sources and clears on absence", {
	timeout: 10000,
}, async (t) => {
	const input = await fixture(t);
	const user = join(input.directory, "user-config/zd-forge");
	await writeFixtureFile(join(user, "config.yaml"), "serverHubUrl: null\n");
	t.mock.method(console, "error", () => {});
	const server = await start(input.options);
	t.after(server.close);
	const unavailable = await readSelection(server.address);
	assert.equal(unavailable.source.status, "configuration-unavailable");
	assert.equal(unavailable.stale, true);
	assert.equal(unavailable.servers, null);
	const targetInput = await fixture(t);
	const target = await start({ ...targetInput.options, serverHub: true });
	t.after(target.close);
	await writeFixtureFile(join(user, "config.yaml"), `serverHubUrl: ${target.address}/\n`);
	await writeFixtureFile(join(user, "server-hub.yaml"), "servers: null\n");
	assert.equal((await reloadAt(server.address)).ok, false);
	const learned = await waitForSelection(server.address, (value) => value.servers !== null);
	assert.deepEqual(learned.servers, []);
	assert.equal(learned.stale, false);
	assert.ok(learned.lastSuccessAt);
	await writeFixtureFile(join(user, "config.yaml"), "serverHubUrl: null\n");
	assert.equal((await reloadAt(server.address)).concerns.serverHubUrl.retainedPriorValue, true);
	assert.deepEqual(await readSelection(server.address), learned);
	await writeFixtureFile(join(user, "config.yaml"), `serverHubUrl: ${target.address}/\n`);
	await reloadAt(server.address);
	assert.deepEqual(await readSelection(server.address), learned);
	await writeFixtureFile(join(user, "config.yaml"), "{}\n");
	await reloadAt(server.address);
	assert.deepEqual(await readSelection(server.address), {
		source: { status: "unconfigured", url: null },
		servers: null,
		lastSuccessAt: null,
		error: null,
		stale: false,
	});
	assert.equal((await fetch(`${server.address}/api/changes`)).status, 200);
});

test("selected source switching drains active requests and shutdown prevents queued reload reactivation", {
	timeout: 10000,
}, async (t) => {
	const input = await fixture(t);
	const config = join(input.directory, "user-config/zd-forge/config.yaml");
	await writeFixtureFile(config, "serverHubUrl: http://controlled.invalid/\n");
	const nativeFetch = globalThis.fetch;
	let began!: () => void;
	const started = new Promise<void>((resolve) => {
		began = resolve;
	});
	let cancelled = 0;
	let calls = 0;
	t.mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		if (!String(url).startsWith("http://controlled.invalid/")) return nativeFetch(url, options);
		calls++;
		began();
		return new Promise<Response>((_resolve, reject) => {
			options?.signal?.addEventListener(
				"abort",
				() => {
					cancelled++;
					reject(new Error("private cancellation"));
				},
				{ once: true },
			);
		});
	});
	const server = await start(input.options);
	t.after(server.close);
	await started;
	await writeFixtureFile(config, "{}\n");
	await reloadAt(server.address);
	assert.equal(cancelled, 1);
	assert.equal((await readSelection(server.address)).source.status, "unconfigured");
	await writeFixtureFile(config, "serverHubUrl: http://controlled.invalid/\n");
	const reloading = reloadAt(server.address).catch(() => undefined);
	await server.close();
	await reloading;
	const closedCalls = calls;
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(calls, closedCalls);
	assert.equal(cancelled, calls);
});

async function writeObservationExtension(root: string) {
	await writeFixtureFile(
		join(root, "docs/forge/workspace/forge-extension/forge-extension.ts"),
		`export default { api: 1, async annotateNode({node, source}) {
			if (node.current?.kind !== 'file' || !node.path.endsWith('.md')) return;
			const observe = async side => ({
				size: await source.byteSize(node, side),
				text: await source.readText(node, side),
			});
			node.notice(JSON.stringify({
				synthetic: source.synthetic,
				currentBytes: await source.currentByteSize(node),
				base: await observe('base'),
				current: await observe('current'),
			}));
		} };`,
	);
}

function assertObservations(analysis: WorkspaceAnalysis, path: string, base: string | null, current: string) {
	const message = analysis.nodes[path]?.signals[0]?.message;
	assert.ok(message, path);
	const observed = (content: string) => {
		const bytes = Buffer.byteLength(content);
		return { size: { kind: "bytes", bytes }, text: { kind: "text", content, bytes } };
	};
	const unavailable = { kind: "unavailable", reason: "synthetic" };
	const synthetic = { size: unavailable, text: unavailable };
	assert.deepEqual(JSON.parse(message), {
		synthetic: base === null,
		currentBytes: Buffer.byteLength(current),
		base: base === null ? synthetic : observed(base),
		current: base === null ? synthetic : observed(current),
	});
}

test("exact ChunkPlan requests use synthetic content, isolate refused entries and preserve workspace and Git bytes", async (t) => {
	const input = await fixture(t);
	const planPath = "plans/04-example/ChunkPlan.md";
	const notes = "  - Literal 🛠️ notes with `code` and [link](untouched.md).\n";
	await writeFixtureFile(join(input.root, "update.md"), "baseline 😀\r\nlast");
	await writeFixtureFile(join(input.root, "delete.txt"), "removed\n");
	await writeFixtureFile(
		join(input.root, planPath),
		[
			"# Preview",
			"",
			"## Files",
			"",
			"- CREATE `create.md`",
			notes.trimEnd(),
			"- UPDATE `update.md`",
			notes.trimEnd(),
			"- DELETE `delete.txt`",
			"  - Delete existing text.",
			"- DELETE `missing.txt`",
			"  - Keep other entries reviewable.",
			"- UPDATE `/private/outside.md`",
			"  - Report this row without exposing a path.",
			"",
		].join("\n"),
	);
	await writeObservationExtension(input.root);
	execFileSync("git", ["-C", input.directory, "add", "."]);
	execFileSync("git", [
		"-C",
		input.directory,
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.com",
		"commit",
		"-qm",
		"baseline",
	]);

	const before = await fileSnapshot(input.directory);
	const server = await start(input.options);
	t.after(server.close);
	const selection = new URLSearchParams({ comparison: "chunk-plan", planPath });
	const response = await fetch(`${server.address}/api/changes/analysis?${selection}`);
	assert.equal(response.status, 200);
	const analysis = (await response.json()) as WorkspaceAnalysis;
	assert.deepEqual(analysis.comparison, { kind: "chunk-plan", planPath, synthetic: true });
	assert.equal(analysis.diagnostics?.length, 2);
	const [missing, unsafe] = analysis.diagnostics;
	assert.ok(missing && "path" in missing);
	assert.equal(missing.path, "missing.txt");
	assert.deepEqual(unsafe, {
		entry: 5,
		action: "UPDATE",
		code: "forbidden",
		message: "Destination is outside ordinary workspace paths",
	});
	assert.equal(analysis.nodes["missing.txt"], undefined);
	for (const [path, content] of [
		["create.md", notes],
		["update.md", `${notes}baseline 😀\r\nlast`],
	]) {
		assert.ok(path && content);
		assertObservations(analysis, path, null, content);
	}
	for (const path of ["create.md", "update.md", "delete.txt", "missing.txt"]) {
		const query = new URLSearchParams(selection);
		query.set("path", path);
		const patch = await fetch(`${server.address}/api/changes/file?${query}`);
		assert.equal(patch.status, 200);
		const result = (await patch.json()) as import("../../components/api-contract/index.ts").WorkspaceFileDiff;
		assert.deepEqual("baseline" in result && result.baseline, { kind: "synthetic", planPath });
		if (path === "missing.txt") {
			assert.equal(result.kind, "unavailable");
			assert.equal("statistics" in result, false);
		} else {
			assert.ok("patch" in result);
			assert.equal(result.kind, "text");
		}
	}
	const other = new URLSearchParams({ comparison: "chunk-plan", planPath: "plans/absent/ChunkPlan.md" });
	assert.equal((await fetch(`${server.address}/api/changes/analysis?${other}`)).status, 500);
	assert.equal((await fetch(`${server.address}/api/changes/analysis?comparison=gitlab-mr`)).status, 400);
	const disabled = await fetch(`${server.address}/api/changes/analysis?comparison=gitlab-mr&repo=.&mr=42`);
	assert.equal(disabled.status, 503);
	assert.equal(((await disabled.json()) as { error: { code: string } }).error.code, "comparison_unavailable");
	await server.close();
	assert.deepEqual(await fileSnapshot(input.directory), before);
});

test("local commit review works without GitLab and keeps file reads pinned through ref moves", async (t) => {
	const input = await fixture(t);
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-C", input.directory, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args],
			{
				encoding: "utf8",
			},
		).trim();
	const path = join(input.root, "readme.md");
	await writeObservationExtension(input.root);
	await writeFixtureFile(path, "base\n");
	git("add", "workspace");
	git("commit", "-qm", "base");
	const base = git("rev-parse", "HEAD");
	const firstText = "first 😀\n";
	await writeFile(path, firstText);
	git("commit", "-qam", "first");
	const firstHead = git("rev-parse", "HEAD");
	git("branch", "review", firstHead);
	await writeFile(path, "new head\n");
	git("commit", "-qam", "second");
	const secondHead = git("rev-parse", "HEAD");
	const dirty = "dirty checkout different from both pins\n";
	await writeFile(path, dirty);

	const server = await start(input.options);
	t.after(server.close);
	const selection = new URLSearchParams({ comparison: "git-commits", repo: ".", mode: "single", commit: "review" });
	const analysisUrl = `${server.address}/api/changes/analysis`;
	const fileUrl = `${server.address}/api/changes/file?${selection}&path=readme.md`;
	const analyze = async () => {
		const response = await fetch(`${analysisUrl}?${selection}`);
		assert.equal(response.status, 200);
		return (await response.json()) as WorkspaceAnalysis;
	};
	const file = async (context: 3 | "all") => {
		const response = await fetch(`${fileUrl}&context=${context}`);
		assert.equal(response.status, 200);
		const result = (await response.json()) as WorkspaceFileDiff;
		assert.equal(result.kind, "text");
		return result;
	};
	const firstPin = { kind: "git-commits", repository: ".", base, head: firstHead };
	const first = await analyze();
	assert.deepEqual(first.comparison, firstPin);
	assertObservations(first, "readme.md", "base\n", firstText);
	const working = await fetch(analysisUrl);
	assert.equal(working.status, 200);
	assertObservations((await working.json()) as WorkspaceAnalysis, "readme.md", "new head\n", dirty);
	const short = await file(3);
	assert.deepEqual(short.comparison, firstPin);
	assert.match(short.patch, /\+first 😀/);
	git("branch", "-f", "review", secondHead);
	const before = await fileSnapshot(input.directory);
	assert.deepEqual((await file("all")).comparison, firstPin);

	const missing = new URLSearchParams(selection);
	missing.set("commit", "missing-local-ref");
	const missingResponse = await fetch(`${analysisUrl}?${missing}`);
	assert.equal(missingResponse.status, 503);
	const unavailable = { error: { code: "comparison_unavailable", message: "The selected comparison is unavailable" } };
	assert.deepEqual(await missingResponse.json(), unavailable);
	missing.set("commit", "review");
	missing.set("repo", "undeclared");
	assert.equal((await fetch(`${analysisUrl}?${missing}`)).status, 503);
	const secondPin = { ...firstPin, base: firstHead, head: secondHead };
	assert.deepEqual((await analyze()).comparison, secondPin);
	const current = await file("all");
	assert.deepEqual(current.comparison, secondPin);
	assert.match(current.patch, /\+new head/);
	assert.deepEqual(await fileSnapshot(input.directory), before);

	execFileSync("git", ["init", "-q", input.root]);
	const invalidated = await fetch(fileUrl);
	assert.equal(invalidated.status, 503);
	assert.deepEqual(await invalidated.json(), unavailable);
	const invalidRefresh = await fetch(`${analysisUrl}?${selection}`);
	assert.equal(invalidRefresh.status, 503);
	assert.deepEqual(await invalidRefresh.json(), unavailable);
});

async function fileSnapshot(directory: string) {
	const files: Record<string, string> = {};
	async function visit(directory: string, prefix = "") {
		for (const entry of await readdir(directory, { withFileTypes: true })) {
			const path = `${prefix}${entry.name}`;
			if (entry.isDirectory()) await visit(join(directory, entry.name), `${path}/`);
			else if (entry.isFile()) files[path] = (await readFile(join(directory, entry.name))).toString("base64");
		}
	}
	await visit(directory);
	return files;
}

test("assembled GitLab MR analysis and files share one private fetch and observe pinned bytes", async (t) => {
	const input = await fixture(t);
	const resources = await mkdtemp(join(tmpdir(), "forge-startup-mr-"));
	t.after(() => rm(resources, { recursive: true, force: true }));
	const remote = join(resources, "remote");
	const scratch = join(resources, "scratch");
	const bin = join(resources, "bin");
	const log = join(resources, "fetch.log");
	const origin = "https://gitlab.example.test";
	const project = "namespace/nested/project";
	const remoteUrl = `${origin}/${project}.git`;
	const token = "test-metadata-token";
	const otherPath = "a:two\\part.txt";
	await Promise.all([scratch, bin].map((path) => mkdir(path)));
	await writeFile(join(input.root, "one.md"), "base\n");
	await writeFile(join(input.root, otherPath), "base\n");
	await writeObservationExtension(input.root);
	const planPath = "plans/01-Issue/01-Plan/ChunkPlan.md";
	await writeFixtureFile(join(input.root, planPath), "# Plan\n\n## Files\n\n- CREATE `new.txt`\n  - New content\n");
	const git = (directory: string, ...args: string[]) =>
		execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const commit = (directory: string) => {
		git(directory, "add", ".");
		git(directory, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "snapshot");
		return git(directory, "rev-parse", "HEAD");
	};
	const base = commit(input.directory);
	git(resources, "clone", "--no-local", input.directory, remote);
	// The saved diff includes this addition, but the merge would not introduce it.
	await writeFile(join(remote, "workspace/already-on-target.md"), "shared\n");
	const target = commit(remote);
	git(remote, "update-ref", "refs/heads/release", target);
	const historical = "the pinned historical change 🧪\n";
	await writeFile(join(remote, "workspace/one.md"), historical);
	await writeFile(join(remote, "workspace", otherPath), "new second file\n");
	const source = commit(remote);
	git(remote, "checkout", "-q", "--detach", target);
	git(
		remote,
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.test",
		"merge",
		"--no-ff",
		"-qm",
		"preview",
		source,
	);
	const head = git(remote, "rev-parse", "HEAD");
	git(remote, "update-ref", "refs/merge-requests/42/merge", head);
	git(input.directory, "remote", "add", "origin", remoteUrl);
	await writeFile(join(input.root, "one.md"), "local\n");
	assert.throws(() => git(input.directory, "cat-file", "-e", head));
	const before = await fileSnapshot(input.directory);

	const nativeGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const globalConfig = join(resources, "gitconfig");
	await writeFile(globalConfig, "");
	await writeFile(
		join(bin, "git"),
		`#!${process.execPath}
const { spawnSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (process.env.GITLAB_TOKEN) process.exit(2);
if (args.includes("fetch")) {
  if (!args.includes(${JSON.stringify(remoteUrl)})) process.exit(2);
  appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n");
  args.splice(args.indexOf("fetch"), 0, "-c", "protocol.file.allow=always");
  args[args.indexOf(${JSON.stringify(remoteUrl)})] = ${JSON.stringify(remote)};
}
const result = spawnSync(${JSON.stringify(nativeGit)}, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`,
		{ mode: 0o700 },
	);
	const nativeMkdtemp = fs.mkdtemp;
	t.mock.method(fs, "mkdtemp", (prefix: string) =>
		nativeMkdtemp(prefix === join(tmpdir(), "forge-revisions-") ? join(scratch, "forge-revisions-") : prefix),
	);
	syncBuiltinESMExports();
	t.after(() => {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	const nativeFetch = globalThis.fetch;
	const metadata = t.mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		if (!String(url).startsWith(origin)) return nativeFetch(url, options);
		assert.equal(new Headers(options?.headers).get("PRIVATE-TOKEN"), token);
		const api = `${origin}/api/v4/projects/${encodeURIComponent(project)}`;
		switch (String(url)) {
			case `${api}/merge_requests/42/versions?per_page=1`:
				return Promise.resolve(Response.json([{ id: 76, base_commit_sha: base, head_commit_sha: source }]));
			case `${api}/merge_requests/42`:
				return Promise.resolve(Response.json({ state: "opened", sha: source, target_branch: "release" }));
			case `${api}/repository/commits/refs%2Fheads%2Frelease?stats=false`:
				return Promise.resolve(Response.json({ id: target }));
			case `${api}/repository/commits/refs%2Fmerge-requests%2F42%2Fmerge?stats=false`:
				return Promise.resolve(Response.json({ id: head, parent_ids: [target, source] }));
			default:
				assert.fail(`Unexpected metadata URL: ${url}`);
		}
	});
	const server = await start({
		...input.options,
		env: {
			...input.options.env,
			ZD_AI_FORGE_GITLAB_ORIGIN: origin,
			GITLAB_TOKEN: token,
			GIT_CONFIG_GLOBAL: globalConfig,
			GIT_CONFIG_NOSYSTEM: "1",
			PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
		},
	});
	t.after(server.close);
	const selection = { kind: "gitlab-mr", repository: ".", iid: 42 };
	const expected = { ...selection, versionId: 76, base: target, head, mergeResult: true };
	const link = new URLSearchParams({ url: `${origin}/${project}/-/merge_requests/42` });
	const resolved = await nativeFetch(`${server.address}/api/changes/gitlab-mr/resolve?${link}`);
	assert.equal(resolved.status, 200);
	assert.deepEqual(await resolved.json(), selection);
	assert.equal(metadata.mock.callCount(), 0);
	assert.deepEqual(await readdir(scratch), []);
	const query = new URLSearchParams({ comparison: "gitlab-mr", repo: ".", mr: "42" });
	const analysis = await nativeFetch(`${server.address}/api/changes/analysis?${query}`);
	assert.equal(analysis.status, 200);
	const body = (await analysis.json()) as WorkspaceAnalysis;
	assert.deepEqual(body.comparison, expected);
	assert.equal(body.nodes["already-on-target.md"], undefined);
	assertObservations(body, "one.md", "base\n", historical);
	assert.equal(body.nodes[otherPath]?.path, otherPath);
	const stores = await readdir(scratch);
	assert.equal(stores.length, 1);
	for (const [path, content] of [
		["one.md", historical.trimEnd()],
		[otherPath, "new second file"],
	] as const) {
		const fileQuery = new URLSearchParams(query);
		fileQuery.set("path", path);
		const response = await nativeFetch(`${server.address}/api/changes/file?${fileQuery}`);
		assert.equal(response.status, 200);
		const patch = (await response.json()) as import("../../components/api-contract/index.ts").WorkspaceFileDiff;
		assert.deepEqual(patch.comparison, expected);
		assert.equal(patch.kind, "text");
		assert.ok(patch.patch.includes(`+${content}`));
		assert.deepEqual(await readdir(scratch), stores);
	}
	assert.equal(metadata.mock.callCount(), 4);
	const refresh = await nativeFetch(`${server.address}/api/changes/analysis?${query}`);
	assert.equal(refresh.status, 200);
	assert.deepEqual(((await refresh.json()) as WorkspaceAnalysis).comparison, expected);
	assert.deepEqual(await readdir(scratch), stores);
	assert.equal((await readFile(log, "utf8")).trim(), join(scratch, stores[0] ?? ""));
	assert.equal(metadata.mock.callCount(), 8);

	assert.equal((await nativeFetch(`${server.address}/api/changes`)).status, 200);
	const preview = new URLSearchParams({ comparison: "chunk-plan", planPath });
	assert.equal((await nativeFetch(`${server.address}/api/changes/analysis?${preview}`)).status, 200);
	await server.close();
	assert.deepEqual(await readdir(scratch), []);
	assert.throws(() => git(input.directory, "cat-file", "-e", head));
	assert.deepEqual(await fileSnapshot(input.directory), before);
});

function submitReview(address: string, repository = ".", action = "draft") {
	return fetch(`${address}/api/changes/gitlab-mr/review`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ repository, iid: 15, versionId: 7, action, comments: [] }),
	});
}

test("GitLab reviews use the bound project and token and drain on shutdown", { timeout: 10000 }, async (t) => {
	const { directory, options } = await fixture(t);
	const origin = "https://gitlab.example.test";
	const token = "fixture-token";
	execFileSync("git", ["remote", "add", "origin", `${origin}/team/project.git`], { cwd: directory });
	const nativeFetch = globalThis.fetch;
	const calls: string[] = [];
	const held = Promise.withResolvers<AbortSignal>();
	const release = Promise.withResolvers<void>();
	let block = false;
	t.mock.method(globalThis, "fetch", async (url: string | URL | Request, options?: RequestInit) => {
		const request = new Request(url, options);
		if (new URL(request.url).hostname === "127.0.0.1") return nativeFetch(request);
		calls.push(request.method);
		assert.equal(request.url, `${origin}/api/v4/projects/team%2Fproject/merge_requests/15`);
		assert.equal(request.headers.get("PRIVATE-TOKEN"), token);
		if (block) {
			held.resolve(request.signal);
			await release.promise;
			request.signal.throwIfAborted();
		}
		const mr = { state: "opened", draft: false, title: "Feature", sha: "a".repeat(40) };
		if (request.method === "GET") return Response.json(mr);
		assert.equal(request.method, "PUT");
		assert.deepEqual(await request.json(), { title: "Draft: Feature" });
		return Response.json({ ...mr, draft: true, title: "Draft: Feature" });
	});
	const server = await start({
		...options,
		env: { ...options.env, ZD_AI_FORGE_GITLAB_ORIGIN: origin, GITLAB_TOKEN: token },
	});
	t.after(server.close);
	const unavailable = await submitReview(server.address, "missing");
	assert.equal(unavailable.status, 200);
	assert.partialDeepStrictEqual(await unavailable.json(), { status: "rejected", reason: "repository_unavailable" });
	assert.deepEqual(calls, []);
	const submitted = await submitReview(server.address);
	assert.equal(submitted.status, 200);
	assert.deepEqual(await submitted.json(), {
		status: "submitted",
		publishedInlineCount: 0,
		fallbackCount: 0,
		actionStatus: "applied",
	});
	assert.deepEqual(calls, ["GET", "PUT"]);

	block = true;
	const pending = submitReview(server.address).catch(() => undefined);
	const signal = await held.promise;
	let closed = false;
	const closing = server.close().then(() => {
		closed = true;
	});
	try {
		assert.equal(signal.aborted, true);
		// Even after the listener drops the client, shutdown must wait for GitLab I/O to settle.
		await pending;
		await delay(0);
		assert.equal(closed, false);
	} finally {
		release.resolve();
		await closing;
	}
});

test("GitLab commit link resolution works with origin only and opens local commit comparisons", async (t) => {
	const input = await fixture(t);
	const origin = "https://gitlab.example.test";
	const project = "team/nested/extensions";
	execFileSync("git", ["remote", "add", "origin", `git@gitlab.example.test:${project}.git`], { cwd: input.directory });
	await writeFixtureFile(join(input.root, "notes.md"), "first\n");
	execFileSync("git", ["add", "workspace/notes.md"], { cwd: input.directory });
	execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "init"], {
		cwd: input.directory,
	});
	await writeFixtureFile(join(input.root, "notes.md"), "first\nsecond\n");
	execFileSync("git", ["add", "workspace/notes.md"], { cwd: input.directory });
	execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "second"], {
		cwd: input.directory,
	});
	const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: input.directory, encoding: "utf8" }).trim();
	const server = await start({
		...input.options,
		env: { ...input.options.env, ZD_AI_FORGE_GITLAB_ORIGIN: origin },
	});
	t.after(server.close);

	const commitLink = new URLSearchParams({ url: `${origin}/${project}/-/commit/${head}?merge_request_iid=15#diff-1` });
	const resolved = await fetch(`${server.address}/api/changes/git-commits/resolve?${commitLink}`);
	assert.equal(resolved.status, 200);
	assert.equal(resolved.headers.get("cache-control"), "no-store");
	assert.deepEqual(await resolved.json(), { kind: "git-commits", repository: ".", mode: "single", commit: head });

	// Without GITLAB_TOKEN, MR link resolution stays disabled while commit links work locally.
	const mrLink = new URLSearchParams({ url: `${origin}/${project}/-/merge_requests/15` });
	const mrDisabled = await fetch(`${server.address}/api/changes/gitlab-mr/resolve?${mrLink}`);
	assert.equal(mrDisabled.status, 503);
	assert.equal((await submitReview(server.address, ".", "comment")).status, 400);
	const review = await submitReview(server.address);
	assert.equal(review.status, 200);
	assert.partialDeepStrictEqual(await review.json(), { status: "rejected", reason: "not_configured" });

	const query = new URLSearchParams({ comparison: "git-commits", repo: ".", mode: "single", commit: head });
	const analysis = await fetch(`${server.address}/api/changes/analysis?${query}`);
	assert.equal(analysis.status, 200);
	const body = (await analysis.json()) as WorkspaceAnalysis;
	assert.equal(body.comparison?.kind, "git-commits");
	assert.equal(body.comparison?.head, head);
	assert.equal(body.nodes["notes.md"]?.kind, "modified");
});
