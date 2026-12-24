import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTreeAnalyzer } from "../../components/tree-analysis/index.ts";
import { createWorkspaceTree } from "../../components/workspace-tree/index.ts";
import { createHttpApp } from "../http.ts";

test("HTTP page and API operations have consistent routing failures", async (t) => {
	const uiDirectory = await mkdtemp(join(tmpdir(), "forge-http-assets-"));
	t.after(() => rm(uiDirectory, { recursive: true, force: true }));
	await mkdir(join(uiDirectory, "assets"));
	await writeFile(
		join(uiDirectory, "index.html"),
		'<div id="root"></div><script type="module" src="/assets/index-abcd.js"></script>',
	);
	await writeFile(join(uiDirectory, "assets/index-abcd.js"), "export {};\n");
	const prototypeDirectory = join(uiDirectory, "prototype");
	await mkdir(prototypeDirectory);
	await writeFile(join(prototypeDirectory, "index.html"), "prototype fixture");
	let collections = 0;
	const mrLink = "https://gitlab.example/group/project/-/merge_requests/42";
	const mrResolve = `/api/changes/gitlab-mr/resolve?${new URLSearchParams({ url: mrLink })}`;
	const commitLink = "https://gitlab.example/group/project/-/commit/0123456789abcdef0123456789abcdef01234567";
	const commitResolve = `/api/changes/git-commits/resolve?${new URLSearchParams({ url: commitLink })}`;
	let resolutions = 0;
	let commitResolutions = 0;
	const app = createHttpApp({
		prototypeDirectory,
		readOutgoingCommits: async () => ({ observedAt: new Date(0).toISOString(), max: 0, repositories: [] }),
		listChunkPlans: async () => ({ status: "none", issue: null, stale: false, entries: [], defaultPlanPath: null }),
		catalogRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		readIssueDocuments: async () => ({ status: "none", issue: null, stale: false, documents: null }),
		issueDocumentRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		listIssueChoices: async () => ({ status: "unavailable", plansDirectory: null, entries: [] }),
		selectCurrentIssue: async () => {
			throw new Error("Unexpected current issue write");
		},
		inspectCurrentIssue: () => ({ status: "none", issue: null, stale: false }),
		inspectSelectedHub: () => ({
			source: { status: "unconfigured", url: null },
			servers: null,
			lastSuccessAt: null,
			error: null,
			stale: false,
		}),
		reloadConfiguration: async () => {
			throw new Error("Unexpected configuration reload");
		},
		guidance: { workspace: [], codebases: {} },
		uiDirectory,
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		root: "/selected",
		name: "Selected",
		repositories: [],
		port: 43210,
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async () => ({
			materialize: async () => {
				collections++;
				return {
					tree: createWorkspaceTree({ root: "/selected", repositories: [], codebases: [] }),
					currentByteSize: async () => 0,
				};
			},
			fileDiff: async () => ({ kind: "not_changed" }),
			fileContent: async () => ({ kind: "not_changed" }),
		}),
		resolveGitLabMr: async (url) => {
			resolutions++;
			assert.equal(url, mrLink);
			return { kind: "gitlab-mr", repository: ".", iid: 42 };
		},
		resolveGitCommit: async (url) => {
			commitResolutions++;
			assert.equal(url, commitLink);
			return {
				kind: "git-commits",
				repository: ".",
				mode: "single",
				commit: "0123456789abcdef0123456789abcdef01234567",
			};
		},
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
	});
	const headers = { host: "127.0.0.1:43210" };
	for (const method of ["GET", "HEAD"]) {
		for (const path of ["/api/issues/current/chunk-plans", "/api/issues/current/documents", "/api/workspace/summary"]) {
			const response = await app.request(path, { method, headers });
			assert.equal(response.status, 200);
			assert.equal(response.headers.get("cache-control"), "no-store");
		}
		assert.equal((await app.request("/api/issues/current", { method, headers })).status, 200);
		assert.equal((await app.request("/api/issues/choices", { method, headers })).status, 200);
	}
	const selection = await app.request("/api/server-hub/selection", { headers });
	assert.equal(selection.status, 200);
	assert.deepEqual(await selection.json(), {
		source: { status: "unconfigured", url: null },
		servers: null,
		lastSuccessAt: null,
		error: null,
		stale: false,
	});
	const selectionHead = await app.request("/api/server-hub/selection", { method: "HEAD", headers });
	assert.equal(selectionHead.status, 200);
	assert.equal(await selectionHead.text(), "");
	const response = await app.request("/api/workspace", { headers });
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { workspace: { root: "/selected", name: "Selected" }, repositories: [] });
	assert.equal(response.headers.get("access-control-allow-origin"), null);
	for (const path of [
		"/workspace",
		"/changes",
		"/api/unknown",
		"/api/workspace/summary/extra",
		"/api/current-issue",
		"/api/current-issue/chunk-plans",
		"/api/issues/42",
		"/api/issues/42/chunk-plans",
		"/api/current-issue/documents",
		"/api/issues/42/documents",
		"/api/issues/current/documents/IssueSpec.md",
		"/api/server-hub/servers",
		"/assets/missing.js",
		"/assets/%2fsecret.js",
	]) {
		for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
			const missing = await app.request(path, { method, headers });
			assert.equal(missing.status, 404);
			if (method === "HEAD") assert.equal(await missing.text(), "");
			else assert.deepEqual(await missing.json(), { error: { code: "not_found", message: "Not found" } });
		}
	}
	for (const path of [
		"/",
		"/assets/index-abcd.js",
		"/prototype/",
		"/prototype/index.html",
		"/api/workspace",
		"/api/workspace/summary",
		"/api/changes",
		"/api/issues/current/chunk-plans",
		"/api/issues/current/documents",
		"/api/issues/choices",
		"/api/changes/analysis",
		"/api/changes/file",
		"/api/changes/gitlab-mr/resolve",
		"/api/changes/git-commits/resolve",
		"/api/server-hub/selection",
	]) {
		for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
			const unsupported = await app.request(path, { method, headers });
			assert.equal(unsupported.status, 405);
			assert.equal(unsupported.headers.get("allow"), "GET, HEAD");
			assert.deepEqual(await unsupported.json(), {
				error: { code: "method_not_allowed", message: "Method not allowed" },
			});
			assert.equal(unsupported.headers.get("access-control-allow-origin"), null);
		}
	}
	for (const badHeaders of [{ host: "foreign:43210" }, { ...headers, origin: "http://foreign:43210" }]) {
		for (const path of [mrResolve, commitResolve]) {
			const rejected = await app.request(path, { headers: badHeaders });
			assert.equal(rejected.status, 403);
			assert.deepEqual(await rejected.json(), { error: { code: "forbidden", message: "Request forbidden" } });
		}
	}
	assert.equal(resolutions, 0);
	assert.equal(commitResolutions, 0);
	const mrSelection = await app.request(mrResolve, { headers });
	assert.equal(mrSelection.status, 200);
	assert.deepEqual(await mrSelection.json(), { kind: "gitlab-mr", repository: ".", iid: 42 });
	const mrHead = await app.request(mrResolve, { method: "HEAD", headers });
	assert.equal(mrHead.status, 200);
	assert.equal(await mrHead.text(), "");
	assert.equal(resolutions, 2);
	const commitSelection = await app.request(commitResolve, { headers });
	assert.equal(commitSelection.status, 200);
	assert.deepEqual(await commitSelection.json(), {
		kind: "git-commits",
		repository: ".",
		mode: "single",
		commit: "0123456789abcdef0123456789abcdef01234567",
	});
	const commitHead = await app.request(commitResolve, { method: "HEAD", headers });
	assert.equal(commitHead.status, 200);
	assert.equal(await commitHead.text(), "");
	assert.equal(commitResolutions, 2);
	const foreignWrite = await app.request("/api/issues/current", {
		method: "PUT",
		headers: { ...headers, origin: "http://foreign:43210", "content-type": "application/json" },
		body: JSON.stringify({ forgeDirectory: "plans/Dev/42-Issue" }),
	});
	assert.equal(foreignWrite.status, 403);
	assert.deepEqual(await foreignWrite.json(), { error: { code: "forbidden", message: "Request forbidden" } });
	const prototype = await app.request("/prototype/", { headers });
	assert.equal(prototype.status, 200);
	assert.equal(await prototype.text(), "prototype fixture");
	await writeFile(join(prototypeDirectory, "index.html"), "edited prototype");
	assert.equal(await (await app.request("/prototype/", { headers })).text(), "edited prototype");
	const page = await app.request("/", { headers });
	assert.equal(page.status, 200);
	assert.match(await page.text(), /<div id="root"><\/div><script type="module"/);
	const pageHead = await app.request("/", { method: "HEAD", headers });
	assert.equal(pageHead.status, 200);
	assert.equal(await pageHead.text(), "");
	assert.equal(collections, 0);
	const changes = await app.request("/api/changes", { headers });
	assert.equal(changes.status, 200);
	assert.deepEqual(await changes.json(), { codebases: {}, changes: [] });
	assert.equal(collections, 1);
	const head = await app.request("/api/workspace", { method: "HEAD", headers });
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");
	const changesHead = await app.request("/api/changes", { method: "HEAD", headers });
	assert.equal(changesHead.status, 200);
	assert.equal(await changesHead.text(), "");
	assert.equal(collections, 2);
});

test("access rejection precedes all paths and unexpected failures reveal no diagnostics", async (t) => {
	const uiDirectory = await mkdtemp(join(tmpdir(), "forge-http-assets-"));
	t.after(() => rm(uiDirectory, { recursive: true, force: true }));
	await mkdir(join(uiDirectory, "assets"));
	await writeFile(
		join(uiDirectory, "index.html"),
		'<div id="root"></div><script type="module" src="/assets/index-abcd.js"></script>',
	);
	await writeFile(join(uiDirectory, "assets/index-abcd.js"), "export {};\n");
	let collections = 0;
	const reported: Error[] = [];
	let reloads = 0;
	let inspections = 0;
	let selectedInspections = 0;
	let outgoingReads = 0;
	const app = createHttpApp({
		readOutgoingCommits: async () => {
			outgoingReads++;
			return { observedAt: new Date(0).toISOString(), max: 0, repositories: [] };
		},
		listChunkPlans: async () => ({ status: "none", issue: null, stale: false, entries: [], defaultPlanPath: null }),
		catalogRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		readIssueDocuments: async () => ({ status: "none", issue: null, stale: false, documents: null }),
		issueDocumentRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		listIssueChoices: async () => ({ status: "unavailable", plansDirectory: null, entries: [] }),
		selectCurrentIssue: async () => {
			throw new Error("Unexpected current issue write");
		},
		inspectCurrentIssue: () => {
			throw new Error("secret issue failure");
		},
		inspectSelectedHub: () => {
			selectedInspections++;
			return {
				source: { status: "unconfigured", url: null },
				servers: null,
				lastSuccessAt: null,
				error: null,
				stale: false,
			};
		},
		serverHub: {
			inspectServerHub: () => {
				inspections++;
				return { servers: [] };
			},
		},
		reloadConfiguration: async () => {
			reloads++;
			throw new Error("secret configuration failure");
		},
		guidance: { workspace: [], codebases: {} },
		uiDirectory,
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		root: "/selected",
		name: "Selected",
		repositories: [],
		port: 43210,
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async () => ({
			materialize: async () => {
				collections++;
				throw new Error("secret subprocess and environment values");
			},
			fileDiff: async () => ({ kind: "not_changed" }),
			fileContent: async () => ({ kind: "not_changed" }),
		}),
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		reportError: (error) => reported.push(error),
	});
	let reached = false;
	app.get("/explode", () => {
		reached = true;
		throw new Error("secret subprocess and environment values");
	});
	for (const path of [
		"/",
		"/assets/index-abcd.js",
		"/assets/missing.js",
		"/prototype",
		"/prototype/",
		"/prototype/app.js",
		"/prototype/missing.js",
		"/explode",
		"/api/workspace",
		"/api/workspace/summary",
		"/api/workspace/summary/extra",
		"/api/changes",
		"/api/issues/current/chunk-plans",
		"/api/issues/current/documents",
		"/api/changes/analysis",
		"/api/changes/file",
		"/api/changes/file/content",
		"/api/unknown",
		"/api/server-hub/servers",
		"/api/server-hub/selection",
		"/api/configuration/reload",
		"/api/issues/current",
	]) {
		for (const headers of [
			{},
			{ host: "foreign:43210" },
			{ host: "127.0.0.1:43210", origin: "http://foreign:43210" },
			{ host: "127.0.0.1:43210", origin: "null" },
		]) {
			for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) {
				const denied = await app.request(path, {
					method,
					headers: { ...headers, "content-type": "application/json" },
					...(method === "POST" ? { body: "{}" } : {}),
				});
				assert.equal(denied.status, 403);
				assert.equal(denied.headers.get("access-control-allow-origin"), null);
				if (method !== "HEAD") {
					assert.deepEqual(await denied.json(), { error: { code: "forbidden", message: "Request forbidden" } });
				}
			}
		}
	}
	assert.equal(inspections, 0);
	assert.equal(selectedInspections, 0);
	assert.equal(outgoingReads, 0);
	const hubHeaders = { host: "127.0.0.1:43210" };
	const selected = await app.request("/api/server-hub/selection", { headers: hubHeaders });
	assert.equal(selected.status, 200);
	assert.deepEqual(await selected.json(), {
		source: { status: "unconfigured", url: null },
		servers: null,
		lastSuccessAt: null,
		error: null,
		stale: false,
	});
	const selectedHead = await app.request("/api/server-hub/selection", { method: "HEAD", headers: hubHeaders });
	assert.equal(selectedHead.status, 200);
	assert.equal(await selectedHead.text(), "");
	assert.equal(selectedInspections, 2);
	const hub = await app.request("/api/server-hub/servers", { headers: hubHeaders });
	assert.equal(hub.status, 200);
	assert.deepEqual(await hub.json(), { servers: [] });
	const hubHead = await app.request("/api/server-hub/servers", { method: "HEAD", headers: hubHeaders });
	assert.equal(hubHead.status, 200);
	assert.equal(await hubHead.text(), "");
	const hubOptions = await app.request("/api/server-hub/servers", { method: "OPTIONS", headers: hubHeaders });
	assert.equal(hubOptions.status, 405);
	assert.equal(hubOptions.headers.get("allow"), "GET, HEAD");
	for (const response of [hub, hubHead, hubOptions]) {
		assert.equal(response.headers.get("access-control-allow-origin"), null);
	}
	assert.equal(inspections, 2);
	assert.equal(reported.length, 0);
	assert.equal(reloads, 0);
	assert.equal(reached, false);
	assert.equal(collections, 0);
	for (const path of ["/explode", "/api/changes", "/api/issues/current"]) {
		const failed = await app.request(path, { headers: { host: "127.0.0.1:43210" } });
		assert.equal(failed.status, 500);
		assert.deepEqual(await failed.json(), { error: { code: "internal_error", message: "Internal server error" } });
	}
	assert.equal(collections, 1);
	const reloadFailure = await app.request("/api/configuration/reload", {
		method: "POST",
		headers: { host: "127.0.0.1:43210", "content-type": "application/json" },
		body: "{}",
	});
	assert.equal(reloadFailure.status, 500);
	assert.deepEqual(await reloadFailure.json(), { error: { code: "internal_error", message: "Internal server error" } });
	assert.equal(reloads, 1);
	assert.deepEqual(
		reported.map((error) => error.message),
		[
			"secret subprocess and environment values",
			"secret subprocess and environment values",
			"secret issue failure",
			"secret configuration failure",
		],
	);
});

test("catalog request admission owns cancellation and drains held filesystem work on shutdown", async (t) => {
	const { createChunkPlanRoutes } = await import("../../components/http-api/index.ts");
	const { createRequestRuns } = await import("../request-runs.ts");
	const { Hono } = await import("hono");
	const started = Promise.withResolvers<void>();
	const aborted = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	t.after(() => released.resolve());
	const requests = createRequestRuns({ operation: "ChunkPlan catalog" });
	t.after(requests.close);
	const app = new Hono();
	app.onError((_error, context) => context.json({ error: "sanitized" }, 500));
	app.route(
		"/api",
		createChunkPlanRoutes({
			inspectCurrentIssue: () => ({ status: "none", issue: null, stale: false }),
			catalogRequests: requests,
			listChunkPlans: async (signal) => {
				signal.addEventListener("abort", () => aborted.resolve(), { once: true });
				started.resolve();
				await released.promise;
				signal.throwIfAborted();
				return { status: "none", issue: null, stale: false, entries: [], defaultPlanPath: null };
			},
		}),
	);
	const pending = app.request("/api/issues/current/chunk-plans");
	await started.promise;
	let closed = false;
	const closing = requests.close().then(() => {
		closed = true;
	});
	await aborted.promise;
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(closed, false);
	released.resolve();
	assert.equal((await pending).status, 500);
	await closing;
	assert.equal(closed, true);
	assert.equal((await app.request("/api/issues/current/chunk-plans")).status, 500);
});
