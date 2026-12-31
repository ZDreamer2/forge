import { createTreeAnalyzer } from "../../../components/tree-analysis/index.ts";
import { createHttpApp } from "../../http.ts";

type HttpAppDeps = Parameters<typeof createHttpApp>[0];

export function createTestHttpApp(overrides: Partial<HttpAppDeps> = {}) {
	const requests: HttpAppDeps["analysis"] = {
		run: (work) => work(new AbortController().signal, (pending) => pending),
	};
	const inspectCurrentIssue: HttpAppDeps["inspectCurrentIssue"] = () => ({ status: "none", issue: null, stale: false });
	const readOutgoingCommits: HttpAppDeps["readOutgoingCommits"] = async () => ({
		observedAt: new Date(0).toISOString(),
		max: 0,
		repositories: [],
	});
	return createHttpApp({
		root: "/selected",
		name: "Selected",
		repositories: [],
		port: 43210,
		guidance: { workspace: [], codebases: {} },
		analysis: requests,
		fileRequests: requests,
		changesRequests: requests,
		catalogRequests: requests,
		issueDocumentRequests: requests,
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async () => {
			throw new Error("Unexpected comparison discovery");
		},
		submitGitLabMrReview: async () => ({
			status: "submitted",
			publishedInlineCount: 0,
			fallbackCount: 0,
			actionStatus: "none",
		}),
		listChunkPlans: async () => ({ status: "none", issue: null, stale: false, entries: [], defaultPlanPath: null }),
		readIssueDocuments: async () => ({ status: "none", issue: null, stale: false, documents: null }),
		listIssueChoices: async () => ({ status: "unavailable", plansDirectory: null, entries: [] }),
		selectCurrentIssue: async () => {
			throw new Error("Unexpected current issue write");
		},
		inspectCurrentIssue,
		readOutgoingCommits,
		readCrossWorkspaceAgents: async () => ({
			current: { status: "available", observedAt: new Date(0).toISOString(), coreId: "core", agents: [] },
			servers: null,
		}),
		sendWorkspaceAgentMessage: async ({ coreId, address }) => ({
			status: "accepted",
			coreId,
			address,
			tabName: "First",
		}),
		readWorkspaceAgents: async () => ({
			status: "available",
			observedAt: new Date(0).toISOString(),
			coreId: "core",
			agents: [],
		}),
		readWorkspaceSummaries: async (...args) => ({
			current: { currentIssue: inspectCurrentIssue(), outgoingCommits: await readOutgoingCommits(...args) },
			servers: null,
		}),
		inspectSelectedHub: () => ({
			source: { status: "unconfigured", url: null },
			servers: null,
			lastSuccessAt: null,
			error: null,
			stale: false,
		}),
		subscribeRemoteWindow: () => ({ ok: true, unsubscribe: () => {} }),
		navigateRemoteWindow: async () => ({ ok: true, delivered: false }),
		reloadConfiguration: async () => {
			throw new Error("Unexpected configuration reload");
		},
		...overrides,
	});
}
