import { basename } from "node:path";
import { createChunkPlans } from "../components/chunk-plans/index.ts";
import { createChunkPlanComparison, createWorkingComparison } from "../components/comparison/index.ts";
import { createConfiguration } from "../components/configuration/index.ts";
import { resolveCurrentIssue } from "../components/current-issue/index.ts";
import { loadGuideExtensions } from "../components/guide-extensions/index.ts";
import { resolveWorkspaceGuidance } from "../components/http-api/index.ts";
import { createSelectedHub, createServerHub, type SelectedHubSource } from "../components/server-hub/index.ts";
import { AnalysisHandlerError, createTreeAnalyzer } from "../components/tree-analysis/index.ts";
import { loadWorkspaceConfig, rootedCodebases } from "../components/workspace-config/index.ts";
import { resolveRepositories } from "../components/workspace-repositories/index.ts";
import { createGitProcess } from "../lib/git/index.ts";
import { createAnalysis } from "./analysis.ts";
import { createCollection } from "./collection.ts";
import { createComparisonSelector } from "./comparison-selection.ts";
import { loadConfig } from "./config.ts";
import { createFileRequests } from "./file-requests.ts";
import { createHttpApp } from "./http.ts";
import { createListener } from "./listener.ts";
import { createRequestRuns } from "./request-runs.ts";

type Options = {
	workspace: string;
	serverHub?: boolean;
	cwd: string;
	env: Readonly<Record<string, string | undefined>>;
};

export async function start(options: Options) {
	const config = await loadConfig(options);
	const configuration = await createConfiguration({
		workspaceRoot: config.root,
		userConfigDirectory: config.userConfigDirectory,
		guidanceDirectory: config.guidanceDirectory,
	});
	for (const concern of [
		configuration.readServerHubUrl(),
		configuration.readServers(),
		configuration.readCurrentIssue(),
	]) {
		if (!concern.available) {
			const diagnostic = `${concern.source.path}: ${concern.diagnostic}`.replace(/\p{Cc}/gu, " ").slice(0, 1600);
			console.error(`Forge configuration unavailable: ${diagnostic}`);
		}
	}
	const workspaceConfig = await loadWorkspaceConfig(config.configPath);
	const codebases = rootedCodebases(workspaceConfig);
	const name = workspaceConfig.displayName ?? (basename(config.root) || config.root);
	const guidance = resolveWorkspaceGuidance(config.root, name, workspaceConfig);
	const git = createGitProcess(options.env);
	const repositories = await resolveRepositories(config.root, workspaceConfig.repositories, git);
	const snapshot = Object.freeze({ root: config.root, name, workspaceConfig, repositories, guidance });
	const selectComparison = createComparisonSelector({
		repositories,
		createChunkPlan: ({ planPath }) =>
			createChunkPlanComparison({ root: config.root, repositories, codebases, planPath }),
		workingChanges: createWorkingComparison({ root: config.root, repositories, codebases, git }),
	});
	const extensions = await loadGuideExtensions(workspaceConfig);
	for (const registration of extensions) {
		if (registration.error) {
			const diagnostic = registration.error
				.diagnostic()
				.replace(/\p{Cc}/gu, " ")
				.slice(0, 1600);
			console.error(`Forge analysis handler unavailable (${registration.id}): ${diagnostic}`);
		}
	}
	const analyzer = createTreeAnalyzer({ config: workspaceConfig, extensions });
	const analysis = createAnalysis();
	const fileRequests = createFileRequests();
	const chunkPlans = createChunkPlans({ root: config.root, repositories });
	const catalogRequests = createRequestRuns({ operation: "ChunkPlan catalog" });
	const changesRequests = createRequestRuns({ operation: "Workspace changes" });
	const collection = createCollection({ collect: (signal, selection) => selectComparison(selection).discover(signal) });
	const registrations = configuration.readServers();
	const hub = options.serverHub
		? createServerHub({
				servers: registrations.available ? registrations.value : null,
				reportError: (message) => console.error(`Forge server hub failed: ${message}`),
			})
		: undefined;
	function selectedSource(): SelectedHubSource {
		const accepted = configuration.readServerHubUrl();
		if (!accepted.available)
			return {
				status: "configuration-unavailable",
				error: "Server hub URL configuration is unavailable; repair configuration and reload",
			};
		return accepted.value === undefined ? { status: "unconfigured" } : { status: "selected", url: accepted.value };
	}
	const selectedHub = createSelectedHub({ source: selectedSource() });
	let reloadTail: Promise<unknown> = Promise.resolve();
	function reloadConfiguration() {
		// Storage serialization alone cannot order application of the accepted snapshot.
		const result = reloadTail.then(async () => {
			const reloaded = await configuration.reload();
			const accepted = configuration.readServers();
			await Promise.all([
				hub?.replaceServers(accepted.available ? accepted.value : null),
				selectedHub.replaceSource(selectedSource()),
			]);
			return reloaded;
		});
		reloadTail = result.catch(() => undefined);
		return result;
	}
	let listener: Awaited<ReturnType<typeof createListener>> | undefined;
	try {
		const app = createHttpApp({
			...snapshot,
			reloadConfiguration,
			catalogRequests,
			listChunkPlans: (signal, context) => chunkPlans.list(context, signal),
			inspectCurrentIssue: () => resolveCurrentIssue(config.root, configuration.observeCurrentIssue()),
			inspectSelectedHub: selectedHub.inspect,
			...(hub ? { serverHub: { inspectServerHub: hub.inspect } } : {}),
			discoverComparison: collection.collect,
			changesRequests,
			analysis,
			fileRequests,
			analyze: analyzer.analyze,
			port: config.port,
			reportError: (error) => {
				const causes: string[] = [];
				let current: unknown = error;
				while (current instanceof Error && causes.length < 3) {
					causes.push(
						current instanceof AnalysisHandlerError ? `${current.message}: ${current.diagnostic()}` : current.message,
					);
					current = current.cause;
				}
				const message = causes
					.join(": ")
					.replace(/\p{Cc}/gu, " ")
					.slice(0, 1600);
				console.error(`Forge workspace request failed: ${message}`);
			},
		});
		listener = await createListener({ fetch: app.fetch, port: config.port });
		hub?.start();
		selectedHub.start();
		let disposal: Promise<void> | undefined;
		function close(): Promise<void> {
			if (disposal === undefined) {
				process.off("SIGINT", terminate);
				process.off("SIGTERM", terminate);
				disposal = Promise.all([
					analysis.close(),
					fileRequests.close(),
					changesRequests.close(),
					catalogRequests.close(),
					collection.close(),
					listener?.close(),
					hub?.close(),
					selectedHub.close(),
				]).then(() => {});
			}
			return disposal;
		}
		function terminate() {
			void close().catch(() => {
				console.error("Forge shutdown failed");
				process.exitCode = 1;
			});
		}
		process.on("SIGINT", terminate);
		process.on("SIGTERM", terminate);
		return { address: listener.address, close, snapshot };
	} catch (error) {
		await Promise.allSettled([
			analysis.close(),
			fileRequests.close(),
			changesRequests.close(),
			catalogRequests.close(),
			collection.close(),
			listener?.close(),
			hub?.close(),
			selectedHub.close(),
		]);
		throw error;
	}
}
