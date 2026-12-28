import { basename } from "node:path";
import { createChunkPlans } from "../components/chunk-plans/index.ts";
import {
	createChunkPlanComparison,
	createGitCommitLinkResolver,
	createGitCommitsComparisonFactory,
	createGitLabMrAcquisition,
	createGitLabMrComparisonFactory,
	createWorkingComparison,
	type DiscoveredComparison,
	GitLabMrError,
	LocalGitComparisonError,
} from "../components/comparison/index.ts";
import { CurrentIssueTargetChangedError, createConfiguration } from "../components/configuration/index.ts";
import { createIssueChoices, resolveCurrentIssue } from "../components/current-issue/index.ts";
import { loadGuideExtensions } from "../components/guide-extensions/index.ts";
import { type CurrentIssueRouteDeps, resolveWorkspaceGuidance } from "../components/http-api/index.ts";
import { createIssueDocuments } from "../components/issue-documents/index.ts";
import { createRemoteWindow } from "../components/remote-window/index.ts";
import { createSelectedHub, createServerHub, type SelectedHubSource } from "../components/server-hub/index.ts";
import { AnalysisHandlerError, createTreeAnalyzer } from "../components/tree-analysis/index.ts";
import { createCrossWorkspaceAgents, createWorkspaceAgents } from "../components/workspace-agents/index.ts";
import { loadWorkspaceConfig, rootedCodebases } from "../components/workspace-config/index.ts";
import { resolveRepositories } from "../components/workspace-repositories/index.ts";
import { createWorkspaceSummaries, createWorkspaceSummary } from "../components/workspace-summary/index.ts";
import { createGitProcess, createLocalRevisions, createRevisionStore } from "../lib/git/index.ts";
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
	const resolveGitCommitLink =
		config.gitLabOrigin !== undefined
			? createGitCommitLinkResolver({
					origin: config.gitLabOrigin,
					workspaceRoot: config.root,
					repositories,
					git,
				})
			: undefined;
	const acquisition =
		config.gitLabMr &&
		createGitLabMrAcquisition({
			...config.gitLabMr,
			workspaceRoot: config.root,
			repositories,
			git,
			revisionStore: createRevisionStore({ git }),
		});
	const gitLabComparison =
		acquisition &&
		createGitLabMrComparisonFactory({ acquisition, workspaceRoot: config.root, repositories, codebases });
	const selectComparison = createComparisonSelector({
		repositories,
		createGitCommits: createGitCommitsComparisonFactory({
			git,
			localRevisions: createLocalRevisions({ git }),
			workspaceRoot: config.root,
			repositories,
			codebases,
		}),
		createGitLabMr:
			gitLabComparison && (({ repository, iid }) => gitLabComparison({ repositoryPath: repository.path, iid })),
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
	const issueDocuments = createIssueDocuments({ root: config.root, repositories });
	const workspaceSummary = createWorkspaceSummary({ root: config.root, repositories, git });
	const issueChoices = createIssueChoices({ root: config.root, developer: config.developer });
	const issueChoiceRequests = createRequestRuns({ operation: "Issue choices" });
	const issueWrites = new Set<Promise<unknown>>();
	let acceptingIssueWrites = true;
	const selectCurrentIssue: CurrentIssueRouteDeps["selectCurrentIssue"] = async ({ forgeDirectory }, clientSignal) => {
		const eligible = await issueChoiceRequests.run(
			(signal, own) => own(issueChoices.canSelect(forgeDirectory, signal)),
			clientSignal,
		);
		if (!eligible) return null;
		clientSignal.throwIfAborted();
		if (!acceptingIssueWrites) throw new Error("Forge is shutting down");
		// Admission hands persistence to the configuration owner even if the HTTP client disconnects.
		const write = configuration.writeExactCurrentIssue(forgeDirectory);
		issueWrites.add(write);
		try {
			return resolveCurrentIssue(config.root, await write);
		} catch (error) {
			if (error instanceof CurrentIssueTargetChangedError) return null;
			throw error;
		} finally {
			issueWrites.delete(write);
		}
	};
	async function closeIssueChoices() {
		acceptingIssueWrites = false;
		await Promise.all([issueChoiceRequests.close(), Promise.allSettled(issueWrites)]);
	}
	const issueDocumentRequests = createRequestRuns({ operation: "Issue documents" });
	const catalogRequests = createRequestRuns({ operation: "ChunkPlan catalog" });
	const changesRequests = createRequestRuns({ operation: "Workspace changes" });
	const gitLabLinkRequests = createRequestRuns({ operation: "GitLab link resolution" });
	const collection = createCollection<DiscoveredComparison>({
		collect: (signal, selection, previous, invalidatePrevious) =>
			selectComparison(selection).discover(signal, previous, invalidatePrevious),
		retire: (discovery) => discovery.retire?.(),
	});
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
	const inspectCurrentIssue = () => resolveCurrentIssue(config.root, configuration.observeCurrentIssue());
	const peerTargets = {
		selfUrl: `http://127.0.0.1:${config.port}/`,
		inspectTargets: () => selectedHub.inspect().servers,
	};
	const workspaceSummaries = createWorkspaceSummaries({
		...peerTargets,
		inspectCurrentIssue,
		readOutgoingCommits: workspaceSummary.readOutgoingCommits,
	});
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
	const workspaceAgents = createWorkspaceAgents({ root: config.root, herdrCore: config.herdrCore });
	const crossWorkspaceAgents = createCrossWorkspaceAgents({
		...peerTargets,
		readWorkspaceAgents: workspaceAgents.readWorkspaceAgents,
	});
	const remoteWindow = createRemoteWindow({
		selfUrl: peerTargets.selfUrl,
		inspectTargets: () => hub?.inspect()?.servers ?? selectedHub.inspect().servers,
	});
	let listener: Awaited<ReturnType<typeof createListener>> | undefined;
	try {
		const app = createHttpApp({
			...snapshot,
			reloadConfiguration,
			catalogRequests,
			issueDocumentRequests,
			readIssueDocuments: (signal, context) => issueDocuments.read(context, signal),
			listChunkPlans: (signal, context) => chunkPlans.list(context, signal),
			inspectCurrentIssue,
			readWorkspaceAgents: workspaceAgents.readWorkspaceAgents,
			readCrossWorkspaceAgents: crossWorkspaceAgents.readCrossWorkspaceAgents,
			sendWorkspaceAgentMessage: workspaceAgents.sendWorkspaceAgentMessage,
			readWorkspaceSummaries: workspaceSummaries.readWorkspaceSummaries,
			readOutgoingCommits: workspaceSummary.readOutgoingCommits,
			listIssueChoices: (clientSignal) =>
				issueChoiceRequests.run((signal, own) => own(issueChoices.list(signal)), clientSignal),
			selectCurrentIssue,
			inspectSelectedHub: selectedHub.inspect,
			subscribeRemoteWindow: remoteWindow.subscribe,
			navigateRemoteWindow: remoteWindow.navigate,
			...(hub ? { serverHub: { inspectServerHub: hub.inspect } } : {}),
			discoverComparison: collection.collect,
			resolveGitLabMr:
				acquisition &&
				((url, clientSignal) =>
					gitLabLinkRequests.run(
						(signal, own) => own(acquisition.resolveLink(url, signal)),
						clientSignal,
						new GitLabMrError("GitLab merge request link resolution timed out"),
					)),
			resolveGitCommit:
				resolveGitCommitLink &&
				((url, clientSignal) =>
					gitLabLinkRequests.run(
						(signal, own) => own(resolveGitCommitLink(url, signal)),
						clientSignal,
						new LocalGitComparisonError("GitLab commit link resolution timed out"),
					)),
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
					closeIssueChoices(),
					analysis.close(),
					fileRequests.close(),
					changesRequests.close(),
					gitLabLinkRequests.close(),
					catalogRequests.close(),
					issueDocumentRequests.close(),
					crossWorkspaceAgents.close(),
					workspaceAgents.close(),
					workspaceSummaries.close(),
					workspaceSummary.close(),
					remoteWindow.close(),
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
			closeIssueChoices(),
			analysis.close(),
			fileRequests.close(),
			changesRequests.close(),
			gitLabLinkRequests.close(),
			catalogRequests.close(),
			issueDocumentRequests.close(),
			crossWorkspaceAgents.close(),
			workspaceAgents.close(),
			workspaceSummaries.close(),
			workspaceSummary.close(),
			remoteWindow.close(),
			collection.close(),
			listener?.close(),
			hub?.close(),
			selectedHub.close(),
		]);
		throw error;
	}
}
