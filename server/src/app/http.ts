import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import {
	apiError,
	createChunkPlanRoutes,
	createConfigurationRoutes,
	createCurrentIssueRoutes,
	createGitLabMrReviewRoutes,
	createIssueDocumentRoutes,
	createRemoteWindowRoutes,
	createSelectedHubRoutes,
	createServerHubRoutes,
	createWorkspaceAgentsRoutes,
	createWorkspaceRoutes,
	createWorkspaceSummaryRoutes,
} from "../components/http-api/index.ts";
import { AnalysisHandlerError } from "../components/tree-analysis/index.ts";
import { createUiAssetRoutes } from "../components/ui-assets/index.ts";
import { AccessRejectedError, createRequestGuard } from "../lib/loopback-access/index.ts";

type Deps = import("../components/http-api/index.ts").ChunkPlanRouteDeps &
	import("../components/http-api/index.ts").IssueDocumentRouteDeps &
	import("../components/http-api/index.ts").WorkspaceRouteDeps &
	import("../components/http-api/index.ts").GitLabMrReviewRouteDeps &
	import("../components/http-api/index.ts").WorkspaceAgentsRouteDeps &
	import("../components/http-api/index.ts").WorkspaceSummaryRouteDeps &
	import("../components/http-api/index.ts").ConfigurationRouteDeps &
	import("../components/http-api/index.ts").CurrentIssueRouteDeps &
	import("../components/http-api/index.ts").SelectedHubRouteDeps &
	import("../components/http-api/index.ts").RemoteWindowRouteDeps & {
		port: number;
		serverHub?: import("../components/http-api/index.ts").ServerHubRouteDeps;
		uiDirectory?: string;
		prototypeDirectory?: string;
		reportError?: (error: Error) => void;
	};

export function createHttpApp({
	guidance,
	root,
	name,
	repositories,
	port,
	discoverComparison,
	resolveGitLabMr,
	submitGitLabMrReview,
	resolveGitCommit,
	changesRequests,
	analysis,
	analyze,
	fileRequests,
	reloadConfiguration,
	listChunkPlans,
	catalogRequests,
	readIssueDocuments,
	issueDocumentRequests,
	inspectCurrentIssue,
	readOutgoingCommits,
	readWorkspaceAgents,
	sendWorkspaceAgentMessage,
	readCrossWorkspaceAgents,
	readWorkspaceSummaries,
	listIssueChoices,
	selectCurrentIssue,
	inspectSelectedHub,
	subscribeRemoteWindow,
	navigateRemoteWindow,
	serverHub,
	reportError,
	uiDirectory = fileURLToPath(new URL("../../../ui/", import.meta.url)),
	// Compiled checkout runs serve the live source prototype, not a build-time copy.
	prototypeDirectory = fileURLToPath(
		new URL(import.meta.url.endsWith(".ts") ? "../../../ui/prototype/" : "../../../../ui/prototype/", import.meta.url),
	),
}: Deps) {
	const app = new Hono();
	app.onError((error, context) => {
		if (error instanceof HTTPException) return error.getResponse();
		if (error instanceof AccessRejectedError) return context.json(apiError("forbidden"), 403);
		reportError?.(error);
		return context.json(
			apiError("internal_error", error instanceof AnalysisHandlerError ? error.handler.id : undefined),
			500,
		);
	});
	app.use("*", createRequestGuard({ port }));
	app.route("/", createUiAssetRoutes({ directory: uiDirectory, prototypeDirectory }));
	app.route("/api", createConfigurationRoutes({ reloadConfiguration }));
	app.route("/api", createCurrentIssueRoutes({ inspectCurrentIssue, listIssueChoices, selectCurrentIssue }));
	app.route("/api", createChunkPlanRoutes({ listChunkPlans, catalogRequests, inspectCurrentIssue }));
	app.route("/api", createIssueDocumentRoutes({ readIssueDocuments, issueDocumentRequests, inspectCurrentIssue }));
	app.route(
		"/api",
		createWorkspaceAgentsRoutes({ readWorkspaceAgents, readCrossWorkspaceAgents, sendWorkspaceAgentMessage }),
	);
	app.route("/api", createWorkspaceSummaryRoutes({ inspectCurrentIssue, readOutgoingCommits, readWorkspaceSummaries }));
	app.route("/api", createSelectedHubRoutes({ inspectSelectedHub }));
	app.route("/api", createRemoteWindowRoutes({ subscribeRemoteWindow, navigateRemoteWindow }));
	app.route("/api", createGitLabMrReviewRoutes({ submitGitLabMrReview }));
	if (serverHub) app.route("/api", createServerHubRoutes(serverHub));
	app.route(
		"/api",
		createWorkspaceRoutes({
			guidance,
			root,
			name,
			repositories,
			discoverComparison,
			...(resolveGitLabMr ? { resolveGitLabMr } : {}),
			...(resolveGitCommit ? { resolveGitCommit } : {}),
			changesRequests,
			analysis,
			analyze,
			fileRequests,
		}),
	);
	app.notFound((context) => context.json(apiError("not_found"), 404));
	return app;
}
