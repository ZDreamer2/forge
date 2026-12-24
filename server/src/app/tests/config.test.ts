import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { loadConfig } from "../config.ts";

async function fixture(t: TestContext) {
	const directory = await mkdtemp(join(tmpdir(), "forge-config-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const root = join(directory, "selected");
	await mkdir(join(root, "docs/forge/workspace"), { recursive: true });
	await writeFile(join(root, "docs/forge/workspace/forge-workspace.yaml"), "export default {};");
	return { directory, root, cwd: directory, workspace: "selected", env: { ZD_AI_FORGE_PORT: "43210" } };
}

test("resolves selected workspace from invocation CWD, canonicalizes it and freezes configuration", async (t) => {
	const input = await fixture(t);
	await symlink(input.root, join(input.directory, "alias"), "dir");
	await writeFile(join(input.directory, ".env"), "ZD_AI_FORGE_PORT=invalid");
	await writeFile(
		join(input.root, ".env"),
		"ZD_AI_FORGE_PORT=12345\nHC_SOCKET=/socket\nHC_SESSION=local\nXDG_RUNTIME_DIR=/run\nXDG_STATE_HOME=/state\n",
	);
	const config = await loadConfig({ ...input, workspace: "alias", env: {} });
	assert.deepEqual(config, {
		root: await realpath(input.root),
		configPath: join(await realpath(input.root), "docs/forge/workspace/forge-workspace.yaml"),
		guidanceDirectory: join(await realpath(input.root), "docs/forge/workspace"),
		userConfigDirectory: join(homedir(), ".config/zd-forge"),
		herdrCore: {
			socket: undefined,
			session: undefined,
			xdgRuntimeDir: undefined,
			stateDirectory: join(homedir(), ".local/state"),
		},
		port: 12345,
		developer: undefined,
		gitLabOrigin: undefined,
		gitLabMr: undefined,
	});
	assert.equal(Object.isFrozen(config), true);
	assert.equal(Object.isFrozen(config.herdrCore), true);
});

test("GitLab settings use workspace dotenv and process values take precedence individually", async (t) => {
	const input = await fixture(t);
	assert.equal((await loadConfig(input)).gitLabOrigin, undefined);
	assert.equal((await loadConfig(input)).gitLabMr, undefined);
	await writeFile(join(input.directory, ".env"), "ZD_AI_FORGE_GITLAB_ORIGIN=https://other.example\nGITLAB_TOKEN=other");
	await writeFile(
		join(input.root, ".env"),
		"ZD_AI_FORGE_GITLAB_ORIGIN='https://GitLab.example:8443/'\nGITLAB_TOKEN=file-token",
	);
	const config = await loadConfig(input);
	assert.equal(config.gitLabOrigin, "https://gitlab.example:8443");
	assert.deepEqual(config.gitLabMr, { origin: "https://gitlab.example:8443", token: "file-token" });
	assert.equal(Object.isFrozen(config.gitLabMr), true);
	assert.deepEqual((await loadConfig({ ...input, env: { ...input.env, GITLAB_TOKEN: "process-token" } })).gitLabMr, {
		origin: "https://gitlab.example:8443",
		token: "process-token",
	});
	assert.deepEqual(
		(await loadConfig({ ...input, env: { ...input.env, ZD_AI_FORGE_GITLAB_ORIGIN: "https://another.example" } }))
			.gitLabMr,
		{ origin: "https://another.example", token: "file-token" },
	);
});

test("missing or invalid GitLab settings leave normal workspace startup configuration usable", async (t) => {
	const input = await fixture(t);
	for (const origin of [
		"be.invalid",
		"http://gitlab.example",
		"https://gitlab.example/path",
		"https://gitlab.example/path/..",
		"https://gitlab.example?query",
		"https://gitlab.example/#",
		"https://user:secret@gitlab.example",
		"https://@gitlab.example",
		"https://gitlab.example\\",
		"https://gitlab.example:0",
		"https://gitlab.example:99999",
		"https://gitlab.example\n",
	]) {
		const config = await loadConfig({
			...input,
			env: { ...input.env, ZD_AI_FORGE_GITLAB_ORIGIN: origin, GITLAB_TOKEN: "token" },
		});
		assert.equal(config.gitLabOrigin, undefined, origin);
		assert.equal(config.gitLabMr, undefined, origin);
		assert.equal(config.port, 43210);
		assert.equal(config.root, input.root);
	}
	for (const token of [undefined, "", "token\nsecret", "trailing-space "]) {
		const config = await loadConfig({
			...input,
			env: { ...input.env, ZD_AI_FORGE_GITLAB_ORIGIN: "https://gitlab.example", GITLAB_TOKEN: token },
		});
		assert.equal(config.gitLabOrigin, "https://gitlab.example");
		assert.equal(config.gitLabMr, undefined);
		assert.equal(config.port, 43210);
	}
});

test("developer identity uses the selected workspace dotenv and honors nonempty process precedence", async (t) => {
	const input = await fixture(t);
	await writeFile(join(input.directory, ".env"), "BC_AI_AGENT_DEV_NAME=wrong-workspace");
	assert.equal((await loadConfig(input)).developer, undefined);
	await writeFile(join(input.root, ".env"), "BC_AI_AGENT_DEV_NAME=old\nexport BC_AI_AGENT_DEV_NAME='Dev Name'\n");
	assert.equal((await loadConfig(input)).developer, "Dev Name");
	assert.equal((await loadConfig({ ...input, env: { ...input.env, BC_AI_AGENT_DEV_NAME: "" } })).developer, "Dev Name");
	assert.equal(
		(await loadConfig({ ...input, env: { ...input.env, BC_AI_AGENT_DEV_NAME: "Process" } })).developer,
		"Process",
	);
	for (const developer of [".", "..", "with/slash", "with\\backslash", "inner\0null", "in\rner", "in\nner", "pad "]) {
		const config = await loadConfig({ ...input, env: { ...input.env, BC_AI_AGENT_DEV_NAME: developer } });
		assert.equal(config.developer, undefined, developer);
		assert.equal(config.port, 43210);
	}
});

test("selects default, relative and external absolute guidance using only process configuration", async (t) => {
	const input = await fixture(t);
	await writeFile(join(input.root, ".env"), "ZD_AI_FORGE_WORKSPACE_GUIDE=ignored\nZD_AI_FORGE_PORT=12345");
	assert.equal(
		(await loadConfig({ ...input, env: {} })).configPath,
		join(input.root, "docs/forge/workspace/forge-workspace.yaml"),
	);
	assert.equal(
		(await loadConfig({ ...input, env: { ZD_AI_FORGE_WORKSPACE_GUIDE: "" } })).configPath,
		join(input.root, "docs/forge/workspace/forge-workspace.yaml"),
	);
	for (const guidance of ["custom", join(input.directory, "external")]) {
		const folder = join(input.root, guidance);
		const expected = guidance.startsWith("/") ? guidance : folder;
		await mkdir(expected);
		await writeFile(join(expected, "forge-workspace.yaml"), "export default {};");
		const config = await loadConfig({ ...input, env: { ZD_AI_FORGE_WORKSPACE_GUIDE: guidance } });
		assert.equal(config.configPath, join(expected, "forge-workspace.yaml"));
		assert.equal(config.guidanceDirectory, expected);
	}
});

test("invalid explicit guidance refuses startup without default fallback or ancestor search", async (t) => {
	const input = await fixture(t);
	await assert.rejects(loadConfig({ ...input, env: { ...input.env, ZD_AI_FORGE_WORKSPACE_GUIDE: "missing" } }));
	await mkdir(join(input.root, "child"));
	await assert.rejects(loadConfig({ ...input, workspace: "selected/child" }));
	await rm(join(input.root, "docs/forge/workspace/forge-workspace.yaml"));
	await assert.rejects(loadConfig(input));
	await mkdir(join(input.root, "docs/forge/workspace/forge-workspace.yaml"));
	await assert.rejects(loadConfig(input), /forge-workspace.yaml file/);
});

test("workspace must exist and be a directory", async (t) => {
	const input = await fixture(t);
	await assert.rejects(loadConfig({ ...input, workspace: "absent" }));
	await writeFile(join(input.directory, "file"), "content");
	await assert.rejects(loadConfig({ ...input, workspace: "file" }), /directory/);
});

test("process port takes precedence and empty process values fall back to dotenv", async (t) => {
	const input = await fixture(t);
	await writeFile(join(input.root, ".env"), "ZD_AI_FORGE_PORT=12345");
	assert.equal((await loadConfig(input)).port, 43210);
	assert.equal((await loadConfig({ ...input, env: { ZD_AI_FORGE_PORT: "" } })).port, 12345);
	await assert.rejects(loadConfig({ ...input, env: { ZD_AI_FORGE_PORT: "invalid" } }), /ZD_AI_FORGE_PORT/);
	await writeFile(join(input.root, ".env"), "ZD_AI_FORGE_PORT=");
	await assert.rejects(loadConfig({ ...input, env: {} }), /ZD_AI_FORGE_PORT/);
	await rm(join(input.root, ".env"));
	assert.equal((await loadConfig(input)).port, 43210);
	await assert.rejects(loadConfig({ ...input, env: {} }), /ZD_AI_FORGE_PORT/);
});

test("port accepts only up to five ASCII decimal digits in the configured range", async (t) => {
	const input = await fixture(t);
	for (const value of ["1024", "65535", "01024"]) {
		assert.equal((await loadConfig({ ...input, env: { ZD_AI_FORGE_PORT: value } })).port, Number(value));
	}
	for (const value of [
		"0",
		"1023",
		"65536",
		"001024",
		" 1024",
		"1024 ",
		"+1024",
		"1e4",
		"1.024",
		"١٠٢٤",
		"１０２４",
		"1024\n",
	]) {
		await assert.rejects(loadConfig({ ...input, env: { ZD_AI_FORGE_PORT: value } }), /ZD_AI_FORGE_PORT/);
	}
});

test("dotenv supports narrow quoting/export/whitespace syntax and last assignment wins", async (t) => {
	const input = await fixture(t);
	await writeFile(
		join(input.root, ".env"),
		"# whole line comment\nmalformed\n=ignored\nZD_AI_FORGE_PORT=invalid\n  export ZD_AI_FORGE_PORT = '12345' \nUNRELATED=secret\n",
	);
	assert.equal((await loadConfig({ ...input, env: {} })).port, 12345);
	await writeFile(join(input.root, ".env"), 'export ZD_AI_FORGE_PORT="23456"\n');
	assert.equal((await loadConfig({ ...input, env: {} })).port, 23456);
	// biome-ignore lint/suspicious/noTemplateCurlyInString: Literal dotenv interpolation must remain unexpanded.
	for (const value of ["12345 # inline", '"12345', "${PORT}", "123\\45", '"123\n45"']) {
		await writeFile(join(input.root, ".env"), `ZD_AI_FORGE_PORT=${value}`);
		await assert.rejects(loadConfig({ ...input, env: {} }), /ZD_AI_FORGE_PORT/);
	}
});

test("existing unreadable and invalid UTF-8 dotenv files fail even with a process port, without exposing content", async (t) => {
	const input = await fixture(t);
	await mkdir(join(input.root, ".env"));
	await assert.rejects(loadConfig(input), { message: "Cannot read the workspace .env file as UTF-8" });
	await rm(join(input.root, ".env"), { recursive: true });
	await writeFile(join(input.root, ".env"), Buffer.from([0xff, 0xfe]));
	await assert.rejects(loadConfig(input), { message: "Cannot read the workspace .env file as UTF-8" });
});

test("personal configuration uses absolute XDG or supplied home without creating files", async (t) => {
	const input = await fixture(t);
	const home = join(input.directory, "home");
	const env = { ...input.env, HOME: home, HC_SOCKET: "/socket", HC_SESSION: "dev", XDG_RUNTIME_DIR: "/runtime" };
	const state = join(input.directory, "state");
	for (const [xdg, xdgState, expected, stateDirectory] of [
		[join(input.directory, "xdg"), state, join(input.directory, "xdg/zd-forge"), state],
		["", "", join(home, ".config/zd-forge"), join(home, ".local/state")],
		["relative", "relative", join(home, ".config/zd-forge"), "relative"],
	] as const) {
		const config = await loadConfig({ ...input, env: { ...env, XDG_CONFIG_HOME: xdg, XDG_STATE_HOME: xdgState } });
		assert.equal(config.userConfigDirectory, expected);
		assert.deepEqual(config.herdrCore, {
			socket: "/socket",
			session: "dev",
			xdgRuntimeDir: "/runtime",
			stateDirectory,
		});
		if (stateDirectory === state) await assert.rejects(realpath(stateDirectory), { code: "ENOENT" });
		await assert.rejects(realpath(expected), { code: "ENOENT" });
	}
});
