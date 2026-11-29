import { join } from "node:path";
import { type CurrentIssueWriteMode, loadCurrentIssue, writeCurrentIssue } from "./current-issue.ts";
import {
	type ConcernReloadResult,
	type ConfigurationLocations,
	type ConfigurationRead,
	type ConfigurationReloadResult,
	type ConfigurationSource,
	type CurrentIssueSelection,
	diagnostic,
	type Loaded,
	type ServerRegistration,
} from "./types.ts";
import { loadServerHubUrl, loadServers } from "./user-files.ts";

interface Observation<T> {
	readonly accepted: ConfigurationRead<T>;
	readonly stale: boolean;
}

interface Concern<T> {
	read(): ConfigurationRead<T>;
	observe(): Observation<T>;
	reload(): Promise<ConcernReloadResult>;
	accept(value: T): void;
}

function createConcern<T>(
	scope: ConfigurationSource["scope"],
	path: string,
	load: () => Promise<Loaded<T>>,
): Concern<T> {
	let observation: Observation<T> = Object.freeze({
		accepted: Object.freeze({
			available: false,
			source: Object.freeze({ scope, path, provenance: "file" }),
			diagnostic: "$: configuration has not been initialized",
		}),
		stale: true,
	});
	return {
		read: () => observation.accepted,
		observe: () => observation,
		accept(value) {
			observation = Object.freeze({
				accepted: Object.freeze({
					available: true as const,
					value,
					source: Object.freeze({ scope, path, provenance: "file" }),
				}),
				stale: false,
			});
		},
		async reload() {
			try {
				const loaded = await load();
				const source = Object.freeze({ scope, path, provenance: loaded.provenance });
				observation = Object.freeze({
					accepted: Object.freeze({ available: true as const, value: loaded.value, source }),
					stale: false,
				});
				return Object.freeze({ status: "accepted", source, retainedPriorValue: false });
			} catch (error) {
				const source = Object.freeze({ scope, path, provenance: "file" as const });
				const message = diagnostic(error);
				const accepted = observation.accepted;
				const retainedPriorValue = accepted.available;
				observation = Object.freeze({
					accepted: accepted.available ? accepted : Object.freeze({ available: false, source, diagnostic: message }),
					stale: true,
				});
				return Object.freeze({ status: "rejected", source, retainedPriorValue, diagnostic: message });
			}
		},
	};
}

export async function createConfiguration(deps: ConfigurationLocations) {
	const serverHubUrl = createConcern("user", join(deps.userConfigDirectory, "config.yaml"), () =>
		loadServerHubUrl(join(deps.userConfigDirectory, "config.yaml")),
	);
	const servers = createConcern<readonly ServerRegistration[]>(
		"user",
		join(deps.userConfigDirectory, "server-hub.yaml"),
		() => loadServers(join(deps.userConfigDirectory, "server-hub.yaml")),
	);
	const statePath = join(deps.guidanceDirectory, ".local", "state.json");
	const currentIssue = createConcern("workspace", statePath, () => loadCurrentIssue(statePath, deps.workspaceRoot));
	let tail: Promise<unknown> = Promise.resolve();
	function serial<T>(operation: () => Promise<T>): Promise<T> {
		const result = tail.then(operation);
		tail = result.catch(() => undefined);
		return result;
	}
	async function reload(): Promise<ConfigurationReloadResult> {
		return serial(async () => {
			const [hub, registrations, selection] = await Promise.all([
				serverHubUrl.reload(),
				servers.reload(),
				currentIssue.reload(),
			]);
			return Object.freeze({
				ok: hub.status === "accepted" && registrations.status === "accepted" && selection.status === "accepted",
				concerns: Object.freeze({ serverHubUrl: hub, servers: registrations, currentIssue: selection }),
			});
		});
	}
	await reload();
	function observeCurrentIssue(): CurrentIssueSelection {
		const { accepted, stale } = currentIssue.observe();
		return accepted.available
			? Object.freeze({ available: true, directory: accepted.value, stale })
			: Object.freeze({ available: false, stale: true });
	}
	function commitCurrentIssue(directory: string, mode: CurrentIssueWriteMode): Promise<CurrentIssueSelection> {
		return serial(async () => {
			currentIssue.accept(await writeCurrentIssue(statePath, deps.workspaceRoot, directory, mode));
			return observeCurrentIssue();
		});
	}
	return {
		readServerHubUrl: serverHubUrl.read,
		readServers: servers.read,
		readCurrentIssue: currentIssue.read,
		observeCurrentIssue,
		reload,
		writeCurrentIssue: (directory: string) => commitCurrentIssue(directory, "resolve-directory"),
		writeExactCurrentIssue: (directory: string) => commitCurrentIssue(directory, "exact-selection"),
	};
}
