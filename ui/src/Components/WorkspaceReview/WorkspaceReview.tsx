import type { GitLabMrSelection } from "@forge/api-contract";
import { Button, Tooltip } from "@mantine/core";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { ChangesNavigator } from "./Components/ChangesNavigator/ChangesNavigator";
import { ComparisonPicker } from "./Components/ComparisonPicker/ComparisonPicker";
import { CurrentIssue } from "./Components/CurrentIssue/CurrentIssue";
import { SelectionViewer, SelectionViewerScope } from "./Components/SelectionViewer/SelectionViewer";
import { ServerSwitcher } from "./Components/ServerSwitcher/ServerSwitcher";
import emblem from "./Internal/Assets/forge-emblem.svg";
import { analyzeChanges, importanceOf, initialFilters, resolveSelection } from "./Internal/changeAnalysis";
import {
	type ComparisonSelection,
	comparisonIdentity,
	comparisonLabel,
	workingChanges,
} from "./Internal/comparisonSelection";
import type { PathRequest } from "./Internal/pathRequest";
import { analyzeSignals } from "./Internal/signalAnalysis";
import { useChangeSetAnalysis } from "./Lib/ChangeSetData/ChangeSetData";
import { useChunkPlans } from "./Lib/ChunkPlansData/ChunkPlansData";
import { useCurrentIssue } from "./Lib/CurrentIssueData/CurrentIssueData";
import { useLocalConfigurationActions } from "./Lib/LocalConfigurationData/LocalConfigurationData";
import { useWorkspaceIdentity } from "./Lib/WorkspaceData/WorkspaceData";
import styles from "./WorkspaceReview.module.css";

export type { ComparisonSelection };

type ScopedPathRequest = PathRequest & { comparison: string };

type Props = {
	comparison?: ComparisonSelection;
	onComparisonChange?: (selection: ComparisonSelection) => void;
	selectedPath?: string | undefined;
	invalidSelection?: boolean | undefined;
	address?: string | undefined;
	onNavigate: (path: string | undefined, replace?: boolean) => void;
};

export function WorkspaceReview({
	selectedPath,
	invalidSelection,
	onNavigate,
	comparison = workingChanges,
	onComparisonChange,
	address,
}: Props) {
	const workspaceData = useWorkspaceIdentity();
	const changeSetData = useChangeSetAnalysis(comparison, !invalidSelection);
	const chunkPlans = useChunkPlans();
	const issueData = useCurrentIssue();
	const configuration = useLocalConfigurationActions();
	const { workspace } = workspaceData;
	const { analysis, pin } = changeSetData;
	const [resolvedLink, setResolvedLink] = useState<{ identity: string; link: string }>();
	const changeAnalysis = invalidSelection ? undefined : analysis.data;
	const [refreshing, setRefreshing] = useState(false);
	const updating =
		refreshing ||
		workspaceData.updating ||
		changeSetData.updating ||
		issueData.isFetching ||
		configuration.savingIssue ||
		configuration.reloading;
	const [filters, setFilters] = useState(initialFilters);
	const [showFolderCounters, setShowFolderCounters] = useState(() => {
		try {
			return localStorage.getItem("forge-folder-counters") === "true";
		} catch {
			return false;
		}
	});
	function toggleFolderCounters() {
		const visible = !showFolderCounters;
		setShowFolderCounters(visible);
		try {
			localStorage.setItem("forge-folder-counters", String(visible));
		} catch {
			// The session preference survives even when browser storage is unavailable.
		}
	}
	const [inspectionRequest, setInspectionRequest] = useState<ScopedPathRequest>();
	const [revealRequest, setRevealRequest] = useState<ScopedPathRequest>();
	const requestOccurrence = useRef(0);
	const [copyFeedback, setCopyFeedback] = useState("");
	const copyAttempt = useRef(0);
	const [viewport, setViewport] = useState(() => window.innerWidth);
	const [sidebarWidth, setSidebarWidth] = useState(() => {
		try {
			const saved = Number(window.localStorage.getItem("forge-sidebar-width"));
			return Number.isFinite(saved) && saved > 0 ? saved : Math.max(480, window.innerWidth * 0.4);
		} catch {
			return Math.max(480, window.innerWidth * 0.4);
		}
	});
	const sidebarMin = Math.min(240, Math.floor(viewport * 0.55));
	const sidebarMax = Math.max(sidebarMin, viewport - 5 - Math.min(360, viewport * 0.4));
	const width = Math.max(sidebarMin, Math.min(sidebarMax, sidebarWidth));
	// memo-reason: canonical subtree and repository summaries traverse all entries;
	// divider drags and clipboard acknowledgements must reuse the same derived facts.
	const review = useMemo(
		() => analyzeChanges(changeAnalysis, workspace.data, filters),
		[changeAnalysis, workspace.data, filters],
	);

	// memo-reason: signal indexing traverses canonical nodes; filter and layout changes reuse it.
	const signals = useMemo(() => analyzeSignals(changeAnalysis), [changeAnalysis]);

	useEffect(() => {
		const resize = () => setViewport(window.innerWidth);
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	const identity = comparisonIdentity(comparison);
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

	function resizeSidebar(next: number) {
		const preferred = Math.max(sidebarMin, Math.min(sidebarMax, next));
		setSidebarWidth(preferred);
		try {
			window.localStorage.setItem("forge-sidebar-width", String(preferred));
		} catch {
			// Storage can be unavailable; the current view must still resize.
		}
	}

	function inspect(path: string, reveal = false) {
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
			if (
				!event.ctrlKey ||
				event.altKey ||
				event.shiftKey ||
				event.metaKey ||
				!(event.code === "Backquote" || (!event.code && event.key === "`"))
			) {
				return;
			}
			if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return;
			if (isEditable(event.target) || isEditable(document.activeElement)) return;
			if (!copyablePath) return;
			event.preventDefault();
			copyPathRef.current(copyablePath);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [copyablePath]);

	function openMr(selection: GitLabMrSelection, link: string) {
		const next = comparisonIdentity(selection);
		setResolvedLink({ identity: next, link });
		onComparisonChange?.(selection);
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

	return (
		<main className={styles.review} style={{ "--sidebar-width": `${width}px` } as CSSProperties}>
			<header className={styles.header} data-workspace-header>
				<img className={styles.emblem} src={emblem} alt="Forge" width={34} height={36} />
				<ServerSwitcher
					workspaceIdentity={
						<h1 className={styles.identity} title={workspace.data?.workspace.root}>
							{workspace.data?.workspace.name ?? "Workspace"}
						</h1>
					}
				/>
				<CurrentIssue
					context={issueData.data}
					failed={issueData.isError || issueData.reloadFailed}
					saving={configuration.savingIssue}
					reloading={configuration.reloading}
					onSelect={configuration.selectIssue}
				/>
				<Tooltip
					label={
						<ul className={styles.shortcuts}>
							<li>
								<kbd>Click name</kbd>
								<span>Select or clear selection</span>
							</li>
							<li>
								<kbd>Ctrl+Click name</kbd>
								<span>Select and copy path</span>
							</li>
							<li>
								<kbd>Ctrl + `</kbd>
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

			<ChangesNavigator
				showFolderCounters={showFolderCounters}
				onToggleFolderCounters={toggleFolderCounters}
				comparisonKey={identity}
				comparisonControl={
					<ComparisonPicker
						selection={comparison}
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
						onSelect={(selection) => onComparisonChange?.(selection)}
						onRetry={() => void chunkPlans.refresh()}
					/>
				}
				recovery={
					<>
						{invalidSelection ? (
							<div role="alert">
								Invalid comparison or selection address.{" "}
								<Button size="compact-xs" onClick={() => onComparisonChange?.(workingChanges)}>
									Working Changes
								</Button>
							</div>
						) : analysis.isError ? (
							<div className={styles.analysisError} role="alert">
								{analysis.data ? "Change summary is stale. " : ""}
								{changeSetData.localUnavailable ? (
									<>
										{comparisonLabel(comparison)} is unavailable. If Git objects are missing, fetch them locally outside
										Forge before retrying.{" "}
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
								<span>Change comparison using the selector.</span>
							</div>
						) : analysis.isFetching && !refreshing ? (
							<p role="status">{analysis.data ? "Updating…" : "Loading changes…"}</p>
						) : null}
						{workspace.isError && (
							<div role="alert">
								{workspace.data ? "Workspace identity is stale. " : ""}Could not load workspace identity.{" "}
								<Button size="compact-xs" onClick={() => void workspaceData.refresh()}>
									Retry workspace
								</Button>
							</div>
						)}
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
				onRefresh={() => void refresh()}
				updating={updating}
				refreshing={refreshing}
			/>
			<hr
				className={styles.divider}
				tabIndex={0}
				aria-label="Resize changes sidebar"
				aria-orientation="vertical"
				aria-valuemin={sidebarMin}
				aria-valuemax={sidebarMax}
				aria-valuenow={Math.round(width)}
				onPointerDown={(event) => {
					event.currentTarget.setPointerCapture(event.pointerId);
					event.preventDefault();
				}}
				onPointerMove={(event) => {
					if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeSidebar(event.clientX);
				}}
				onPointerUp={(event) => {
					if (event.currentTarget.hasPointerCapture(event.pointerId))
						event.currentTarget.releasePointerCapture(event.pointerId);
				}}
				onKeyDown={(event) => {
					if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
						event.preventDefault();
						resizeSidebar(width + (event.key === "ArrowLeft" ? -20 : 20));
					}
				}}
			/>
			<SelectionViewerScope>
				<div className={styles.details}>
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
			</SelectionViewerScope>
		</main>
	);
}
