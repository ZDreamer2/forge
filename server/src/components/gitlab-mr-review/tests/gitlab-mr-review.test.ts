import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json, text } from "node:stream/consumers";
import { type TestContext, test } from "node:test";
import { createGitProcess, type GitProcess } from "../../../lib/git/index.ts";
import { resolveRepositories } from "../../workspace-repositories/index.ts";
import { createGitLabMrReview, type GitLabMrReviewComment, type GitLabMrReviewInput } from "../index.ts";
import { generalNote, isPositionError } from "../internal/fallback-note.ts";

const origin = "https://gitlab.example.test";
const token = "private-review-token";
const version = {
	id: 8,
	base_commit_sha: "a".repeat(40),
	start_commit_sha: "b".repeat(40),
	head_commit_sha: "c".repeat(40),
};
const mr = { state: "opened", sha: version.head_commit_sha, title: "Original", draft: false };
const comment: GitLabMrReviewComment = {
	path: "a.ts",
	side: "current",
	line: 7,
	quote: "code",
	text: "Fix",
	versionId: 8,
};
const input: GitLabMrReviewInput = { repository: ".", iid: 42, versionId: 8, action: "comment", comments: [comment] };
const submitted = { status: "submitted", publishedInlineCount: 1, fallbackCount: 0, actionStatus: "none" };
const pending = "GET /draft_notes";
const upload = "POST /draft_notes";
const publish = "POST /draft_notes/bulk_publish";
const approve = "POST /approve";
const draft = "PUT mr";
const positionError = { message: { position: ["is invalid"] } };
const mixed = { message: { position: ["is invalid"], note: ["is too long"] } };
const error = (status: number, body: unknown = { message: token }) => Response.json(body, { status });

async function temporary(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-review-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	return root;
}

function client(t: TestContext, deps: Parameters<typeof createGitLabMrReview>[0]) {
	const review = createGitLabMrReview(deps);
	t.after(review.close);
	async function submit(patch: Partial<GitLabMrReviewInput> = {}, signal = t.signal) {
		const result = await review.submitGitLabMrReview({ ...input, ...patch }, signal);
		assert.ok(!JSON.stringify(result).includes(token));
		return result;
	}
	return { submit, close: review.close };
}

async function workspace(t: TestContext) {
	const workspaceRoot = await temporary(t);
	const repositories = [".", "app", "copy"].map((path) => ({
		path,
		gitRoot: join(workspaceRoot, path),
		status: "available" as const,
	}));
	await Promise.all(repositories.map(({ gitRoot }) => mkdir(join(gitRoot, ".git"), { recursive: true })));
	const git: GitProcess = async (cwd, args) => {
		const project = cwd.endsWith("/app") ? "app" : "root";
		const value = args[0] === "rev-parse" ? cwd : `${origin}/team/${project}.git`;
		return { code: 0, stdout: Buffer.from(`${value}\n`), stderr: Buffer.alloc(0) };
	};
	return client(t, { workspaceRoot, repositories, git, gitLabMr: { origin, token } });
}

type Call = { op: string; url: URL; body: Record<string, unknown>; signal: AbortSignal };
type Respond = (call: Call) => Response | Promise<Response> | undefined;

function gitLab(t: TestContext) {
	const calls: Call[] = [];
	const ops = () => calls.map(({ op }) => op);
	const notes = () => calls.filter(({ op }) => op === upload).map(({ body }) => body);
	const writes = () => ops().filter((op) => !op.startsWith("GET"));
	let respond: Respond = () => undefined;
	let id = 0;
	function reset(next: Respond) {
		calls.length = 0;
		id = 0;
		respond = next;
	}
	const fetch: typeof globalThis.fetch = async (target, init) => {
		const url = new URL(String(target));
		const op =
			url.pathname === "/api/v4/user"
				? "GET user"
				: `${init?.method ?? "GET"} ${url.pathname.split(/\/merge_requests\/\d+/)[1] || "mr"}`;
		const body = init?.body ? JSON.parse(String(init.body)) : {};
		assert.ok(init?.signal);
		const call = { op, url, body, signal: init.signal };
		calls.push(call);
		const response = respond(call);
		if (response) return response;
		switch (op) {
			case "GET user":
				return Response.json({ bot: false });
			case pending:
				return Response.json([]);
			case "GET /versions":
				return Response.json([version]);
			case upload:
				return Response.json({ id: ++id, line_code: body.position ? "abc_1_1" : null }, { status: 201 });
			case publish:
				return new Response(null, { status: 204 });
			case "GET mr":
			case draft:
			case approve:
				return Response.json(mr);
			default:
				if (op.startsWith("DELETE /draft_notes/")) return new Response(null, { status: 204 });
				throw new Error(`Unexpected ${op}`);
		}
	};
	t.mock.method(globalThis, "fetch", fetch);
	return { calls, ops, notes, writes, reset };
}

test("validate coordinates, work and repository-local historical paths before configuration or Git", async (t) => {
	const { submit } = client(t, {
		workspaceRoot: "/workspace",
		repositories: [{ path: "app", status: "available", gitRoot: "/workspace/app" }],
		git: async () => assert.fail("unexpected Git"),
		gitLabMr: undefined,
	});
	const invalid = { status: "invalid_input" };
	for (const patch of [
		{ comments: [], overallComment: " \n" },
		{ iid: 0 },
		{ versionId: 1.5 },
		{ repository: "../app" },
	]) {
		assert.deepEqual(await submit(patch), invalid);
	}
	const app = { ...comment, path: "app/a.ts", quote: "" };
	for (const patch of [
		{ line: 0 },
		{ newLine: 8 },
		{ oldLine: 7 },
		{ side: "base" as const, newLine: 7 },
		{ oldLine: -1, newLine: 7 },
		{ versionId: 0 },
		{ text: " \t" },
		{ path: "app-other/a" },
		{ oldPath: "app-other/a" },
		...["/app/a", "app/../a", "app//a", "app/./a", "app/.Git/x", "app/a\0"].flatMap((path) => [
			{ path },
			{ oldPath: path },
		]),
	]) {
		assert.deepEqual(
			await submit({ repository: "app", comments: [{ ...app, ...patch }] }),
			invalid,
			JSON.stringify(patch),
		);
	}
	assert.partialDeepStrictEqual(await submit({ repository: "app", comments: [app] }), {
		status: "rejected",
		reason: "not_configured",
	});
});

test("only position-specific failures fall back; citations cannot issue GitLab quick actions", () => {
	for (const status of [400, 422]) {
		assert.equal(isPositionError(status, positionError), true);
		const oversized = { position: ["too large"], original_position: ["too large"], change_position: ["too large"] };
		assert.equal(isPositionError(status, { message: oversized }), true);
		assert.equal(isPositionError(status, { message: { ...oversized, note: ["too long"] } }), false);
		assert.equal(isPositionError(status, { message: { line_code: ["can't be blank"] } }), true);
		assert.equal(isPositionError(status, mixed), false);
		assert.equal(
			isPositionError(status, { message: '400 Bad request - Note {:line_code=>["can\'t be blank"]}' }),
			true,
		);
		assert.equal(isPositionError(status, { message: "Position is invalid, note is too long" }), false);
		assert.equal(isPositionError(status, { message: { note: ["invalid position"] } }), false);
	}
	assert.equal(isPositionError(500, positionError), false);
	const oldPath = "old\n/close\t.ts";
	const note: string = generalNote("/assign me", [
		{ ...comment, side: "base", oldPath, quote: "\r/merge\n/close", text: "/label ~bug" },
		{ ...comment, path: "new\r/draft", quote: "" },
	]);
	assert.ok(note.includes(JSON.stringify(oldPath)) && note.includes('"new\\r/draft":7'));
	assert.match(note, /Before L7/);
	assert.match(note, /^>.*\/merge.*\/close$/m);
	assert.match(note, /^>\n\nFix$/m);
	assert.deepEqual(
		note.split(/[\r\n]/).filter((line) => line.trimStart().startsWith("/")),
		["/assign me", "/label ~bug"],
	);
});

test("live binding maps both rename paths through outer and nested roots and excludes declared aliases", async (t) => {
	const root = await temporary(t);
	const workspaceRoot = join(root, "workspace");
	const git = createGitProcess({ PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
	for (const [path, remote] of [
		[".", origin],
		["workspace/app", origin],
		["workspace/real", origin],
		["workspace/bad", "https://elsewhere.test"],
		["workspace/bare", ""],
	] as const) {
		const cwd = join(root, path);
		await mkdir(cwd, { recursive: true });
		assert.equal((await git(cwd, ["init", "-q"])).code, 0);
		if (remote) assert.equal((await git(cwd, ["remote", "add", "origin", `${remote}/team/repo.git`])).code, 0);
	}
	await symlink("real", join(workspaceRoot, "link"));
	const repositories = await resolveRepositories(
		workspaceRoot,
		[".", "app", "link", "bad", "bare", "missing"].map((path) => ({ path })),
		git,
	);
	const { submit } = client(t, { workspaceRoot, repositories, git, gitLabMr: { origin, token } });
	const lab = gitLab(t);
	for (const path of ["link/a", "real/a", "app/a", "missing/a"]) {
		for (const patch of [{ path }, { oldPath: path }])
			assert.equal((await submit({ comments: [{ ...comment, ...patch }] })).status, "invalid_input");
	}
	for (const repository of ["bad", "bare", "missing", "undeclared"]) {
		assert.partialDeepStrictEqual(await submit({ repository, comments: [], action: "draft" }), {
			status: "rejected",
			reason: "repository_unavailable",
		});
	}
	assert.equal(lab.calls.length, 0);
	for (const [repository, local, remote] of [
		[".", "", "workspace/"],
		["app", "app/", ""],
	] as const) {
		const renamed = { ...comment, path: `${local}to`, oldPath: `${local}from`, newLine: 7, oldLine: 5 };
		assert.deepEqual(await submit({ repository, comments: [renamed] }), submitted);
		assert.partialDeepStrictEqual(lab.notes().at(-1), {
			position: { old_path: `${remote}from`, new_path: `${remote}to`, old_line: 5, new_line: 7 },
		});
	}
});

test("wire: ordered positions, one summary, 204 and exhaustive verification; dropped first write is uncertain", async (t) => {
	const { submit } = await workspace(t);
	const paths: string[] = [];
	const bodies: unknown[] = [];
	const tokens: (string | string[] | undefined)[] = [];
	let bulkBody: string | undefined;
	let drop = false;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url ?? "", origin);
		paths.push(`${req.method} ${url.pathname}`);
		tokens.push(req.headers["private-token"]);
		res.setHeader("content-type", "application/json");
		if (url.pathname === "/api/v4/user") return res.end('{"bot":false}');
		if (url.pathname.endsWith("/versions") && url.search === "?per_page=1") return res.end(JSON.stringify([version]));
		if (url.pathname.endsWith("/bulk_publish")) {
			bulkBody = await text(req);
			res.writeHead(204).end();
		} else if (req.method === "POST") {
			const parsed = (await json(req)) as Record<string, unknown>;
			bodies.push(parsed);
			if (drop) return req.socket.destroy();
			res.writeHead(201).end(JSON.stringify({ id: bodies.length, line_code: parsed.position ? "abc_1_1" : null }));
		} else if (bulkBody === undefined || url.searchParams.get("page") === "2") res.end("[]");
		else res.writeHead(200, { "x-next-page": "2" }).end('[{"id":99}]');
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const native = globalThis.fetch;
	const forward: typeof fetch = (target, init) => {
		const url = new URL(String(target));
		assert.equal(url.origin, origin);
		return native(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init);
	};
	t.mock.method(globalThis, "fetch", forward);
	const removed = { ...comment, side: "base" as const, text: "Removed" };
	assert.deepEqual(await submit({ comments: [comment, removed], overallComment: "Overall" }), {
		...submitted,
		publishedInlineCount: 2,
	});
	const position = {
		position_type: "text",
		base_sha: version.base_commit_sha,
		start_sha: version.start_commit_sha,
		head_sha: mr.sha,
		old_path: "a.ts",
		new_path: "a.ts",
	};
	assert.deepEqual(bodies, [
		{ note: "Fix", position: { ...position, new_line: 7 } },
		{ note: "Removed", position: { ...position, old_line: 7 } },
		{ note: "Overall" },
	]);
	const prefix = "/api/v4/projects/team%2Froot/merge_requests/42";
	assert.deepEqual(
		paths,
		[pending, "GET user", "GET /versions", upload, upload, upload, publish, pending, pending].map((op) =>
			op === "GET user" ? "GET /api/v4/user" : op.replace(" /", ` ${prefix}/`),
		),
	);
	assert.ok(tokens.every((value) => value === token));
	assert.deepEqual(JSON.parse(bulkBody || "{}"), {});
	drop = true;
	bulkBody = undefined;
	assert.equal((await submit()).status, "uncertain");
	assert.equal(bodies.length, 4);
});

test("mixed versions and refused positions share a repo-relative general note after successful inlines", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	const current = { ...comment, path: "app/a.ts" };
	const older = { ...current, versionId: 7, text: "Previous" };
	const rejected = { ...current, line: 9, text: "Rejected" };
	const unanchored = { ...current, line: 12, text: "Unanchored" };
	lab.reset(({ body }) => {
		if (body.note === "Rejected" && body.position) return error(422, positionError);
		if (body.note === "Unanchored" && body.position) return Response.json({ id: 77, line_code: null }, { status: 201 });
	});
	assert.deepEqual(
		await submit({ repository: "app", overallComment: "Overall", comments: [older, current, rejected, unanchored] }),
		{ ...submitted, fallbackCount: 3 },
	);
	assert.deepEqual(lab.ops(), [
		pending,
		"GET user",
		"GET /versions",
		upload,
		upload,
		upload,
		"DELETE /draft_notes/77",
		upload,
		publish,
		pending,
	]);
	const [inline, refused, unanchoredDraft, summary] = lab.notes();
	assert.ok(inline?.position && refused?.position && unanchoredDraft?.position);
	assert.deepEqual([inline.note, refused.note, unanchoredDraft.note], ["Fix", "Rejected", "Unanchored"]);
	assert.ok(summary && !("position" in summary));
	for (const part of ["Overall", "a.ts:7", "Previous", "a.ts:9", "> code", "Rejected", "a.ts:12", "Unanchored"])
		assert.ok(String(summary.note).includes(part));
	assert.doesNotMatch(String(summary.note), /app\/|Fix/);
	// Failing to delete an un-anchorable line_code: null draft stops before bulk_publish and optional actions.
	lab.reset(({ op, body }) => {
		if (op === upload && body.position) return Response.json({ id: 88, line_code: null }, { status: 201 });
		if (op === "DELETE /draft_notes/88") return error(500);
	});
	assert.equal((await submit({ action: "approve" })).status, "uncertain");
	assert.deepEqual(lab.writes(), [upload, "DELETE /draft_notes/88"]);
	const { start_commit_sha: _, ...withoutStart } = version;
	for (const latest of [withoutStart, { ...version, id: 9 }]) {
		lab.reset(({ op }) => (op === "GET /versions" ? Response.json([latest]) : undefined));
		assert.deepEqual(await submit(), { ...submitted, publishedInlineCount: 0, fallbackCount: 1 });
		assert.deepEqual(lab.notes(), [{ note: generalNote(undefined, [comment]) }]);
	}
});

test("512 KiB is inclusive in UTF-8; check known fallbacks before uploading and late ones before publishing", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	const overallComment = "я".repeat(256 * 1024);
	assert.deepEqual(await submit({ overallComment, comments: [] }), { ...submitted, publishedInlineCount: 0 });
	assert.deepEqual(lab.notes(), [{ note: overallComment }]);
	assert.deepEqual(lab.ops(), [pending, "GET user", upload, publish, pending]);
	const refused = { status: "rejected", reason: "refused" };
	lab.reset(() => undefined);
	assert.partialDeepStrictEqual(await submit({ overallComment: `${overallComment}x` }), refused);
	assert.partialDeepStrictEqual(
		await submit({ overallComment, comments: [comment, { ...comment, versionId: 7 }] }),
		refused,
	);
	assert.equal(lab.notes().length, 0);
	for (const partial of [false, true]) {
		lab.reset(({ body }) => (body.note === "Late" ? error(400, positionError) : undefined));
		const comments = [...(partial ? [comment] : []), { ...comment, text: "Late" }];
		assert.partialDeepStrictEqual(
			await submit({ comments, overallComment }),
			partial ? { status: "uncertain" } : refused,
		);
		assert.equal(lab.notes().length, comments.length);
		assert.ok(!lab.ops().includes(publish));
	}
});

test("preflight refusals do not write; explicit first-write refusals differ from ambiguous or partial writes", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	for (const [response, reason] of [
		[Response.json([{ id: 1 }]), "existing_draft_notes"],
		[error(503), "gitlab_unavailable"],
	] as const) {
		lab.reset(() => response);
		assert.partialDeepStrictEqual(await submit(), { status: "rejected", reason });
		assert.deepEqual(lab.ops(), [pending]);
	}
	for (const [identity, reason] of [
		[{ bot: true }, "refused"],
		[{}, "gitlab_unavailable"],
	] as const) {
		lab.reset(({ op }) => (op === "GET user" ? Response.json(identity) : undefined));
		assert.partialDeepStrictEqual(await submit({ action: "approve" }), { status: "rejected", reason });
		assert.deepEqual(lab.ops(), [pending, "GET user"]);
	}
	for (const [op, patch] of [
		[upload, {}],
		[draft, { action: "draft", comments: [] }],
		[approve, { action: "approve", comments: [] }],
	] as const) {
		for (const status of [401, 403, 502]) {
			lab.reset((call) => (call.op === op ? error(status) : undefined));
			assert.partialDeepStrictEqual(
				await submit(patch),
				status === 502 ? { status: "uncertain" } : { status: "rejected", reason: "unauthorized" },
			);
			assert.deepEqual(lab.writes(), [op]);
		}
	}
	for (const status of [400, 422]) {
		lab.reset(({ op }) => (op === upload ? error(status, mixed) : undefined));
		assert.partialDeepStrictEqual(await submit(), { status: "rejected", reason: "refused" });
		assert.equal(lab.notes().length, 1);
	}
	lab.reset(({ op }) => (op === upload && lab.notes().length === 2 ? error(403) : undefined));
	assert.equal((await submit({ overallComment: "More" })).status, "uncertain");
	assert.deepEqual(lab.ops(), [pending, "GET user", "GET /versions", upload, upload]);
});

test("unidentifiable or duplicate draft creation stops before bulk publish and approval", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	for (const body of [{}, { id: 0 }, { id: Number.MAX_SAFE_INTEGER + 1 }, { id: 1, line_code: "abc_1_1" }]) {
		lab.reset(({ op }) => (op === upload ? Response.json(body, { status: 201 }) : undefined));
		assert.equal((await submit({ action: "approve", overallComment: "More" })).status, "uncertain");
		assert.deepEqual(lab.writes(), body.id === 1 ? [upload, upload] : [upload]);
	}
});

test("204 is not confirmation: remaining draft on page two, malformed or endless pages block approval", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	for (const pageTwo of [[{ id: 1 }], [{}], { notes: [] }, "endless"]) {
		let page = 0;
		lab.reset(({ op }) => {
			if (op !== pending || !lab.ops().includes(publish)) return;
			if (++page > 1 && pageTwo !== "endless") return Response.json(pageTwo);
			return Response.json([{ id: 99 }], { headers: { "x-next-page": String(page + 1) } });
		});
		assert.equal((await submit({ action: "approve" })).status, "uncertain");
		assert.equal(page, pageTwo === "endless" ? 10 : 2);
		assert.equal(lab.calls.at(-1)?.url.searchParams.get("page"), String(page));
		assert.deepEqual(lab.writes(), [upload, publish]);
	}
});

test("action-only requests skip drafts; approve checks version and MR head and never retries 409 without SHA", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	const applied = { ...submitted, actionStatus: "applied", publishedInlineCount: 0 };
	assert.deepEqual(await submit({ action: "draft", comments: [] }), applied);
	assert.deepEqual(lab.ops(), ["GET mr", draft]);
	assert.deepEqual(lab.calls.at(-1)?.body, { title: "Draft: Original" });
	for (const [op, body, reason] of [
		["GET mr", { ...mr, state: "closed" }, "mr_not_open"],
		["GET mr", { ...mr, sha: version.base_commit_sha }, "stale_version"],
		["GET /versions", [{ ...version, id: 9 }], "stale_version"],
	] as const) {
		lab.reset((call) => (call.op === op ? Response.json(body) : undefined));
		assert.partialDeepStrictEqual(await submit({ action: "approve" }), { status: "rejected", reason });
		assert.deepEqual(lab.writes(), []);
	}
	for (const conflict of [false, true]) {
		lab.reset(({ op }) => (conflict && op === approve ? error(409) : undefined));
		assert.partialDeepStrictEqual(
			await submit({ action: "approve", comments: [] }),
			conflict ? { status: "rejected" } : applied,
		);
		assert.deepEqual(lab.ops().sort(), ["GET /versions", "GET mr", approve]);
		assert.deepEqual(lab.calls.at(-1)?.body, { sha: mr.sha });
	}
});

test("draft re-reads edited title and draft state after publishing; failed or uncertain actions preserve delivery", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	for (const already of [false, true]) {
		lab.reset(({ op }) =>
			op === "GET mr" && lab.ops().includes(publish)
				? Response.json({ ...mr, title: "Edited", draft: already })
				: undefined,
		);
		assert.deepEqual(await submit({ action: "draft" }), {
			...submitted,
			actionStatus: already ? "already_draft" : "applied",
		});
		assert.ok(lab.ops().indexOf("GET mr") >= 0 && lab.ops().indexOf("GET mr") < lab.ops().indexOf(upload));
		assert.deepEqual(lab.ops().slice(lab.ops().indexOf(publish)), [
			publish,
			pending,
			"GET mr",
			...(already ? [] : [draft]),
		]);
		if (!already) assert.deepEqual(lab.calls.at(-1)?.body, { title: "Draft: Edited" });
	}
	for (const changed of [
		{ ...mr, state: "closed" },
		{ ...mr, sha: version.base_commit_sha },
	]) {
		lab.reset(({ op }) => (op === "GET mr" && lab.ops().includes(publish) ? Response.json(changed) : undefined));
		assert.partialDeepStrictEqual(await submit({ action: "approve", overallComment: "/close" }), {
			...submitted,
			actionStatus: "failed",
		});
		assert.deepEqual(lab.ops().slice(-3), [publish, pending, "GET mr"]);
	}
	for (const [status, actionStatus] of [
		[409, "failed"],
		[503, "uncertain"],
	] as const) {
		lab.reset(({ op }) => (op === approve ? error(status) : undefined));
		assert.partialDeepStrictEqual(await submit({ action: "approve" }), { ...submitted, actionStatus });
		assert.deepEqual(lab.ops().slice(-4), [publish, pending, "GET mr", approve]);
		assert.deepEqual(lab.calls.at(-1)?.body, { sha: mr.sha });
	}
});

function stall() {
	const entered = Promise.withResolvers<AbortSignal>();
	return {
		started: entered.promise,
		async wait(signal: AbortSignal): Promise<Response> {
			entered.resolve(signal);
			await once(signal, "abort");
			throw signal.reason;
		},
	};
}

test("reservation follows project and iid across checkouts and releases on abort and failure", async (t) => {
	const { submit, close } = await workspace(t);
	const lab = gitLab(t);
	const held = stall();
	lab.reset(({ signal }) => (lab.calls.length === 1 ? held.wait(signal) : undefined));
	const caller = new AbortController();
	const first = submit({}, caller.signal);
	const active = await held.started;
	const busy = { status: "rejected", reason: "submission_in_progress" };
	assert.partialDeepStrictEqual(await submit({ repository: "copy", comments: [], overallComment: "Other tab" }), busy);
	assert.deepEqual(lab.ops(), [pending]);
	assert.deepEqual(await submit({ repository: "app", comments: [{ ...comment, path: "app/a.ts" }] }), submitted);
	assert.deepEqual(await submit({ iid: 43 }), submitted);
	caller.abort(new Error("gone"));
	await assert.rejects(first, { name: "AbortError" });
	assert.ok(active.aborted);
	lab.reset(() => error(500));
	assert.partialDeepStrictEqual(await submit(), { reason: "gitlab_unavailable" });
	lab.reset(() => undefined);
	assert.deepEqual(await submit(), submitted);
	const stopping = stall();
	lab.reset(({ op, signal }) => (op === upload ? stopping.wait(signal) : undefined));
	const rejected = assert.rejects(submit());
	const writing = await stopping.started;
	await close();
	assert.ok(writing.aborted);
	await rejected;
	await assert.rejects(submit());
});

test("the submission deadline also bounds a stalled checkout probe before dispatch", async (t) => {
	const workspaceRoot = await temporary(t);
	await mkdir(join(workspaceRoot, ".git"));
	const started = Promise.withResolvers<AbortSignal>();
	const reaped = Promise.withResolvers<never>();
	const { submit, close } = client(t, {
		workspaceRoot,
		repositories: [{ path: ".", gitRoot: workspaceRoot, status: "available" }],
		gitLabMr: { origin, token },
		git: (_cwd, _args, options) => {
			assert.ok(options?.signal);
			started.resolve(options.signal);
			return reaped.promise;
		},
	});
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const result = submit();
	const signal = await started.promise;
	t.mock.timers.tick(60_000);
	assert.partialDeepStrictEqual(await result, { status: "rejected", reason: "gitlab_unavailable" });
	assert.ok(signal.aborted);
	let drained = false;
	const closing = close().then(() => {
		drained = true;
	});
	await new Promise<void>((done) => setImmediate(done));
	const premature = drained;
	reaped.reject(signal.reason);
	await closing;
	assert.equal(premature, false);
});

test("15 s request budgets and the shared 60 s deadline cancel transport without erasing confirmed delivery", async (t) => {
	const { submit } = await workspace(t);
	const lab = gitLab(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const [stage, expected] of [
		[pending, { status: "rejected", reason: "gitlab_unavailable" }],
		[upload, { status: "uncertain" }],
		[approve, { ...submitted, actionStatus: "uncertain" }],
		["verification", { status: "uncertain" }],
	] as const) {
		const stalled = stall();
		const total = stage === "verification";
		lab.reset(({ op, signal }) => {
			if (total ? op === pending && lab.ops().includes(publish) : op === stage) return stalled.wait(signal);
			if (total) t.mock.timers.tick(10_000);
		});
		const result = submit(stage === approve ? { action: "approve" } : {});
		const signal = await Promise.race([stalled.started, result.then(() => assert.fail(`did not reach ${stage}`))]);
		t.mock.timers.tick(total ? 9_999 : 14_999);
		assert.equal(signal.aborted, false);
		t.mock.timers.tick(1);
		assert.equal(signal.aborted, true);
		assert.partialDeepStrictEqual(await result, expected);
	}
});
