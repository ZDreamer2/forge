import type { WorkspaceIdentity } from "@forge/api-contract";
import { Button } from "@mantine/core";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type ComparisonSelection, comparisonLabel } from "../../Internal/comparisonSelection";
import { changesBounds, readPreference, savePreference, usePaneWidth } from "../../Internal/layoutPreferences";
import { modalSelector } from "../../Internal/modal";
import type { useReviewJump } from "../../Internal/useReviewJump";
import type { useChangeSetAnalysis } from "../../Lib/ChangeSetData/ChangeSetData";
import styles from "./ChangesReview.module.css";
import { ChangesNavigator } from "./Components/ChangesNavigator/ChangesNavigator";
import { SelectionViewer, SelectionViewerScope } from "./Components/SelectionViewer/SelectionViewer";
import { analyzeChanges, importanceOf, initialFilters, resolveSelection } from "./Internal/changeAnalysis";
import type { PathRequest } from "./Internal/pathRequest";
import { analyzeSignals } from "./Internal/signalAnalysis";

function usePreferences(availableWidth: number) {
	const [filters, setFilters] = useState(initialFilters);
	const [showFolderCounters, setShowFolderCounters] = useState(
		() => readPreference("forge-folder-counters") === "true",
	);
	function toggleFolderCounters() {
		const visible = !showFolderCounters;
		setShowFolderCounters(visible);
		savePreference("forge-folder-counters", visible);
	}
	const changes = usePaneWidth("forge-sidebar-width", changesBounds(availableWidth));
	return { filters, setFilters, showFolderCounters, toggleFolderCounters, changes };
}
const Preferences = createContext<ReturnType<typeof usePreferences> | null>(null);

// Keep session preferences across destination switches even when storage is unavailable.
export function ChangesReviewScope({ availableWidth, children }: { availableWidth: number; children: ReactNode }) {
	const preferences = usePreferences(availableWidth);
	return (
		<Preferences.Provider value={preferences}>
			<SelectionViewerScope>{children}</SelectionViewerScope>
		</Preferences.Provider>
	);
}

type ScopedPathRequest = PathRequest & { comparison: string; jumpSequence: number; reveal: boolean };
type Props = {
	comparison: ComparisonSelection;
	identity: string;
	selectedPath: string | undefined;
	invalidSelection: boolean;
	changeSetData: ReturnType<typeof useChangeSetAnalysis>;
	workspace: WorkspaceIdentity | undefined;
	workspaceError: ReactNode;
	refreshing: boolean;
	shortcutsBlocked: boolean;
	jump: Pick<ReturnType<typeof useReviewJump>, "sequence" | "request" | "resolve">;
	onPathInteraction: () => void;
	onNavigate: (path: string | undefined) => void;
	onReset: () => void;
	onCopyFeedback: (message: string) => void;
};
export function ChangesReview({
	comparison,
	identity,
	selectedPath,
	invalidSelection,
	changeSetData,
	workspace,
	workspaceError,
	refreshing,
	shortcutsBlocked,
	jump,
	onPathInteraction,
	onNavigate,
	onReset,
	onCopyFeedback,
}: Props) {
	const preferences = useContext(Preferences);
	if (!preferences) throw new Error("ChangesReview requires ChangesReviewScope");
	const { filters, setFilters, showFolderCounters, toggleFolderCounters, changes } = preferences;
	const { analysis, pin } = changeSetData;
	const changeAnalysis = invalidSelection ? undefined : analysis.data;
	// memo-reason: canonical subtree and repository summaries traverse all entries;
	// divider drags and clipboard acknowledgements must reuse the same derived facts.
	const review = useMemo(
		() => analyzeChanges(changeAnalysis, workspace, filters),
		[changeAnalysis, workspace, filters],
	);

	// memo-reason: signal indexing traverses canonical nodes; filter and layout changes reuse it.
	const signals = useMemo(() => analyzeSignals(changeAnalysis), [changeAnalysis]);

	const [request, setRequest] = useState<ScopedPathRequest>();
	const requestOccurrence = useRef(0);
	// Retire both commands before child effects can consume them, including on a same-comparison jump.
	if (request && (request.comparison !== identity || request.jumpSequence !== jump.sequence)) setRequest(undefined);
	const copyAttempt = useRef(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: retire writes on every comparison exit, even A → B → A.
	useLayoutEffect(
		() => () => {
			++copyAttempt.current;
		},
		[identity],
	);
	function inspect(path: string, reveal = false) {
		onPathInteraction();
		setRequest({
			path,
			occurrence: ++requestOccurrence.current,
			comparison: identity,
			jumpSequence: jump.sequence,
			reveal,
		});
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
		onPathInteraction();
		setRequest(undefined);
		onNavigate(!copy && path === selectedPath ? undefined : path);
		if (copy) copyPath(path);
		else {
			++copyAttempt.current;
			onCopyFeedback("");
		}
	}

	function copyPath(path: string) {
		onCopyFeedback("");
		const attempt = ++copyAttempt.current;
		void (async () => {
			try {
				await navigator.clipboard.writeText(path);
			} catch {
				if (attempt === copyAttempt.current) onCopyFeedback("Could not copy path. Clipboard access is unavailable.");
			}
		})();
	}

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

	const copySelected = useEffectEvent(() => {
		if (copyablePath) copyPath(copyablePath);
	});
	useEffect(() => {
		const isEditable = (element: EventTarget | null): boolean => {
			if (!(element instanceof HTMLElement)) return false;
			const tag = element.tagName;
			return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable;
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				!event.shiftKey ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				!(event.code === "Backquote" || (!event.code && (event.key === "~" || event.key === "`")))
			) {
				return;
			}
			if (shortcutsBlocked || document.querySelector(modalSelector)) return;
			if (isEditable(event.target) || isEditable(document.activeElement)) return;
			if (!copyablePath) return;
			event.preventDefault();
			copySelected();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [copyablePath, shortcutsBlocked]);

	return (
		<main className={styles.review} style={{ "--sidebar-width": `${changes.width}px` } as React.CSSProperties}>
			<ChangesNavigator
				showFolderCounters={showFolderCounters}
				onToggleFolderCounters={toggleFolderCounters}
				comparisonKey={identity}
				recovery={
					<>
						{invalidSelection ? (
							<div role="alert">
								Invalid comparison or selection address.{" "}
								<Button size="compact-xs" onClick={onReset}>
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
				analysis={changeAnalysis}
				identity={workspace}
				filters={filters}
				onFiltersChange={setFilters}
				selectedPath={selectedPath}
				onSelect={select}
				signals={signals}
				onInspect={inspect}
				revealRequest={request?.reveal ? request : undefined}
			/>
			<hr {...changes.divider} className={styles.divider} aria-label="Resize changes sidebar" />

			<div className={styles.details}>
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
						inspectionRequest={request}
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
	);
}
