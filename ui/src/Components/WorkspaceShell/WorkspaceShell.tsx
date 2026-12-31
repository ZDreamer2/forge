import type { GitLabMrSelection } from "@forge/api-contract";
import { ActionIcon, Button, Tooltip } from "@mantine/core";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChangesReview, ChangesReviewScope } from "./Components/ChangesReview/ChangesReview";
import { type ComparisonDialog, ComparisonPicker } from "./Components/ComparisonPicker/ComparisonPicker";
import { CurrentIssue } from "./Components/CurrentIssue/CurrentIssue";
import { IssueView } from "./Components/IssueView/IssueView";
import { QuickOpen } from "./Components/QuickOpen/QuickOpen";
import { ReviewDialog } from "./Components/ReviewDialog/ReviewDialog";
import { WorkspaceNotices } from "./Components/WorkspaceNotices/WorkspaceNotices";
import {
	SidebarIcon,
	WorkspaceNavigationScope,
	WorkspaceSidebar,
	WorkspaceSwitcher,
} from "./Components/WorkspaceSidebar/WorkspaceSidebar";
import {
	type ComparisonSelection,
	comparisonIdentity,
	type Destination,
	workingChanges,
} from "./Internal/comparisonSelection";
import {
	narrowViewport,
	readPreference,
	savePreference,
	usePaneWidth,
	workspaceBounds,
} from "./Internal/layoutPreferences";
import { modalSelector } from "./Internal/modal";
import { useRemoteWindowNavigation } from "./Internal/useRemoteWindowNavigation";
import { useReviewJump } from "./Internal/useReviewJump";
import { type DestinationChange, useWorkspaceNavigation } from "./Internal/useWorkspaceNavigation";
import { useChangeSetAnalysis } from "./Lib/ChangeSetData/ChangeSetData";
import { useChunkPlans } from "./Lib/ChunkPlansData/ChunkPlansData";
import { useCurrentIssue } from "./Lib/CurrentIssueData/CurrentIssueData";
import { useIssueDocumentsFetching } from "./Lib/IssueDocumentsData/IssueDocumentsData";
import { useLocalConfigurationActions } from "./Lib/LocalConfigurationData/LocalConfigurationData";
import {
	type ActiveReviewDraft,
	createWorkspaceReviewDrafts,
	ReviewDraftContext,
} from "./Lib/ReviewDraftData/ReviewDraftData";
import { useServerHubSelection } from "./Lib/ServerHubData/ServerHubData";
import { useWorkspaceIdentity } from "./Lib/WorkspaceData/WorkspaceData";
import styles from "./WorkspaceShell.module.css";

export type { ComparisonSelection };

const collapsedKey = "forge-workspace-sidebar-collapsed";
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

export function WorkspaceShell({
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
	const [drafts] = useState(() => createWorkspaceReviewDrafts());
	const activeDraft = comparison.kind === "gitlab-mr" ? drafts.mr(comparison) : drafts.local;
	// Closing (including navigation) acknowledges only an outcome the dialog actually rendered.
	// Reading the latest store status here could swallow a response racing with close.
	const seenOutcome = useRef<{ store: ActiveReviewDraft; occurrence: number } | null>(null);
	const reviewOpen = dialog?.kind === "review";
	useLayoutEffect(() => {
		if (!reviewOpen && seenOutcome.current) {
			const { store, occurrence } = seenOutcome.current;
			seenOutcome.current = null;
			store.dismissSubmission(occurrence);
		}
	}, [reviewOpen]);
	const root = workspace.data?.workspace.root;
	useLayoutEffect(() => {
		if (root && !activeDraft.getSnapshot().suspended) drafts.bind(root);
	}, [drafts, root, activeDraft]);
	const { analysis, pin } = changeSetData;
	const mrVersion =
		comparison.kind === "gitlab-mr" &&
		pin?.kind === "gitlab-mr" &&
		pin.repository === comparison.repository &&
		pin.iid === comparison.iid
			? pin.versionId
			: analysis.isPending || analysis.isFetching
				? "loading"
				: "unavailable";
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

	useEffect(() => {
		const resize = () => {
			setViewport(window.innerWidth);
			if (window.innerWidth > narrowViewport) setOverlayOpen(false);
		};
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	const identity = issueView ? "issue" : comparisonIdentity(comparison);
	const jump = useReviewJump(activeDraft, {
		address,
		identity,
		path: selectedPath,
		interrupted: !!dialog || effectiveOverlayOpen,
		// Coordinated Refresh can leave the old file briefly idle between reads.
		settled: !refreshing && !changeSetData.refreshing && !analysis.isFetching,
		failed: analysis.isError || !!invalidSelection,
		pin,
		file:
			!!selectedPath &&
			!!changeAnalysis &&
			Object.hasOwn(changeAnalysis.nodes, selectedPath) &&
			!!changeAnalysis.nodes[selectedPath]?.kind &&
			!changeAnalysis?.diagnostics?.some((entry) => "path" in entry && entry.path === selectedPath),
	});
	function choose(next: Destination) {
		jump.cancel();
		navigation.choose(next);
	}
	const [copy, setCopy] = useState({ identity, message: "" });
	if (copy.identity !== identity) setCopy({ identity, message: "" });
	function reportCopy(message: string) {
		setCopy((current) => (current.identity === identity ? { identity, message } : current));
	}
	useEffect(() => {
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
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [effectiveOverlayOpen, address, dialog]);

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
			style={{ "--workspace-sidebar-width": `${rail.width}px` } as CSSProperties}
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

				<WorkspaceNotices
					drafts={drafts}
					activeDraft={activeDraft}
					reviewOpen={reviewOpen}
					jumpError={jump.error}
					onDismissJump={jump.cancel}
					copyError={copy.message}
					onDismissCopy={() => reportCopy("")}
				/>
				<ChangesReviewScope availableWidth={viewport - (!narrow && sidebarOpen ? rail.width : 0)}>
					{reviewOpen && (
						<ReviewDialog
							draft={activeDraft}
							seenOutcome={seenOutcome}
							mrVersion={mrVersion}
							workspaceName={workspace.data?.workspace.name ?? ""}
							onClose={() => {
								restoreOpener.current = reviewTrigger.current;
								setDialog(undefined);
							}}
							onJump={(comment) => {
								setDialog(undefined);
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
						<ChangesReview
							comparison={comparison}
							identity={identity}
							selectedPath={selectedPath}
							invalidSelection={!!invalidSelection}
							changeSetData={changeSetData}
							workspace={workspace.data}
							workspaceError={workspaceError}
							refreshing={refreshing}
							shortcutsBlocked={!!dialog || effectiveOverlayOpen}
							jump={jump}
							onPathInteraction={() => {
								jump.cancel();
								navigation.cancelReturn();
							}}
							onNavigate={onNavigate}
							onReset={() => navigation.navigate(workingChanges)}
							onCopyFeedback={reportCopy}
						/>
					)}
				</ChangesReviewScope>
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
			<ReviewDraftContext.Provider value={activeDraft}>{shell}</ReviewDraftContext.Provider>
		</WorkspaceNavigationScope>
	);
}
