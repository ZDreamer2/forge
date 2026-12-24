import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { HerdrCoreConfig } from "../components/workspace-agents/index.ts";

export interface Config {
	readonly root: string;
	readonly configPath: string;
	readonly guidanceDirectory: string;
	readonly userConfigDirectory: string;
	readonly herdrCore: HerdrCoreConfig;
	readonly port: number;
	readonly developer: string | undefined;
	readonly gitLabOrigin: string | undefined;
	readonly gitLabMr: Readonly<{ origin: string; token: string }> | undefined;
}

interface ConfigInput {
	workspace: string;
	cwd: string;
	env: Readonly<Record<string, string | undefined>>;
}

export async function loadConfig({ workspace, cwd, env }: ConfigInput): Promise<Readonly<Config>> {
	const guidance = env.ZD_AI_FORGE_WORKSPACE_GUIDE || "docs/forge/workspace";
	const selected = resolve(cwd, workspace);
	if (!(await stat(selected)).isDirectory()) {
		throw new Error("Workspace must be a directory");
	}
	const root = await realpath(selected);
	const configPath = join(resolve(root, guidance), "forge-workspace.yaml");
	if (!(await stat(configPath)).isFile()) {
		throw new Error("Workspace configuration must be a forge-workspace.yaml file in the selected guidance folder");
	}
	const dotenv = await readWorkspaceDotenv(join(root, ".env"));
	const value = env.ZD_AI_FORGE_PORT || dotenv.ZD_AI_FORGE_PORT || "";
	if (!/^[0-9]{1,5}$/.test(value) || Number(value) < 1024 || Number(value) > 65535) {
		throw new Error("ZD_AI_FORGE_PORT must be an ASCII decimal TCP port from 1024 through 65535");
	}
	const home = env.HOME || homedir();
	const xdg = env.XDG_CONFIG_HOME;
	const userConfigDirectory = join(xdg && isAbsolute(xdg) ? xdg : join(home, ".config"), "zd-forge");
	const state = env.XDG_STATE_HOME;
	const stateDirectory = state || join(home, ".local", "state");
	const developer = env.BC_AI_AGENT_DEV_NAME || dotenv.BC_AI_AGENT_DEV_NAME;
	const gitLabOrigin = gitLabOriginSetting(env.ZD_AI_FORGE_GITLAB_ORIGIN ?? dotenv.ZD_AI_FORGE_GITLAB_ORIGIN);
	return Object.freeze({
		root,
		configPath,
		guidanceDirectory: dirname(configPath),
		userConfigDirectory,
		herdrCore: Object.freeze({
			socket: env.HC_SOCKET,
			session: env.HC_SESSION,
			xdgRuntimeDir: env.XDG_RUNTIME_DIR,
			stateDirectory,
		}),
		port: Number(value),
		developer: developerFolder(developer),
		gitLabOrigin,
		gitLabMr: gitLabMrSettings(gitLabOrigin, env.GITLAB_TOKEN ?? dotenv.GITLAB_TOKEN),
	});
}

function gitLabOriginSetting(origin: string | undefined): string | undefined {
	if (!origin) return undefined;
	// Validate the original spelling before URL normalizes path segments or separators.
	if (!/^https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::[0-9]+)?\/?$/i.test(origin)) return undefined;
	const url = URL.parse(origin);
	return url && url.port !== "0" ? url.origin : undefined;
}

function gitLabMrSettings(origin: string | undefined, token: string | undefined): Config["gitLabMr"] {
	if (!origin || !token || !/^[!-~]+$/.test(token)) return undefined;
	return Object.freeze({ origin, token });
}

function developerFolder(value: string | undefined): string | undefined {
	// Keep the literal folder setting aligned with Forge's server setup assessment.
	if (!value || value !== value.trim() || value === "." || value === "..") return undefined;
	if (["/", "\\", "\0", "\r", "\n"].some((character) => value.includes(character))) return undefined;
	return value;
}

async function readWorkspaceDotenv(path: string) {
	const settings: Partial<
		Record<"ZD_AI_FORGE_PORT" | "BC_AI_AGENT_DEV_NAME" | "ZD_AI_FORGE_GITLAB_ORIGIN" | "GITLAB_TOKEN", string>
	> = {};
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(path));
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return settings;
		throw new Error("Cannot read the workspace .env file as UTF-8");
	}
	// Match the workspace's narrow dotenv syntax: no interpolation, escapes,
	// inline comments or multiline values; the last assignment wins.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Python splitlines recognizes these separators.
	for (const raw of text.split(/\r\n|[\n\r\v\f\x1c-\x1e\u0085\u2028\u2029]/)) {
		let line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("export ")) line = line.slice(7).trimStart();
		const separator = line.indexOf("=");
		if (separator < 0) continue;
		const name = line.slice(0, separator).trim();
		if (
			name !== "ZD_AI_FORGE_PORT" &&
			name !== "BC_AI_AGENT_DEV_NAME" &&
			name !== "ZD_AI_FORGE_GITLAB_ORIGIN" &&
			name !== "GITLAB_TOKEN"
		)
			continue;
		let value = line.slice(separator + 1).trim();
		if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
			value = value.slice(1, -1);
		}
		settings[name] = value;
	}
	return settings;
}
