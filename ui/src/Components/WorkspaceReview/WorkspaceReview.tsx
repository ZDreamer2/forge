import type { GitLabMrSelection } from "@forge/api-contract";
import { ActionIcon, Button, Tooltip } from "@mantine/core";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChangesNavigator } from "./Components/ChangesNavigator/ChangesNavigator";
import { type ComparisonDialog, ComparisonPicker } from "./Components/ComparisonPicker/ComparisonPicker";
import { CurrentIssue } from "./Components/CurrentIssue/CurrentIssue";
import { IssueView } from "./Components/IssueView/IssueView";
import { QuickOpen } from "./Components/QuickOpen/QuickOpen";
import { ReviewDialog } from "./Components/ReviewDialog/ReviewDialog";
import { SelectionViewer, SelectionViewerScope } from "./Components/SelectionViewer/SelectionViewer";
import {
	SidebarIcon,
	WorkspaceNavigationScope,
	WorkspaceSidebar,
	WorkspaceSwitcher,
} from "./Components/WorkspaceSidebar/WorkspaceSidebar";
import { useServerHubSelection } from "./Components/WorkspaceSidebar/WorkspaceSidebarApi";
import { analyzeChanges, importanceOf, initialFilters, resolveSelection } from "./Internal/changeAnalysis";
import {
	type ComparisonSelection,
	comparisonIdentity,
	comparisonLabel,
	type Destination,
	workingChanges,
} from "./Internal/comparisonSelection";
import {
	changesBounds,
	narrowViewport,
	readPreference,
	savePreference,
	usePaneWidth,
	workspaceBounds,
} from "./Internal/layoutPreferences";
import type { PathRequest } from "./Internal/pathRequest";
import { analyzeSignals } from "./Internal/signalAnalysis";
import { useRemoteWindowNavigation } from "./Internal/useRemoteWindowNavigation";
import { useReviewJump } from "./Internal/useReviewJump";
import { type DestinationChange, useWorkspaceNavigation } from "./Internal/useWorkspaceNavigation";
import { useChangeSetAnalysis } from "./Lib/ChangeSetData/ChangeSetData";
import { useChunkPlans } from "./Lib/ChunkPlansData/ChunkPlansData";
import { useCurrentIssue } from "./Lib/CurrentIssueData/CurrentIssueData";
import { useIssueDocumentsFetching } from "./Lib/IssueDocumentsData/IssueDocumentsData";
import { useLocalConfigurationActions } from "./Lib/LocalConfigurationData/LocalConfigurationData";
import {
	createReviewDraftStore,
	ReviewDraftContext,
	type ReviewDraftStore,
} from "./Lib/ReviewDraftData/ReviewDraftData";
import { useWorkspaceIdentity } from "./Lib/WorkspaceData/WorkspaceData";
import styles from "./WorkspaceReview.module.css";

export type { ComparisonSelection };

const collapsedKey = "forge-workspace-sidebar-collapsed";
const modalSelector = '[role="dialog"][aria-modal="true"], dialog[open]';

type ScopedPathRequest = PathRequest & { comparison: string };

type Props = {
	destination?: Destination;
	onDestinationChange?: DestinationChange;
	remoteWindow?: string | undefined;
	sidebarHidden?: boolean | undefined;
	onRemoteWindowSearch?: ((search: Record<string, string>) => void) | undefined;
	resuming?: boolean;
	selectedPath?: string | undefined;
	invalidSelection?: boolean | undefined;
	address?: string | undefined;
	onNavigate: (path: string | undefined, replace?: boolean) => void;
};

function DraftWarning({ store }: { store: ReviewDraftStore }) {
	const warning = useSyncExternalStore(store.subscribe, () => store.getSnapshot().warning);
	const [dismissed, setDismissed] = useState<typeof warning>();
	if (!warning || (dismissed?.kind === warning.kind && dismissed.occurrence === warning.occurrence)) return null;
	return (
		<div className={styles.draftWarning} role="status">
			<span>
				{warning.kind === "checkout-mismatch"
					? "The workspace checkout changed. Please reload to resume commenting."
					: "Review draft changes are only in memory. If you leave or reload this workspace, you’ll lose them."}
			</span>
			<Button
				size="compact-xs"
				variant="subtle"
				color="dark"
				aria-label="Dismiss draft warning"
				onClick={() => setDismissed(warning)}
			>
				Dismiss
			</Button>
		</div>
	);
}

export function WorkspaceReview({
	selectedPath,
	invalidSelection,
	remoteWindow,
	sidebarHidden = false,
	onRemoteWindowSearch,
	resuming = false,
	onNavigate,
	destination = workingChanges,
	onDestinationChange,
	address,
}: Props) {
	const issueView = destination.kind === "issue";
	const comparison = issueView ? workingChanges : destination;
	const documentsFetching = useIssueDocumentsFetching();
	const workspaceData = useWorkspaceIdentity();
	const changeSetData = useChangeSetAnalysis(comparison, !resuming && !invalidSelection && !issueView);
	const chunkPlans = useChunkPlans();
	const hub = useServerHubSelection();
	const reviewTrigger = useRef<HTMLButtonElement>(null);
	const quickTrigger = useRef<HTMLButtonElement>(null);
	const [dialog, setDialog] = useState<{
		address: string | undefined;
		kind: ComparisonDialog | "quick" | "review";
		opener?: HTMLElement;
	}>();
	if (dialog && dialog.address !== address) setDialog(undefined);
	const quickOpen = dialog?.kind === "quick";
	function changeDialog(kind: ComparisonDialog | undefined) {
		setDialog(kind ? { kind, address } : undefined);
	}
	const restoreOpener = useRef<HTMLElement | null>(null);
	function closeQuickOpen() {
		restoreOpener.current = dialog?.opener?.isConnected ? dialog.opener : quickTrigger.current;
		setDialog(undefined);
	}
	// More can be the opener and stays disabled until the dialog unmounts.
	useLayoutEffect(() => {
		if (!dialog) restoreOpener.current?.focus({ preventScroll: true });
		restoreOpener.current = null;
	}, [dialog]);

	const issueData = useCurrentIssue();
	const configuration = useLocalConfigurationActions();
	const { workspace } = workspaceData;
	const [draftStore] = useState(() => createReviewDraftStore());
	const root = workspace.data?.workspace.root;
	useLayoutEffect(() => {
		if (root) draftStore.bind(root);
	}, [draftStore, root]);
	const { analysis, pin } = changeSetData;
	const [resolvedLink, setResolvedLink] = useState<{ identity: string; link: string }>();
	const navigation = useWorkspaceNavigation({
		address,
		destination,
		selectedPath,
		invalid: !!invalidSelection,
		resuming,
		root,
		pending: workspace.isPending,
		onDestinationChange,
	});
	const changeAnalysis = resuming || issueView || invalidSelection ? undefined : analysis.data;
	const [refreshing, setRefreshing] = useState(false);
	const updating =
		refreshing ||
		workspaceData.updating ||
		changeSetData.updating ||
		issueData.isFetching ||
		documentsFetching ||
		configuration.savingIssue ||
		configuration.reloading;
	const [filters, setFilters] = useState(initialFilters);
	const [showFolderCounters, setShowFolderCounters] = useState(
		() => readPreference("forge-folder-counters") === "true",
	);
	function toggleFolderCounters() {
		const visible = !showFolderCounters;
		setShowFolderCounters(visible);
		savePreference("forge-folder-counters", visible);
	}
	const [inspectionRequest, setInspectionRequest] = useState<ScopedPathRequest>();
	const [revealRequest, setRevealRequest] = useState<ScopedPathRequest>();
	const requestOccurrence = useRef(0);
	const [copyFeedback, setCopyFeedback] = useState("");
	const copyAttempt = useRef(0);
	const [viewport, setViewport] = useState(() => window.innerWidth);
	const [collapsed, setCollapsed] = useState(() => readPreference(collapsedKey) === "true");
	const [overlayOpen, setOverlayOpen] = useState(false);
	const narrow = viewport <= narrowViewport;
	const effectiveOverlayOpen = sidebarHidden ? false : overlayOpen;
	const sidebarOpen = sidebarHidden ? false : narrow ? overlayOpen : !collapsed;
	const host = { remoteWindow, sidebarHidden };
	useRemoteWindowNavigation({
		remoteWindow,
		sidebarHidden,
		workspaceName: workspace.data?.workspace.name,
		resuming,
		invalidSelection: !!invalidSelection,
		onSameOriginNavigate: onRemoteWindowSearch,
	});
	const rail = usePaneWidth("forge-workspace-sidebar-width", workspaceBounds(viewport));
	const changes = usePaneWidth(
		"forge-sidebar-width",
		changesBounds(viewport - (!narrow && sidebarOpen ? rail.width : 0)),
	);
	const showRef = useRef<HTMLButtonElement>(null);
	const collapseRef = useRef<HTMLButtonElement>(null);
	const focusToggle = useRef(false);
	function toggleSidebar() {
		focusToggle.current = true;
		if (narrow) setOverlayOpen(!overlayOpen);
		else {
			setCollapsed(!collapsed);
			savePreference(collapsedKey, !collapsed);
		}
	}
	useLayoutEffect(() => {
		if (!focusToggle.current) return;
		focusToggle.current = false;
		(sidebarOpen ? collapseRef : showRef).current?.focus();
	}, [sidebarOpen]);

	// memo-reason: canonical subtree and repository summaries traverse all entries;
	// divider drags and clipboard acknowledgements must reuse the same derived facts.
	const review = useMemo(
		() => analyzeChanges(changeAnalysis, workspace.data, filters),
		[changeAnalysis, workspace.data, filters],
	);

	// memo-reason: signal indexing traverses canonical nodes; filter and layout changes reuse it.
	const signals = useMemo(() => analyzeSignals(changeAnalysis), [changeAnalysis]);

	useEffect(() => {
		const resize = () => {
			setViewport(window.innerWidth);
			if (window.innerWidth > narrowViewport) setOverlayOpen(false);
		};
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	const identity = issueView ? "issue" : comparisonIdentity(comparison);
	const jump = useReviewJump(draftStore, {
		address,
		identity,
		path: selectedPath,
		interrupted: !!dialog || effectiveOverlayOpen,
		// Coordinated Refresh can leave the old file briefly idle between reads.
		settled: !refreshing && !changeSetData.refreshing && !analysis.isFetching,
		failed: analysis.isError || !!invalidSelection,
		pin,
		file:
			!!resolveSelection(review, selectedPath)?.node?.kind &&
			!changeAnalysis?.diagnostics?.some((entry) => "path" in entry && entry.path === selectedPath),
	});
	function choose(next: Destination) {
		jump.cancel();
		navigation.choose(next);
	}
	const priorIdentity = useRef(identity);
	useEffect(() => {
		if (priorIdentity.current !== identity) {
			priorIdentity.current = identity;
			setInspectionRequest(undefined);
			setRevealRequest(undefined);
			++copyAttempt.current;
			setCopyFeedback("");
		}
	}, [identity]);

	function inspect(path: string, reveal = false) {
		jump.cancel();
		navigation.cancelReturn();
		const request = { path, occurrence: ++requestOccurrence.current, comparison: identity };
		setInspectionRequest(request);
		setRevealRequest(reveal ? request : undefined);
		if (reveal) {
			const node = review.subjects.get(path)?.node;
			if (node?.kind)
				setFilters((current) => ({
					types: new Set([...current.types, node.classification.value]),
					importance: new Set([...current.importance, importanceOf(node)]),
				}));
		}
		if (path !== selectedPath) onNavigate(path);
	}

	function select(path: string, copy: boolean) {
		jump.cancel();
		navigation.cancelReturn();
		setInspectionRequest(undefined);
		setRevealRequest(undefined);
		setCopyFeedback("");
		onNavigate(!copy && path === selectedPath ? undefined : path);
		++copyAttempt.current;
		if (copy) copyPath(path);
	}

	function copyPath(path: string) {
		setCopyFeedback("");
		const attempt = ++copyAttempt.current;
		void (async () => {
			try {
				await navigator.clipboard.writeText(path);
			} catch {
				if (attempt === copyAttempt.current) setCopyFeedback("Could not copy path. Clipboard access is unavailable.");
			}
		})();
	}

	const copyPathRef = useRef(copyPath);
	copyPathRef.current = copyPath;
	let copyablePath = "";
	if (!invalidSelection && changeAnalysis && selectedPath) {
		const diagnostic = changeAnalysis.diagnostics?.find((entry) => "path" in entry && entry.path === selectedPath);
		if (diagnostic && "path" in diagnostic) {
			copyablePath = diagnostic.path;
		} else {
			const subject = resolveSelection(review, selectedPath);
			const absentHistoricalPath =
				!subject?.node &&
				(comparison.kind === "git-commits" || (comparison.kind === "gitlab-mr" && selectedPath !== "."));
			if (!absentHistoricalPath && subject) copyablePath = subject.path;
		}
	}

	useEffect(() => {
		const isEditable = (element: EventTarget | null): boolean => {
			if (!(element instanceof HTMLElement)) return false;
			const tag = element.tagName;
			return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable;
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (effectiveOverlayOpen) {
				if (event.key === "Escape" && !document.querySelector(modalSelector)) {
					focusToggle.current = true;
					setOverlayOpen(false);
				}
				return;
			}
			if (
				(event.ctrlKey || event.metaKey) &&
				!event.altKey &&
				!event.shiftKey &&
				(event.code === "KeyK" || (!event.code && event.key.toLowerCase() === "k"))
			) {
				if (dialog || document.querySelector(modalSelector)) return;
				event.preventDefault();
				const opener = document.activeElement;
				setDialog({
					address,
					kind: "quick",
					...(opener instanceof HTMLElement && opener !== document.body ? { opener } : {}),
				});
				return;
			}
			if (
				!event.shiftKey ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				!(event.code === "Backquote" || (!event.code && (event.key === "~" || event.key === "`")))
			) {
				return;
			}
			if (dialog || document.querySelector(modalSelector)) return;
			if (isEditable(event.target) || isEditable(document.activeElement)) return;
			if (!copyablePath) return;
			event.preventDefault();
			copyPathRef.current(copyablePath);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [copyablePath, effectiveOverlayOpen, address, dialog]);

	function openMr(selection: GitLabMrSelection, link: string) {
		const next = comparisonIdentity(selection);
		setResolvedLink({ identity: next, link });
		choose(selection);
	}

	const refresh = async () => {
		if (refreshing) return;
		const reload = configuration.reload();
		if (!reload) return;
		setRefreshing(true);
		try {
			await Promise.allSettled([workspaceData.refresh(), changeSetData.refresh(), reload]);
		} finally {
			setRefreshing(false);
		}
	};

	const workspaceError = workspace.isError && (
		<div role="alert">
			{workspace.data ? "Workspace identity is stale. " : ""}Could not load workspace identity.{" "}
			<Button size="compact-xs" onClick={() => void workspaceData.refresh()}>
				Retry workspace
			</Button>
			{resuming && (
				<Button size="compact-xs" onClick={() => navigation.navigate(workingChanges)}>
					Working Changes
				</Button>
			)}
		</div>
	);
	const shell = (
		<div
			className={styles.shell}
			data-workspace-shell
			style={
				{ "--workspace-sidebar-width": `${rail.width}px`, "--sidebar-width": `${changes.width}px` } as CSSProperties
			}
		>
			{effectiveOverlayOpen && (
				<div
					className={styles.backdrop}
					data-workspace-backdrop
					onPointerDown={(event) => {
						// The default mouse action would blur the newly focused Show button.
						event.preventDefault();
						toggleSidebar();
					}}
				/>
			)}
			{!sidebarHidden && (
				<>
					<WorkspaceSidebar
						open={sidebarOpen}
						overlay={effectiveOverlayOpen}
						collapseRef={collapseRef}
						onCollapse={toggleSidebar}
					/>
					<hr
						{...rail.divider}
						hidden={!sidebarOpen}
						className={styles.railDivider}
						aria-label="Resize workspace sidebar"
					/>
				</>
			)}
			<div className={styles.workspaceBody} inert={effectiveOverlayOpen}>
				<header className={styles.header} data-workspace-header>
					{!sidebarHidden && !sidebarOpen && (
						<ActionIcon ref={showRef} variant="subtle" color="gray" aria-label="Show sidebar" onClick={toggleSidebar}>
							<SidebarIcon open={false} />
						</ActionIcon>
					)}
					<WorkspaceSwitcher root={root} address={address} disabled={!!dialog || effectiveOverlayOpen} />
					<ActionIcon
						variant="subtle"
						color="gray"
						size="sm"
						aria-label="Refresh workspace"
						disabled={updating}
						onClick={() => void refresh()}
					>
						↻
					</ActionIcon>
					<span aria-hidden="true" className={styles.separator}>
						/
					</span>
					<CurrentIssue
						context={issueData.data}
						failed={issueData.isError || issueData.reloadFailed}
						saving={configuration.savingIssue}
						reloading={configuration.reloading}
						onSelect={configuration.selectIssue}
					/>
					<span className={styles.refreshStatus} aria-live="polite">
						{refreshing && (
							<span role="status" aria-label="Refresh status">
								Updating…
							</span>
						)}
					</span>
					<button
						type="button"
						ref={quickTrigger}
						className={styles.quick}
						aria-label="Quick open"
						aria-haspopup="dialog"
						title="Quick open (Ctrl+K)"
						onClick={() => setDialog({ address, kind: "quick" })}
					>
						<svg viewBox="0 0 20 20" aria-hidden="true">
							<circle cx="8" cy="8" r="5.5" />
							<path d="m12 12 5 5" />
						</svg>
						<span>Quick open</span>
						<kbd>Ctrl K</kbd>
					</button>
					<Tooltip
						label={
							<ul className={styles.shortcuts}>
								<li>
									<kbd>Ctrl + K</kbd>
									<span>Quick open</span>
								</li>
								<li>
									<kbd>Click name</kbd>
									<span>Select or clear selection</span>
								</li>
								<li>
									<kbd>Ctrl+Click name</kbd>
									<span>Select and copy path</span>
								</li>
								<li>
									<kbd>Shift + `</kbd>
									<span>Copy selected file or folder path</span>
								</li>
								<li>
									<kbd>Ctrl+Click triangle</kbd>
									<span>Expand folder and all matching descendants</span>
								</li>
								<li>
									<kbd>Click path</kbd>
									<span>Copy path prefix</span>
								</li>
								<li>
									<kbd>Drag path</kbd>
									<span>Select text</span>
								</li>
								<li>
									<kbd>Enter / Space</kbd>
									<span>Activate focused control</span>
								</li>
								<li>
									<kbd>Left / Right</kbd>
									<span>Resize focused divider</span>
								</li>
								<li>
									<kbd>Escape</kbd>
									<span>Dismiss help</span>
								</li>
							</ul>
						}
						events={{ hover: true, focus: true, touch: false }}
						classNames={{ tooltip: styles.helpTooltip }}
					>
						<Button className={styles.help} variant="subtle" size="compact-xs" color="gray" aria-label="Keyboard help">
							⌨︎
						</Button>
					</Tooltip>
				</header>
				{quickOpen && (
					<QuickOpen
						host={host}
						hub={hub}
						onWorkspaceClick={navigation.onWorkspaceClick}
						catalog={chunkPlans.catalog.data}
						failed={chunkPlans.catalog.isError}
						onClose={closeQuickOpen}
						onSelect={(selection) => {
							closeQuickOpen();
							choose(selection);
						}}
						onDialogChange={changeDialog}
					/>
				)}
				<ComparisonPicker
					resuming={resuming}
					reviewTriggerRef={reviewTrigger}
					onReview={() => setDialog({ address, kind: "review" })}
					otherDialogOpen={quickOpen || dialog?.kind === "review"}
					activeDialog={dialog?.kind === "quick" || dialog?.kind === "review" ? undefined : dialog?.kind}
					onDialogChange={changeDialog}
					selection={destination}
					address={address}
					initialMrLink={resolvedLink?.identity === identity ? resolvedLink.link : undefined}
					onOpenMr={openMr}
					pinChanged={changeSetData.pinChanged}
					workspace={workspace.data}
					workspaceFailed={workspace.isError}
					invalid={!!invalidSelection}
					catalog={chunkPlans.catalog.data}
					failed={chunkPlans.catalog.isError}
					pending={chunkPlans.catalog.isFetching}
					onSelect={choose}
					onRetry={() => void chunkPlans.refresh()}
				/>

				<DraftWarning store={draftStore} />
				<SelectionViewerScope>
					{dialog?.kind === "review" && (
						<ReviewDialog
							workspaceName={workspace.data?.workspace.name ?? ""}
							onClose={() => {
								restoreOpener.current = reviewTrigger.current;
								setDialog(undefined);
							}}
							onJump={(comment) => {
								setDialog(undefined);
								setInspectionRequest(undefined);
								setRevealRequest(undefined);
								jump.start(comment);
								navigation.navigate(comment.comparison, comment.path);
							}}
						/>
					)}
					{resuming ? (
						<main className={styles.resume}>
							{workspace.isError ? workspaceError : <p role="status">Resuming workspace…</p>}
						</main>
					) : issueView ? (
						<IssueView
							document={destination.document}
							header={issueData}
							workspaceError={workspaceError}
							onSelect={(next) => (next.kind === "issue" ? navigation.navigate(next) : choose(next))}
						/>
					) : (
						<main className={styles.review}>
							<ChangesNavigator
								showFolderCounters={showFolderCounters}
								onToggleFolderCounters={toggleFolderCounters}
								comparisonKey={identity}
								recovery={
									<>
										{invalidSelection ? (
											<div role="alert">
												Invalid comparison or selection address.{" "}
												<Button size="compact-xs" onClick={() => navigation.navigate(workingChanges)}>
													Working Changes
												</Button>
											</div>
										) : analysis.isError ? (
											<div className={styles.analysisError} role="alert">
												{analysis.data ? "Change summary is stale. " : ""}
												{changeSetData.localUnavailable ? (
													<>
														{comparisonLabel(comparison)} is unavailable. If Git objects are missing, fetch them locally
														outside Forge before retrying.{" "}
													</>
												) : (
													"Could not load change summary. "
												)}
												<Button
													size="compact-xs"
													disabled={analysis.isFetching || changeSetData.refreshing}
													onClick={() => void changeSetData.refresh()}
												>
													Retry changes
												</Button>
												<span>Choose another comparison in Workspace views.</span>
											</div>
										) : analysis.isFetching && !refreshing ? (
											<p role="status">{analysis.data ? "Updating…" : "Loading changes…"}</p>
										) : null}
										{workspaceError}
										{!invalidSelection &&
											analysis.data?.diagnostics?.map((diagnostic, index) => (
												<div key={"path" in diagnostic ? diagnostic.path : index}>
													{"path" in diagnostic ? (
														<button
															type="button"
															aria-label={`Select ${diagnostic.path}`}
															onClick={() => select(diagnostic.path, false)}
														>
															{diagnostic.path}
														</button>
													) : (
														<strong>Files entry {diagnostic.entry}</strong>
													)}{" "}
													· {diagnostic.action}: {diagnostic.message}
												</div>
											))}
									</>
								}
								review={review}
								analysis={invalidSelection ? undefined : analysis.data}
								identity={workspace.data}
								filters={filters}
								onFiltersChange={setFilters}
								selectedPath={selectedPath}
								onSelect={select}
								signals={signals}
								onInspect={inspect}
								revealRequest={revealRequest?.comparison === identity ? revealRequest : undefined}
							/>
							<hr {...changes.divider} className={styles.divider} aria-label="Resize changes sidebar" />

							<div className={styles.details}>
								{jump.error && (
									<div className={styles.jumpFeedback} role="status">
										<span>{jump.error} The review still contains the original quote.</span>
										<Button
											size="compact-xs"
											variant="subtle"
											color="dark"
											aria-label="Dismiss jump notice"
											onClick={jump.cancel}
										>
											Dismiss
										</Button>
									</div>
								)}
								{copyFeedback && (
									<div className={styles.copyError}>
										<span role="alert">{copyFeedback}</span>
										<Button size="compact-xs" variant="subtle" onClick={() => setCopyFeedback("")}>
											Dismiss
										</Button>
									</div>
								)}
								{!invalidSelection && analysis.data ? (
									<SelectionViewer
										jumpRequest={jump.request}
										onJumpResolved={jump.resolve}
										comparison={comparison}
										diagnostics={analysis.data.diagnostics}
										pin={pin}
										review={review}
										selectedPath={selectedPath}
										codebases={analysis.data.codebases}
										guidance={analysis.data.guidance}
										onCopyPath={copyPath}
										signals={signals}
										inspectionRequest={inspectionRequest?.comparison === identity ? inspectionRequest : undefined}
										onInspect={inspect}
										onSourceNavigate={inspect}
										onFolderNavigate={(path) => {
											if (path !== selectedPath) select(path, false);
										}}
										onReveal={(path) => inspect(path, true)}
									/>
								) : (
									<p>
										{comparison.kind === "chunk-plan" ? "ChunkPlan · Synthetic preview. " : ""}
										{invalidSelection ? "Invalid comparison address." : "Waiting for change analysis."}
									</p>
								)}
							</div>
						</main>
					)}
				</SelectionViewerScope>
			</div>
		</div>
	);
	return (
		<WorkspaceNavigationScope
			workspaceName={workspace.data?.workspace.name}
			inspection={hub}
			host={host}
			onWorkspaceClick={navigation.onWorkspaceClick}
		>
			<ReviewDraftContext.Provider value={draftStore}>{shell}</ReviewDraftContext.Provider>
		</WorkspaceNavigationScope>
	);
}
