export type ConfigurationConcernReload = {
	source: { scope: "user" | "workspace"; path: string; provenance: "file" | "default" };
} & (
	| { status: "accepted"; retainedPriorValue: false }
	| { status: "rejected"; retainedPriorValue: boolean; diagnostic: string }
);

export type ConfigurationReload = {
	ok: boolean;
	concerns: {
		serverHubUrl: ConfigurationConcernReload;
		servers: ConfigurationConcernReload;
		currentIssue: ConfigurationConcernReload;
	};
};

export type CurrentIssueContext =
	| { status: "selected"; issue: { id: string | null; forgeDirectory: string }; stale: boolean }
	| { status: "none"; issue: null; stale: boolean }
	| { status: "unavailable"; issue: null; stale: true };

export type IssueChoices = {
	status: "available" | "unavailable";
	plansDirectory: string | null;
	entries: { forgeDirectory: string }[];
};

export type CurrentIssueSelectionInput = { forgeDirectory: string };

export type WorkspaceIdentity = {
	workspace: { root: string; name: string };
	repositories: ({ path: string; status: "available"; gitRoot: string } | { path: string; status: "missing" })[];
};

export type WorkspaceOutgoingBase = "upstream" | "origin-head" | "origin-master" | "origin-main";
export type WorkspaceOutgoingUnavailableReason = "broken_upstream" | "no_base" | "unborn_head" | "unavailable";
export type WorkspaceOutgoingRepository =
	| {
			readonly path: string;
			readonly status: "available";
			readonly count: number;
			readonly base: WorkspaceOutgoingBase;
	  }
	| { readonly path: string; readonly status: "unavailable"; readonly reason: WorkspaceOutgoingUnavailableReason };

export type WorkspaceOutgoingCommits = {
	readonly observedAt: string;
	readonly max: number | null;
	readonly repositories: readonly WorkspaceOutgoingRepository[];
};

export type WorkspaceAgentState = "idle" | "working" | "blocked" | "done" | "error";

export type WorkspaceAgent = {
	readonly address: string;
	readonly tabId: string;
	readonly tabName: string;
	readonly kind: string | null;
	readonly state: WorkspaceAgentState;
};

export type WorkspaceAgentsUnavailableStatus =
	| "core_unavailable"
	| "metadata_unavailable"
	| "no_match"
	| "ambiguous_match";

export type WorkspaceAgentSendInput = {
	readonly coreId: string;
	readonly address: string;
	readonly text: string;
};

export type WorkspaceAgentSendRejectionReason =
	| WorkspaceAgentsUnavailableStatus
	| "recipient_unavailable"
	| "blocked"
	| "refused";

export type WorkspaceAgentSendResult =
	| { readonly status: "accepted"; readonly coreId: string; readonly address: string; readonly tabName: string }
	| { readonly status: "rejected"; readonly reason: WorkspaceAgentSendRejectionReason; readonly diagnostic: string }
	| { readonly status: "uncertain"; readonly diagnostic: string };

export type WorkspaceAgents =
	| {
			readonly status: "available";
			readonly observedAt: string;
			readonly coreId: string;
			readonly agents: readonly WorkspaceAgent[];
	  }
	| {
			readonly status: WorkspaceAgentsUnavailableStatus;
			readonly observedAt: string;
			readonly diagnostic: string;
	  };

export type CrossWorkspaceAgentsEntry = { readonly id: string; readonly name: string; readonly url: string } & (
	| { readonly status: "available"; readonly observation: WorkspaceAgents; readonly error: null }
	| { readonly status: "unavailable"; readonly observation: null; readonly error: string }
);

export type CrossWorkspaceAgents = {
	readonly current: WorkspaceAgents;
	readonly servers: readonly CrossWorkspaceAgentsEntry[] | null;
};

export type WorkspaceSummary = {
	currentIssue: CurrentIssueContext;
	outgoingCommits: WorkspaceOutgoingCommits;
};

export type WorkspaceSummaryEntry = { readonly id: string; readonly name: string; readonly url: string } & (
	| { readonly status: "available"; readonly summary: WorkspaceSummary; readonly error: null }
	| { readonly status: "unavailable"; readonly summary: null; readonly error: string }
);

export type WorkspaceSummaries = {
	readonly current: WorkspaceSummary;
	readonly servers: readonly WorkspaceSummaryEntry[] | null;
};

export type ApiErrorCode =
	| "invalid_request"
	| "forbidden"
	| "not_found"
	| "method_not_allowed"
	| "comparison_unavailable"
	| "internal_error";

export type ApiFailure = {
	error: { code: ApiErrorCode; message: string; handler?: string };
};

export type WorkspaceChanges = {
	codebases: Record<string, { id: string; root: string; guidance: string }>;
	changes: {
		repo: string;
		path: string;
		kind: "added" | "modified" | "deleted" | "renamed";
		from?: string;
		codebases: string[];
	}[];
};

export type AnalysisHandlerDefinition = { id: string };
export type ClassificationValue = "code" | "tests" | "docs" | "config" | "assets";
export type AnalysisClassification = { value: ClassificationValue; reason?: string; handler?: string };
export type AnalysisEmphasis = "normal" | "emphasized" | "deemphasized" | "hidden";
export type AnalysisSignal = {
	severity: "notice" | "warning";
	message: string;
	handler: string;
	location?: { side: "base" | "current"; line: number; column?: number };
	messageEmphasis?: { start: number; end: number };
	check?: string;
	acceptance?: string;
};
export type AnalysisSide = {
	path: string;
	kind: "directory" | "file" | "symlink";
	repository?: string;
	codebase?: string;
	repositoryRoot?: string;
	codebaseRoot?: string;
};
export type AnalysisSetting = { value: AnalysisEmphasis; reason?: string; handler: string };
export type MarkdownBytes = { base: number | null; current: number | null };
export type AnalysisWireNode = {
	path: string;
	classification: AnalysisClassification;
	children: string[];
	repo?: string;
	kind?: "added" | "modified" | "deleted" | "renamed";
	from?: string;
	renameContentChanged?: boolean;
	base?: AnalysisSide;
	current?: AnalysisSide;
	statistics?: { added: number; removed: number; binary: boolean };
	markdownBytes?: MarkdownBytes | null;
	emphasis?: AnalysisSetting;
	signals: AnalysisSignal[];
	effectiveEmphasis: { value: AnalysisEmphasis; reason?: string; handler?: string; origin?: string };
	signalCounts: { notice: number; warning: number };
	rawTotals: { added: number; removed: number };
	attentionTotals: { added: number; removed: number };
};
export type GuidanceEntry = {
	id: string;
	name: string;
	root?: string;
	guidance: string;
	source: "workspace-parent" | "workspace" | "project-parent" | "project-folder";
};
export type WorkspaceGuidance = {
	workspace: GuidanceEntry[];
	codebases: Record<string, GuidanceEntry[]>;
};
export type WorkspaceAnalysis = {
	comparison?: ChunkPlanIdentity | HistoricalComparisonIdentity;
	diagnostics?: ComparisonDiagnostic[];
	guidance: WorkspaceGuidance;
	root: ".";
	nodes: Record<string, AnalysisWireNode>;
	codebases: WorkspaceChanges["codebases"];
	handlers: Record<string, AnalysisHandlerDefinition>;
};

export type ChunkPlanIdentity = { kind: "chunk-plan"; planPath: string; synthetic: true };
export type GitLabMrSelection = { kind: "gitlab-mr"; repository: string; iid: number };
export type GitLabMrIdentity = GitLabMrSelection & {
	versionId: number;
	base: string;
	head: string;
	mergeResult?: true;
};
export type GitLabMrReviewComment = {
	readonly path: string;
	readonly oldPath?: string;
	readonly side: "base" | "current";
	readonly line: number;
	readonly oldLine?: number;
	readonly newLine?: number;
	readonly quote: string;
	readonly text: string;
	readonly versionId: number;
};
export type GitLabMrReviewInput = {
	readonly repository: string;
	readonly iid: number;
	readonly versionId: number;
	readonly action: "comment" | "draft" | "approve";
	readonly overallComment?: string;
	readonly comments: readonly GitLabMrReviewComment[];
};
export type GitLabMrReviewRejectionReason =
	| "not_configured"
	| "repository_unavailable"
	| "submission_in_progress"
	| "existing_draft_notes"
	| "stale_version"
	| "mr_not_open"
	| "unauthorized"
	| "refused"
	| "gitlab_unavailable";
export type GitLabMrReviewActionStatus = "none" | "applied" | "already_draft" | "failed" | "uncertain";
export type GitLabMrReviewResult =
	| { readonly status: "rejected"; readonly reason: GitLabMrReviewRejectionReason; readonly diagnostic: string }
	| { readonly status: "uncertain"; readonly diagnostic: string }
	| {
			readonly status: "submitted";
			readonly publishedInlineCount: number;
			readonly fallbackCount: number;
			readonly actionStatus: GitLabMrReviewActionStatus;
			readonly diagnostic?: string;
	  };
export type GitCommitsSelection = { kind: "git-commits"; repository: string } & (
	| { mode: "single"; commit: string }
	| { mode: "range"; base: string; head: string }
);
export type GitCommitsIdentity = { kind: "git-commits"; repository: string; base: string | null; head: string };
export type HistoricalComparisonIdentity = GitLabMrIdentity | GitCommitsIdentity;
export type ComparisonDiagnostic = ({ path: string } | { entry: number }) & {
	action: "CREATE" | "UPDATE" | "DELETE";
	code: string;
	message: string;
};
export type FileBaseline =
	| { kind: "commit"; oid: string }
	| { kind: "unborn" }
	| { kind: "empty-tree" }
	| { kind: "synthetic"; planPath: string };
export type FileUnsupportedReason = "binary" | "encoding" | "too_large";
export type FileContentUnsupportedReason = FileUnsupportedReason | "non_text";
export type FileSide = {
	path: string;
	kind: "file" | "symlink" | "directory";
	mode?: string;
	present: boolean;
	codebase?: string;
};
export type WorkspaceFileDiff = {
	codebases: WorkspaceChanges["codebases"];
	comparison?: HistoricalComparisonIdentity;
} & (
	| { kind: "not_changed" }
	| {
			kind: "unavailable";
			path: string;
			baseline: { kind: "synthetic"; planPath: string };
			diagnostic: Extract<ComparisonDiagnostic, { path: string }>;
	  }
	| ({
			path: string;
			repo: string;
			baseline: FileBaseline;
			context: 3 | "all";
			changeKind: "added" | "modified" | "deleted" | "renamed";
			from?: string;
			base: FileSide;
			current: FileSide;
			statistics: { added: number; removed: number; binary: boolean };
	  } & (
			| { kind: "text"; patch: string }
			| { kind: "metadata_only"; patch?: string }
			| { kind: "unsupported"; reason: FileUnsupportedReason; limitBytes?: number }
	  ))
);
export type WorkspaceFileContent = {
	codebases: WorkspaceChanges["codebases"];
	comparison?: HistoricalComparisonIdentity;
} & (
	| { kind: "not_changed" }
	| {
			kind: "unavailable";
			path: string;
			baseline: { kind: "synthetic"; planPath: string };
			diagnostic: Extract<ComparisonDiagnostic, { path: string }>;
	  }
	| ({
			path: string;
			repo: string;
			baseline: FileBaseline;
			changeKind: "added" | "modified" | "deleted" | "renamed";
			from?: string;
			base: FileSide;
			current: FileSide;
			statistics: { added: number; removed: number; binary: boolean };
	  } & (
			| { kind: "text"; side: "base" | "current"; content: string }
			| { kind: "unsupported"; reason: FileContentUnsupportedReason; limitBytes?: number }
	  ))
);

export interface ServerHubAvailability {
	status: "unknown" | "reachable" | "unavailable";
	checkedAt: string | null;
	lastReachableAt: string | null;
	error: string | null;
	stale: boolean;
}

export interface ServerHubServers {
	servers: {
		id: string;
		name: string;
		url: string;
		workspaceRoot: string | null;
		availability: ServerHubAvailability;
	}[];
}

export interface RemoteWindowNavigateInput {
	window: string;
	url: string;
	relay?: boolean;
}

export interface RemoteWindowNavigateResult {
	delivered: boolean;
}

export interface ServerHubSelection {
	source: { status: "unconfigured" | "configuration-unavailable" | "selected"; url: string | null };
	servers: ServerHubServers["servers"] | null;
	lastSuccessAt: string | null;
	error: string | null;
	stale: boolean;
}

export type ChunkPlanEntry = { planPath: string; chunkNumber: string; name: string };
export type ChunkPlanCatalog = {
	status: "available" | "none" | "unavailable" | "unlistable";
	issue: { id: string | null; forgeDirectory: string } | null;
	stale: boolean;
	entries: ChunkPlanEntry[];
	defaultPlanPath: string | null;
};
export type IssueDocumentUnreadableReason =
	| "too_large"
	| "binary"
	| "encoding"
	| "not_regular"
	| "unsafe"
	| "unreadable";
export type IssueDocument =
	| { status: "available"; path: string; content: string }
	| { status: "missing"; path: string }
	| { status: "unreadable"; path: string; reason: "too_large"; limitBytes: number }
	| { status: "unreadable"; path: string; reason: Exclude<IssueDocumentUnreadableReason, "too_large"> };
export type RoadmapChunkStatus = "planned" | "done";
export type RoadmapDetailNode = { kind: "detail"; line: number; text: string; children: readonly RoadmapDetailNode[] };
export type RoadmapChunkNode = {
	kind: "chunk";
	number: number;
	status: RoadmapChunkStatus;
	title: string;
	line: number;
	details: readonly RoadmapDetailNode[];
};
export type RoadmapGroupNode = {
	kind: "group";
	title: string;
	line: number;
	children: readonly (RoadmapRootNode | RoadmapDetailNode)[];
};
export type RoadmapRootNode = RoadmapGroupNode | RoadmapChunkNode;
export type RoadmapDiagnostic = { line: number; message: string };
export type RoadmapStructure =
	| { status: "valid"; intro: readonly string[]; items: readonly RoadmapRootNode[] }
	| { status: "invalid"; diagnostics: readonly RoadmapDiagnostic[] };
export type IssueRoadmapDocument =
	| Exclude<IssueDocument, { status: "available" }>
	| { status: "available"; path: string; content: string; structure: RoadmapStructure };
export type CurrentIssueDocuments =
	| {
			status: "available";
			issue: NonNullable<CurrentIssueContext["issue"]>;
			stale: boolean;
			documents: { roadmap: IssueRoadmapDocument; spec: IssueDocument };
	  }
	| { status: "unlistable"; issue: NonNullable<CurrentIssueContext["issue"]>; stale: boolean; documents: null }
	| { status: "none" | "unavailable"; issue: null; stale: boolean; documents: null };
