import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import {
	createGitProcess,
	createRevisionStore,
	type GitProcess,
	type RevisionLease,
} from "../../../../../../lib/git/index.ts";
import { resolveRepositories } from "../../../../../workspace-repositories/index.ts";
import { InvalidComparisonSelectionError } from "../../../source-errors.ts";
import { createGitLabMrAcquisition, GitLabMrError } from "../index.ts";

const origin = "https://gitlab.example.test";
const projectPath = "team/nested/app";
const approvedUrl = `${origin}/${projectPath}.git`;
const token = "forge-test-metadata-token";
const repositoryPath = "app";
const iid = 19;
const mrRef = `refs/merge-requests/${iid}/head`;

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-mr-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspaceRoot = join(root, "workspace");
	const checkout = join(workspaceRoot, repositoryPath);
	const remote = join(root, "remote");
	const scratchRoot = join(root, "scratch");
	const globalConfig = join(root, "gitconfig");
	await Promise.all([workspaceRoot, remote, scratchRoot].map((directory) => mkdir(directory)));
	await writeFile(globalConfig, "");
	const git = createGitProcess({
		PATH: "/usr/bin:/bin",
		GIT_CONFIG_GLOBAL: globalConfig,
		GIT_CONFIG_NOSYSTEM: "1",
		GITLAB_TOKEN: token,
	});
	async function run(cwd: string, ...args: string[]): Promise<string> {
		const result = await git(cwd, args);
		assert.equal(result.code, 0, result.stderr.toString());
		return result.stdout.toString().trim();
	}
	async function commit(content: string) {
		await writeFile(join(remote, "review.txt"), content);
		await run(remote, "add", "review.txt");
		await run(remote, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", content.trim());
		return run(remote, "rev-parse", "HEAD");
	}
	await run(remote, "init", "-q", "--object-format=sha1");
	await run(remote, "config", "uploadpack.allowReachableSHA1InWant", "true");
	const base = await commit("base\n");
	await run(workspaceRoot, "clone", "--no-local", remote, checkout);
	await run(checkout, "remote", "set-url", "origin", approvedUrl);
	const repositories = await resolveRepositories(workspaceRoot, [{ path: repositoryPath }], git);
	const head = await commit("version A\n");
	await run(remote, "update-ref", mrRef, head);
	const version = { id: 21, base_commit_sha: base, head_commit_sha: head, start_commit_sha: base, state: "overflow" };
	const requests: Array<{ url: string; init?: RequestInit }> = [];
	let response = () => Response.json([version]);
	const metadata: typeof fetch = async (url, init) => {
		requests.push({ url: String(url), init });
		if (String(url).endsWith(`/merge_requests/${iid}`)) return Response.json({ state: "closed", sha: head });
		return response();
	};
	function source(opts: Partial<Parameters<typeof createGitLabMrAcquisition>[0]> = {}) {
		const commands = opts.git ?? git;
		return createGitLabMrAcquisition({
			origin,
			token,
			workspaceRoot,
			repositories,
			git: commands,
			revisionStore: createRevisionStore({ git: commands, scratchRoot }),
			fetch: metadata,
			...opts,
		});
	}
	return {
		base,
		checkout,
		commit,
		git,
		globalConfig,
		remote,
		requests,
		root,
		run,
		scratchRoot,
		source,
		version,
		setResponse: (next: typeof response) => {
			response = next;
		},
	};
}

async function readHead(opening: Promise<RevisionLease>) {
	const lease = await opening;
	try {
		const bytes = await lease.withScope(new AbortController().signal, (scope) => scope.readBlob("head", "review.txt"));
		return bytes.toString();
	} finally {
		await lease.retire();
	}
}

test("accepts declared HTTPS and SSH project origins and sends credentials only in the metadata header", async (t) => {
	const f = await fixture(t);
	const source = f.source();
	for (const url of [
		approvedUrl,
		`ssh://git@gitlab.example.test:2222/${projectPath}.git`,
		`git@gitlab.example.test:${projectPath}.git`,
	]) {
		await f.run(f.checkout, "remote", "set-url", "origin", url);
		const pinned = await source.resolveLatest(repositoryPath, iid);
		assert.equal(pinned.repositoryPath, repositoryPath);
		assert.equal(pinned.projectPath, projectPath);
		assert.equal(pinned.iid, iid);
		assert.equal(pinned.versionId, f.version.id);
		assert.equal(pinned.base, f.base);
		assert.equal(pinned.head, f.version.head_commit_sha);
		assert.equal(pinned.start, f.version.start_commit_sha);
	}
	assert.equal(f.requests.length, 6);
	for (const [index, request] of f.requests.entries()) {
		const url = new URL(request.url);
		assert.equal(url.origin, origin);
		const mr = "/api/v4/projects/team%2Fnested%2Fapp/merge_requests/19";
		assert.equal(url.pathname + url.search, index % 2 === 0 ? `${mr}/versions?per_page=1` : mr);
		assert.ok(!request.url.includes(token));
		assert.equal(request.init?.redirect, "error");
		assert.equal(request.init?.body, undefined);
		assert.equal(new Headers(request.init?.headers).get("PRIVATE-TOKEN"), token);
	}
});

test("resolves MR overview, edit and diffs links from effective fetch origins without metadata or transport", async (t) => {
	const f = await fixture(t);
	const link = `${origin}/${projectPath}/-/merge_requests/${iid}`;
	let probes = 0;
	const git: GitProcess = (directory, args, options) => {
		assert.ok(!args.includes("fetch"));
		assert.ok(!args.includes("ls-remote"));
		probes++;
		return f.git(directory, args, options);
	};
	const source = f.source({ git });
	const signal = new AbortController().signal;
	for (const url of [
		origin,
		link.replace("https:", "http:"),
		link.replace("https://", "https://gitlab.example.test@"),
		link.replace("gitlab.example.test", "gitlab.example.test.attacker.test"),
		link.replace("gitlab.example.test", "gitlab.example.test:443"),
		link.replace("team/nested", "team%2Fnested"),
		link.replace("team/nested", "team/../nested"),
		link.replace("nested/app", "nested\\app"),
		`${link}/?tab=changes`,
		`${link}/#diff`,
		`${link}//`,
		`${link}/edit?tab=changes`,
		`${link}/edit/details`,
		`${link}/diffs#note_1`,
		`${link}/diffs/edit`,
		`${link}\n`,
		`${origin}/${projectPath}/-/merge_requests/0${iid}`,
		`${origin}/${projectPath}/-/merge_requests/9007199254740992`,
	]) {
		await assert.rejects(source.resolveLink(url, signal), InvalidComparisonSelectionError, url);
	}
	assert.equal(probes, 0);

	await f.run(f.checkout, "remote", "set-url", "origin", `forge-mr:${projectPath}.git`);
	await f.run(f.checkout, "config", `url.${origin}/.insteadOf`, "forge-mr:");
	for (const url of [link, `${link}/`, `${link}/edit`, `${link}/edit/`, `${link}/diffs`, `${link}/diffs/`]) {
		assert.deepEqual(await source.resolveLink(url, signal), { kind: "gitlab-mr", repository: repositoryPath, iid });
	}
	await assert.rejects(source.resolveLink(`${origin}/team/unmatched/-/merge_requests/${iid}`, signal), GitLabMrError);

	await f.run(f.checkout, "remote", "set-url", "--add", "origin", `${origin}/team/unrelated.git`);
	await assert.rejects(source.resolveLink(link, signal), GitLabMrError);
	await f.run(f.checkout, "config", "--replace-all", "remote.origin.url", approvedUrl);

	const workspaceRoot = join(f.root, "workspace");
	const other = join(workspaceRoot, "other");
	await f.run(workspaceRoot, "clone", "--no-local", f.remote, other);
	await f.run(other, "remote", "set-url", "origin", `git@gitlab.example.test:${projectPath}.git`);
	const repositories = await resolveRepositories(workspaceRoot, [{ path: repositoryPath }, { path: "other" }], f.git);
	await assert.rejects(f.source({ git, repositories }).resolveLink(link, signal), GitLabMrError);
	await writeFile(join(other, ".git", "config"), "[invalid\n");
	await assert.rejects(f.source({ git, repositories }).resolveLink(link, signal), {
		message: "The declared GitLab origins could not be checked",
	});
	assert.equal(f.requests.length, 0);
});

test("refuses a failed Git root probe without invalidating the prior project", async (t) => {
	const f = await fixture(t);
	const source = f.source();
	const pin = await source.resolveLatest(repositoryPath, iid);
	const configPath = join(f.checkout, ".git", "config");
	const config = await readFile(configPath);
	await writeFile(configPath, "[invalid\n");
	await assert.rejects(source.revalidate(pin, new AbortController().signal), (error) => {
		assert.ok(error instanceof GitLabMrError);
		assert.equal(error.invalidatesPrevious, false);
		return true;
	});
	assert.equal(f.requests.length, 2);
	await writeFile(configPath, config);
	await source.revalidate(pin, new AbortController().signal);
});

test("binds a workspace inside its declared Git root and rejects a newly initialized checkout", async (t) => {
	const f = await fixture(t);
	const workspaceRoot = join(f.checkout, "workspace");
	await mkdir(join(workspaceRoot, ".git", "objects"), { recursive: true });
	const repositories = await resolveRepositories(workspaceRoot, [{ path: "." }], f.git);
	const source = f.source({ workspaceRoot, repositories });
	assert.equal((await source.resolveLatest(".", iid)).projectPath, projectPath);
	await f.run(workspaceRoot, "init", "-q");
	await assert.rejects(source.resolveLatest(".", iid), (error) => {
		assert.ok(error instanceof GitLabMrError);
		assert.equal(error.invalidatesPrevious, true);
		return true;
	});
	assert.equal(f.requests.length, 2);
});

test("uses the service's noninteractive SSH identity for the approved Git destination", async (t) => {
	const f = await fixture(t);
	const ssh = join(f.root, "fixture-ssh");
	await writeFile(
		ssh,
		'#!/bin/sh\n[ "$2" = git@gitlab.example.test ] && [ -z "$GITLAB_TOKEN" ] || exit 94\nexec /usr/bin/git-upload-pack "$1"\n',
		{ mode: 0o700 },
	);
	await f.run(f.checkout, "remote", "set-url", "origin", `git@gitlab.example.test:${projectPath}.git`);
	await f.run(f.checkout, "config", "core.sshCommand", "false");
	const git = createGitProcess({
		PATH: "/usr/bin:/bin",
		GIT_CONFIG_GLOBAL: f.globalConfig,
		GIT_CONFIG_NOSYSTEM: "1",
		GITLAB_TOKEN: token,
		GIT_SSH_COMMAND: `'${ssh}' '${f.remote}'`,
		GIT_SSH_VARIANT: "simple",
	});
	const source = f.source({ git });
	const pin = await source.resolveLatest(repositoryPath, iid);
	assert.equal(await readHead(source.openRevisions(pin, new AbortController().signal)), "version A\n");
	assert.equal(f.requests.length, 2);
});

test("rejects undeclared, unavailable or replaced repositories and ambiguous or off-origin fetch URLs", async (t) => {
	const f = await fixture(t);
	const source = f.source();
	await assert.rejects(source.resolveLatest("undeclared", iid), GitLabMrError);
	await assert.rejects(
		f.source({ repositories: [{ path: repositoryPath, status: "missing" }] }).resolveLatest(repositoryPath, iid),
		GitLabMrError,
	);
	for (const url of [
		"https://gitlab.example.test.other/team/app.git",
		"https://gitlab.example.test:9443/team/app.git",
		"https://user:secret@gitlab.example.test/team/app.git",
		"https://gitlab.example.test/team/../app.git",
		"https://gitlab.example.test/team%2Fnested/app.git",
		"https://gitlab.example.test/team/app.git?other=1",
		"git@gitlab.example.test:team//app.git",
		"http://gitlab.example.test/team/app.git",
		"file:///tmp/app.git",
		"ext::ssh gitlab.example.test",
	]) {
		await f.run(f.checkout, "remote", "set-url", "origin", url);
		await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError, url);
	}
	await f.run(f.checkout, "remote", "set-url", "origin", approvedUrl);
	await f.run(f.checkout, "remote", "set-url", "--add", "origin", `${origin}/team/other.git`);
	await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	await f.run(f.checkout, "config", "--replace-all", "remote.origin.url", approvedUrl);
	const moved = `${f.checkout}-moved`;
	await rename(f.checkout, moved);
	await symlink(moved, f.checkout);
	await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	assert.equal(f.requests.length, 0);
});

test("validates checkout rewriting and checks the effective destination again in the private Git context", async (t) => {
	const f = await fixture(t);
	const source = f.source();
	const wrong = "https://unapproved.example.test/";
	await f.run(f.checkout, "config", `url.${wrong}.insteadOf`, `${origin}/`);
	await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	assert.equal(f.requests.length, 0);
	await f.run(f.checkout, "config", "--unset", `url.${wrong}.insteadOf`);
	await f.run(f.checkout, "remote", "set-url", "origin", `forge-mr:${projectPath}.git`);
	await f.run(f.checkout, "config", `url.${origin}/.insteadOf`, "forge-mr:");
	const pinned = await source.resolveLatest(repositoryPath, iid);
	assert.equal(pinned.projectPath, projectPath);
	assert.ok(Object.isFrozen(pinned));

	const scratchConfig = `${f.globalConfig}-scratch`;
	await writeFile(scratchConfig, `[url "${wrong}"]\n\tinsteadOf = ${origin}/\n`);
	await f.run(f.checkout, "config", "--global", `includeIf.gitdir:${f.scratchRoot}/**.path`, scratchConfig);
	const privateDestinations: string[] = [];
	const git: GitProcess = async (cwd, args, options) => {
		assert.ok(!args.includes("fetch"), "a rewritten private origin must never reach transport");
		const result = await f.git(cwd, args, options);
		if (args.includes("--get-url")) privateDestinations.push(result.stdout.toString().trim());
		return result;
	};
	const guarded = f.source({ git });
	const guardedPin = await guarded.resolveLatest(repositoryPath, iid);
	await assert.rejects(guarded.openRevisions(guardedPin, new AbortController().signal), GitLabMrError);
	assert.deepEqual(privateDestinations, [`${wrong}${projectPath}.git`]);
	assert.deepEqual(await readdir(f.scratchRoot), []);

	await assert.rejects(
		source.openRevisions({ ...pinned, head: "f".repeat(40) }, new AbortController().signal),
		GitLabMrError,
	);
	await f.run(f.checkout, "remote", "set-url", "origin", `${origin}/team/different-app.git`);
	await assert.rejects(source.openRevisions(pinned, new AbortController().signal), GitLabMrError);
	assert.equal(f.requests.length, 4);
});

test("uses only the first saved version and refuses redirects and invalid identities", async (t) => {
	const f = await fixture(t);
	const source = f.source();
	f.setResponse(() => Response.redirect("https://unapproved.example.test/private"));
	await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	assert.equal(f.requests.length, 1);
	for (const latest of [
		null,
		{ ...f.version, id: 0 },
		{ ...f.version, id: "21" },
		{ ...f.version, base_commit_sha: "f".repeat(39) },
		{ ...f.version, head_commit_sha: "refs/heads/main" },
		{ ...f.version, start_commit_sha: "invalid" },
	]) {
		f.setResponse(() => Response.json([latest, f.version]));
		await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	}
	f.setResponse(() => Response.json([]));
	await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
	const { start_commit_sha: _, ...withoutStart } = f.version;
	f.setResponse(() => Response.json([withoutStart]));
	assert.equal((await source.resolveLatest(repositoryPath, iid)).start, undefined);
});

test("refresh validates both merge parents against live branches even when the saved version is unchanged", async (t) => {
	const f = await fixture(t);
	const source = f.version.head_commit_sha;
	const target = "a".repeat(40);
	const merged = "b".repeat(40);
	const mr = { state: "opened", sha: source, target_branch: "release/v1", has_conflicts: false };
	let preview = () => Response.json({ id: merged, parent_ids: [target, source] });
	const acquisition = f.source({
		fetch: async (url) => {
			const path = new URL(String(url)).pathname;
			if (path.endsWith("/versions")) return Response.json([f.version]);
			if (path.endsWith(`/merge_requests/${iid}`)) return Response.json(mr);
			if (path.endsWith("/repository/commits/refs%2Fheads%2Frelease%2Fv1")) return Response.json({ id: target });
			if (path.endsWith(`/repository/commits/refs%2Fmerge-requests%2F${iid}%2Fmerge`)) return preview();
			throw new Error("Unexpected GitLab request");
		},
	});
	const resolve = () => acquisition.resolveLatest(repositoryPath, iid);
	const pin = await resolve();
	assert.equal(pin.mergeResult, true);
	assert.equal(pin.base, target);
	assert.equal(pin.head, merged);
	assert.equal(acquisition.canReuse(pin, await resolve()), true);
	for (preview of [
		() => Response.json({ id: merged, parent_ids: [f.base, source] }),
		() => Response.json({ id: merged, parent_ids: [target, f.base] }),
		() => Response.json({ id: "invalid", parent_ids: [target, source] }),
		() => new Response(null, { status: 404 }),
	]) {
		const fallback = await resolve();
		assert.equal(fallback.mergeResult, undefined);
		assert.equal(fallback.base, f.base);
		assert.equal(fallback.head, source);
		assert.equal(acquisition.canReuse(pin, fallback), false);
	}
	preview = () => Response.json({ id: merged, parent_ids: [target, source] });
	mr.has_conflicts = true;
	assert.equal((await resolve()).head, source);
	mr.has_conflicts = false;
	mr.sha = f.base;
	assert.equal((await resolve()).head, source);
});

test("bounds and cancels streamed bodies even with absent, invalid or understated Content-Length", async (t) => {
	const f = await fixture(t);
	const source = f.source({ metadataMaxBytes: 512 });
	for (const length of [undefined, "invalid", "1"]) {
		let cancelled = false;
		f.setResponse(() => {
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					controller.enqueue(Buffer.alloc(256, 32));
				},
				cancel() {
					cancelled = true;
				},
			});
			return new Response(body, { headers: length ? { "Content-Length": length } : undefined });
		});
		await assert.rejects(source.resolveLatest(repositoryPath, iid), GitLabMrError);
		assert.equal(cancelled, true);
	}
});

test("aborts stalled metadata transport and body reads within the metadata deadline", async (t) => {
	const f = await fixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const requested = Promise.withResolvers<AbortSignal | null | undefined>();
	const stall: typeof fetch = async (_url, init) => {
		requested.resolve(init?.signal);
		return new Promise<Response>(() => {});
	};
	const transport = assert.rejects(
		f.source({ fetch: stall, metadataTimeoutMs: 100 }).resolveLatest(repositoryPath, iid),
		GitLabMrError,
	);
	const fetchSignal = await Promise.race([
		requested.promise,
		transport.then(() => assert.fail("metadata did not start")),
	]);
	t.mock.timers.tick(100);
	await transport;
	assert.equal(fetchSignal?.aborted, true);

	const reading = Promise.withResolvers<void>();
	let cancelBody = false;
	f.setResponse(
		() =>
			new Response(
				new ReadableStream({
					pull() {
						reading.resolve();
						return new Promise<void>(() => {});
					},
					cancel() {
						cancelBody = true;
					},
				}),
			),
	);
	const body = assert.rejects(f.source({ metadataTimeoutMs: 100 }).resolveLatest(repositoryPath, iid), GitLabMrError);
	await Promise.race([reading.promise, body.then(() => assert.fail("metadata body was not read"))]);
	t.mock.timers.tick(100);
	await body;
	assert.equal(cancelBody, true);

	const preview = Promise.withResolvers<void>();
	const source = f.source({
		metadataTimeoutMs: 100,
		fetch: async (url) => {
			if (String(url).includes("/versions?")) return Response.json([f.version]);
			preview.resolve();
			return new Promise<Response>(() => {});
		},
	});
	const saved = source.resolveLatest(repositoryPath, iid);
	await preview.promise;
	t.mock.timers.tick(100);
	assert.equal((await saved).head, f.version.head_commit_sha);
});

test("fetches exact saved objects on replay after the MR ref moves, then resolves the newer version on refresh", async (t) => {
	const f = await fixture(t);
	const bin = join(f.root, "bin");
	await mkdir(bin);
	// Exercise the real Git subprocess environment, including the guarded fetch wrapper.
	await writeFile(
		join(bin, "git"),
		'#!/bin/sh\nif [ -n "$GITLAB_TOKEN" ] || [ "$SSH_AUTH_SOCK" != "/fixture-agent" ]; then exit 94; fi\nexec /usr/bin/git "$@"\n',
		{ mode: 0o700 },
	);
	const transport = createGitProcess({
		PATH: `${bin}:/usr/bin:/bin`,
		GIT_CONFIG_GLOBAL: f.globalConfig,
		GIT_CONFIG_NOSYSTEM: "1",
		GITLAB_TOKEN: token,
		SSH_AUTH_SOCK: "/fixture-agent",
	});
	const transfers: string[][] = [];
	let refuseTransfer = false;
	const git: GitProcess = (cwd, args, options) => {
		if (!args.includes("fetch")) return transport(cwd, args, options);
		assert.equal(args.includes(approvedUrl), true);
		assert.ok(options?.maxFileBytes);
		assert.ok(args.includes("http.followRedirects=false"));
		assert.ok(args.includes("protocol.version=1"));
		assert.ok(args.includes("fetch.bundleURI="));
		transfers.push([...args]);
		if (refuseTransfer) {
			return Promise.resolve({
				code: 1,
				stdout: Buffer.alloc(0),
				stderr: Buffer.from(`fixture-private error: ${token}`),
			});
		}
		const fixtureArgs = args.map((arg) => {
			if (arg === approvedUrl) return pathToFileURL(f.remote).href;
			return arg.replace(/^protocol\.https\.allow=/, "protocol.file.allow=");
		});
		return transport(cwd, fixtureArgs, options);
	};
	const source = f.source({ git });
	const pinned = await source.resolveLatest(repositoryPath, iid);
	const headB = await f.commit("version B\n");
	await f.run(f.remote, "update-ref", mrRef, headB);
	f.setResponse(() => Response.json([{ ...f.version, id: 22, head_commit_sha: headB }, f.version]));
	assert.equal(await readHead(source.openRevisions(pinned, new AbortController().signal)), "version A\n");
	assert.equal(f.requests.length, 2);
	const refreshed = await source.resolveLatest(repositoryPath, iid);
	assert.equal(refreshed.versionId, 22);
	assert.equal(refreshed.head, headB);
	assert.equal(await readHead(source.openRevisions(refreshed, new AbortController().signal)), "version B\n");
	assert.equal(f.requests.length, 4);

	refuseTransfer = true;
	await assert.rejects(readHead(source.openRevisions(pinned, new AbortController().signal)), (error: unknown) => {
		assert.ok(error instanceof GitLabMrError);
		const detail = inspect(error);
		assert.ok(!detail.includes(token));
		assert.ok(!detail.includes("fixture-private error"));
		return true;
	});
	assert.equal(f.requests.length, 4);
	assert.equal(transfers.length, 3);
	for (const [index, head] of [f.version.head_commit_sha, headB, f.version.head_commit_sha].entries()) {
		const transfer = transfers[index];
		assert.ok(transfer);
		assert.ok(transfer.includes(head));
		assert.ok(!transfer.includes(mrRef));
	}
	assert.deepEqual(await readdir(f.scratchRoot), []);
});
