import { Button, Tooltip } from "@mantine/core";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { ChangesNavigator } from "./Components/ChangesNavigator/ChangesNavigator";
import { CurrentIssue } from "./Components/CurrentIssue/CurrentIssue";
import { SelectionViewer } from "./Components/SelectionViewer/SelectionViewer";
import { ServerSwitcher } from "./Components/ServerSwitcher/ServerSwitcher";
import emblem from "./Internal/Assets/forge-emblem.svg";
import { analyzeChanges, importanceOf, initialFilters, resolveSelection } from "./Internal/changeAnalysis";
import type { PathRequest } from "./Internal/pathRequest";
import { analyzeSignals } from "./Internal/signalAnalysis";
import { useChangeSetAnalysis } from "./Lib/ChangeSetData/ChangeSetData";
import { useCurrentIssue } from "./Lib/CurrentIssueData/CurrentIssueData";
import { useReloadLocalConfiguration } from "./Lib/LocalConfigurationData/LocalConfigurationData";
import { useWorkspaceIdentity } from "./Lib/WorkspaceData/WorkspaceData";
import styles from "./WorkspaceReview.module.css";

type Props = {
	selectedPath?: string | undefined;
	invalidSelection?: boolean | undefined;
	onNavigate: (path: string | undefined, replace?: boolean) => void;
};

export function WorkspaceReview({ selectedPath, invalidSelection, onNavigate }: Props) {
	const workspaceData = useWorkspaceIdentity();
	const changeSetData = useChangeSetAnalysis();
	const issueData = useCurrentIssue();
	const configurationReload = useReloadLocalConfiguration();
	const { workspace } = workspaceData;
	const { analysis } = changeSetData;
	const updating =
		workspaceData.updating || changeSetData.updating || issueData.isFetching || configurationReload.isPending;
	const [filters, setFilters] = useState(initialFilters);
	const [inspectionRequest, setInspectionRequest] = useState<PathRequest>();
	const [revealRequest, setRevealRequest] = useState<PathRequest>();
	const requestOccurrence = useRef(0);
	const [notice, setNotice] = useState("");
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
		() => analyzeChanges(analysis.data, workspace.data, filters),
		[analysis.data, workspace.data, filters],
	);

	// memo-reason: signal indexing traverses canonical nodes; filter and layout changes reuse it.
	const signals = useMemo(() => analyzeSignals(analysis.data), [analysis.data]);

	useEffect(() => {
		const resize = () => setViewport(window.innerWidth);
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	useEffect(() => {
		if (invalidSelection) {
			setNotice("Invalid selection address. Use a normalized workspace-relative path, or . for the root.");
			onNavigate(undefined, true);
		} else if (
			selectedPath !== undefined &&
			workspace.isSuccess &&
			analysis.isSuccess &&
			!updating &&
			!resolveSelection(review, selectedPath)
		) {
			setNotice(`Selection is unavailable: ${selectedPath}. It may have disappeared since the previous observation.`);
			onNavigate(undefined, true);
		}
	}, [invalidSelection, selectedPath, workspace.isSuccess, analysis.isSuccess, updating, review, onNavigate]);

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
		const request = { path, occurrence: ++requestOccurrence.current };
		setInspectionRequest(request);
		setRevealRequest(reveal ? request : undefined);
		setNotice("");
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
		setNotice("");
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

	const selectedEntry = selectedPath ? review.subjects.get(selectedPath)?.node : undefined;
	const refreshComparison = () => changeSetData.refresh(selectedEntry?.kind ? selectedPath : undefined);
	const refresh = () =>
		Promise.allSettled([workspaceData.refresh(), refreshComparison(), configurationReload.mutateAsync()]);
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
				<CurrentIssue context={issueData.data} failed={issueData.isError || configurationReload.isError} />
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
			<div className={styles.feedback}>
				{updating && <p role="status">{workspace.data || analysis.data ? "Updating…" : "Loading workspace…"}</p>}
				{workspace.isError && (
					<div role="alert">
						{workspace.data ? "Workspace identity is stale. " : ""}Could not load workspace identity.{" "}
						<Button
							size="compact-xs"
							variant="subtle"
							disabled={workspace.isFetching}
							onClick={() => void workspaceData.refresh()}
						>
							Retry workspace
						</Button>
					</div>
				)}
				{analysis.isError && (
					<div role="alert">
						{analysis.data ? "Change summary is stale. " : ""}Could not load change summary.{" "}
						<Button
							size="compact-xs"
							variant="subtle"
							disabled={analysis.isFetching}
							onClick={() => void changeSetData.refresh()}
						>
							Retry changes
						</Button>
					</div>
				)}
				{notice && <p role="status">{notice}</p>}
				{copyFeedback && <p role="status">{copyFeedback}</p>}
			</div>
			<ChangesNavigator
				review={review}
				analysis={analysis.data}
				identity={workspace.data}
				filters={filters}
				onFiltersChange={setFilters}
				selectedPath={selectedPath}
				onSelect={select}
				signals={signals}
				onInspect={inspect}
				revealRequest={revealRequest}
				onRefresh={() => void refresh()}
				updating={updating}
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
			<div className={styles.details}>
				{analysis.data ? (
					<SelectionViewer
						onRefreshSummary={() => void refreshComparison()}
						review={review}
						selectedPath={selectedPath}
						codebases={analysis.data.codebases}
						guidance={analysis.data.guidance}
						onCopyPath={copyPath}
						signals={signals}
						inspectionRequest={inspectionRequest}
						onInspect={inspect}
						onSourceNavigate={inspect}
						onFolderNavigate={(path) => {
							if (path !== selectedPath) select(path, false);
						}}
						onReveal={(path) => inspect(path, true)}
					/>
				) : (
					<p>Waiting for change analysis.</p>
				)}
			</div>
		</main>
	);
}
