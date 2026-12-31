import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { text } from "node:stream/consumers";
import { type TestContext, test } from "node:test";
import {
	GitLabOriginError,
	gitLabProjectApiUrl,
	gitLabRequest,
	parseGitLabOrigin,
	parseLatestSavedVersion,
} from "../index.ts";

const token = "fixture-private-token";

async function mockServer(t: TestContext, handler: RequestListener) {
	const server = createServer(handler);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.closeAllConnections();
		return server[Symbol.asyncDispose]();
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	return {
		url: `http://127.0.0.1:${address.port}/notes`,
		method: "GET" as const,
		token,
		signal: t.signal,
		maxBytes: 64,
	};
}

test("requires a canonical HTTPS origin and encodes the whole project as one segment", () => {
	const origin = "https://gitlab.example.test:8443";
	for (const value of [origin, `${origin}/`]) {
		assert.equal(gitLabProjectApiUrl(parseGitLabOrigin(value), "a/b/c"), `${origin}/api/v4/projects/a%2Fb%2Fc`);
	}
	for (const value of [
		"invalid",
		"http://gitlab.example.test",
		`https://${token}@example.test`,
		`${origin}/a`,
		`${origin}?`,
		`${origin}#`,
		`${origin}/../`,
		`${origin}\n`,
	]) {
		assert.throws(
			() => parseGitLabOrigin(value),
			(error) => error instanceof GitLabOriginError && !String(error).includes(token),
		);
	}
});

test("parses only the first saved version and treats null start as missing", () => {
	const base = "a".repeat(40);
	const head = "b".repeat(40);
	const version = { id: 8, base_commit_sha: base, head_commit_sha: head, start_commit_sha: null };
	assert.deepEqual(parseLatestSavedVersion([version]), { id: 8, base, head });
	assert.deepEqual(parseLatestSavedVersion([{ ...version, start_commit_sha: base }]), {
		id: 8,
		base,
		head,
		start: base,
	});
	for (const invalid of [
		{ id: Number.MAX_SAFE_INTEGER + 1 },
		{ start_commit_sha: "short" },
		{ head_commit_sha: null },
	]) {
		assert.equal(parseLatestSavedVersion([{ ...version, ...invalid }, version]), undefined);
	}
});

test("sends authenticated JSON writes, returns pagination and handles empty 204", async (t) => {
	const requests: unknown[] = [];
	const options = await mockServer(t, async (req, res) => {
		requests.push([req.method, req.url, req.headers["private-token"], req.headers["content-type"], await text(req)]);
		if (req.method === "POST") res.writeHead(201, { "X-Next-Page": "2" }).end('{"id":9}');
		else res.writeHead(204).end();
	});
	const body = { note: "Hi ✓" };
	assert.deepEqual(await gitLabRequest({ ...options, method: "POST", body }), {
		ok: true,
		status: 201,
		data: { id: 9 },
		nextPage: "2",
	});
	assert.deepEqual(await gitLabRequest({ ...options, method: "PUT", body }), {
		ok: true,
		status: 204,
		data: undefined,
		nextPage: null,
	});
	assert.deepEqual(
		requests,
		["POST", "PUT"].map((method) => [method, "/notes", token, "application/json", JSON.stringify(body)]),
	);
});

test("retains HTTP status but only exposes valid bounded UTF-8 JSON", async (t) => {
	let status = 400;
	let body: string | Buffer = "";
	const options = await mockServer(t, (_req, res) => res.writeHead(status).end(body));
	for (status of [400, 422, 503]) {
		const data = { message: { position: "invalid" } };
		body = JSON.stringify(data);
		assert.deepEqual(await gitLabRequest({ ...options, maxBytes: Buffer.byteLength(body) }), {
			ok: false,
			status,
			data,
		});
	}
	for (status of [200, 400, 500]) {
		for (body of [`<html>${token}</html>`, Buffer.from([34, 255, 34]), ""]) {
			assert.deepEqual(await gitLabRequest(options), { ok: false, status });
		}
	}
});

test("cancels oversized declared and streamed error bodies before EOF", { timeout: 5000 }, async (t) => {
	for (const status of [422, 502]) {
		const closed = Promise.withResolvers<void>();
		const options = await mockServer(t, (_req, res) => {
			res.once("close", () => closed.resolve());
			if (status === 422) res.writeHead(status, { "Content-Length": "65" }).flushHeaders();
			else res.writeHead(status).write(JSON.stringify("✓".repeat(21)));
		});
		assert.deepEqual(await gitLabRequest(options), { ok: false, status, tooLarge: true });
		await closed.promise;
	}
});

test("does not follow redirects or expose transport diagnostics", async (t) => {
	const paths: unknown[] = [];
	const options = await mockServer(t, (req, res) => {
		paths.push(req.url);
		if (req.url === "/notes") res.writeHead(302, { Location: "/elsewhere" }).end();
		else res.end("{}");
	});
	assert.deepEqual(await gitLabRequest(options), { ok: false, status: 0 });
	assert.deepEqual(paths, ["/notes"]);
	assert.deepEqual(
		await gitLabRequest({
			...options,
			fetch: async () => {
				throw new Error(token);
			},
		}),
		{ ok: false, status: 0 },
	);
});

test("caller abort and deadline both stop stalled GitLab requests", { timeout: 5000 }, async (t) => {
	for (const timeout of [false, true]) {
		const started = Promise.withResolvers<void>();
		const closed = Promise.withResolvers<void>();
		const options = await mockServer(t, (_req, res) => {
			res.once("close", () => closed.resolve());
			if (!timeout) res.writeHead(400).write("{");
			started.resolve();
		});
		const caller = new AbortController();
		const signal = timeout ? AbortSignal.timeout(500) : caller.signal;
		const result = gitLabRequest({ ...options, signal });
		await started.promise;
		if (!timeout) caller.abort(new Error(token));
		assert.deepEqual(await result, { ok: false, status: 0 });
		assert.equal(signal.aborted, true);
		assert.equal(caller.signal.aborted, !timeout);
		await closed.promise;
	}
});
