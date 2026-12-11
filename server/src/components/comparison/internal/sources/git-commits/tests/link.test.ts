import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createGitProcess } from "../../../../../../lib/git/index.ts";
import { resolveRepositories } from "../../../../../workspace-repositories/index.ts";
import { InvalidComparisonSelectionError, LocalGitComparisonError } from "../../../source-errors.ts";
import { createGitCommitLinkResolver } from "../index.ts";

const origin = "https://gitlab.example.test";
const projectPath = "team/nested/app";
const aliasProjectPath = "team/nested/extensions";
const fullSha = "0123456789abcdef0123456789abcdef01234567";

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "forge-commit-link-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspaceRoot = join(root, "workspace");
	const checkout = join(workspaceRoot, "app");
	const aliasTarget = join(workspaceRoot, "real/extensions");
	const aliasRepository = "plugins/extensions";
	const aliasPath = join(workspaceRoot, aliasRepository);
	const globalConfig = join(root, "gitconfig");
	await Promise.all([
		mkdir(checkout, { recursive: true }),
		mkdir(aliasTarget, { recursive: true }),
		mkdir(join(workspaceRoot, "plugins"), { recursive: true }),
	]);
	await writeFile(globalConfig, "");
	await symlink(aliasTarget, aliasPath, "dir");

	const git = createGitProcess({
		PATH: "/usr/bin:/bin",
		GIT_CONFIG_GLOBAL: globalConfig,
		GIT_CONFIG_NOSYSTEM: "1",
	});
	async function run(cwd: string, ...args: string[]) {
		const result = await git(cwd, args);
		assert.equal(result.code, 0, result.stderr.toString());
	}
	await run(checkout, "init", "-q");
	await run(checkout, "remote", "add", "origin", `git@gitlab.example.test:${projectPath}.git`);
	await run(aliasTarget, "init", "-q");
	await run(aliasTarget, "remote", "add", "origin", `git@gitlab.example.test:${aliasProjectPath}.git`);

	const repositories = await resolveRepositories(workspaceRoot, [{ path: "app" }, { path: aliasRepository }], git);
	const resolveLink = createGitCommitLinkResolver({ origin, workspaceRoot, repositories, git });
	return { aliasTarget, checkout, git, repositories, resolveLink, run, workspaceRoot };
}

test("resolves GitLab commit links with full/short SHAs, query/fragment and declared aliases", async (t) => {
	const f = await fixture(t);
	const signal = new AbortController().signal;

	assert.deepEqual(await f.resolveLink(`${origin}/${projectPath}/-/commit/${fullSha}`, signal), {
		kind: "git-commits",
		repository: "app",
		mode: "single",
		commit: fullSha,
	});
	assert.deepEqual(
		await f.resolveLink(
			`${origin}/${projectPath}/-/commit/${fullSha.slice(0, 8).toUpperCase()}?merge_request_iid=12#diff-1`,
			signal,
		),
		{
			kind: "git-commits",
			repository: "app",
			mode: "single",
			commit: fullSha.slice(0, 8),
		},
	);
	assert.deepEqual(await f.resolveLink(`${origin}/${aliasProjectPath}/-/commit/${fullSha}#note_1`, signal), {
		kind: "git-commits",
		repository: "plugins/extensions",
		mode: "single",
		commit: fullSha,
	});

	await f.run(f.checkout, "remote", "set-url", "origin", `${origin}/${projectPath}.git`);
	assert.deepEqual(await f.resolveLink(`${origin}/${projectPath}/-/commit/${fullSha}`, signal), {
		kind: "git-commits",
		repository: "app",
		mode: "single",
		commit: fullSha,
	});
});

test("rejects malformed, wrong-origin and non-commit links as invalid selections", async (t) => {
	const f = await fixture(t);
	const signal = new AbortController().signal;

	for (const bad of [
		`http://gitlab.example.test/${projectPath}/-/commit/${fullSha}`,
		`https://other.example/${projectPath}/-/commit/${fullSha}`,
		`https://GITLAB.EXAMPLE.TEST/${projectPath}/-/commit/${fullSha}`,
		`https://user@gitlab.example.test/${projectPath}/-/commit/${fullSha}`,
		`${origin}/${projectPath}/-/commit/${fullSha}/`,
		`${origin}/${projectPath}/-/commit/abc123`,
		`${origin}/${projectPath}/-/commit/not-a-hex-sha`,
		`${origin}/${projectPath}/-/merge_requests/42`,
		`${origin}/${projectPath}.git/-/commit/${fullSha}`,
		`${origin}/group/../${projectPath}/-/commit/${fullSha}`,
		`${origin}/single/-/commit/${fullSha}`,
		`${origin}/${projectPath}/-/commit/${fullSha} extra`,
		`${origin}/${projectPath}/-/commit/${fullSha}\n`,
	]) {
		await assert.rejects(f.resolveLink(bad, signal), InvalidComparisonSelectionError, bad);
	}
});

test("refuses unmatched and ambiguous declared repositories as unavailable comparisons", async (t) => {
	const f = await fixture(t);
	const signal = new AbortController().signal;

	await assert.rejects(f.resolveLink(`${origin}/team/other/-/commit/${fullSha}`, signal), LocalGitComparisonError);

	await f.run(f.aliasTarget, "remote", "set-url", "origin", `git@gitlab.example.test:${projectPath}.git`);
	await assert.rejects(f.resolveLink(`${origin}/${projectPath}/-/commit/${fullSha}`, signal), LocalGitComparisonError);
});
