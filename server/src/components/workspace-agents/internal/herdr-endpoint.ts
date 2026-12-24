import { isAbsolute } from "node:path";

export interface HerdrCoreConfig {
	readonly socket: string | undefined;
	readonly session: string | undefined;
	readonly xdgRuntimeDir: string | undefined;
	readonly stateDirectory: string;
}

function socketPath(path: string) {
	// Avoid platform-dependent truncation of sockaddr_un.sun_path.
	if (!isAbsolute(path) || /\p{Cc}/u.test(path) || !path.isWellFormed() || Buffer.byteLength(path) > 103) {
		throw new Error("Invalid Herdr socket path");
	}
	return path;
}

export async function resolveEndpoint(
	config: HerdrCoreConfig,
	uid: number | undefined,
	isDirectory: (path: string) => Promise<boolean>,
) {
	const { socket = "", session = "", xdgRuntimeDir, stateDirectory } = config;
	// Unlike session names, socket overrides are literal paths in herdr-core.
	if (socket) return socketPath(socket);
	const name = session.trim() || "default";
	if (name === "." || name === ".." || /[\p{Cc}/\\:*?"<>|]/u.test(session)) throw new Error("Invalid Herdr session");
	const file = `${name}.sock`;
	// Keep '..' for the OS to resolve after symlinks, as in the core's paths.
	if (xdgRuntimeDir) return socketPath(`${xdgRuntimeDir.replace(/\/$/, "")}/herdr-core/${file}`);
	if (uid !== undefined) {
		const runtime = `/run/user/${uid}`;
		if (await isDirectory(runtime)) return socketPath(`${runtime}/herdr-core/${file}`);
	}
	if (!stateDirectory) throw new Error("Missing Herdr state directory");
	return socketPath(`${stateDirectory.replace(/\/$/, "")}/herdr-core/${name}/${file}`);
}
