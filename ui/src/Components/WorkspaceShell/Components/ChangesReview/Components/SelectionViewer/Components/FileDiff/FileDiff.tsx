import type {
	AnalysisWireNode,
	FileBaseline,
	HistoricalComparisonIdentity,
	WorkspaceFileContent,
	WorkspaceFileDiff,
} from "@forge/api-contract";
import { Button } from "@mantine/core";
import type { DiffLineAnnotation, FileDiffOptions, FileOptions } from "@pierre/diffs";
import {
	createContext,
	type ReactElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { reportUnexpectedError } from "../../../../../../../../Lib/Report/Report";
import {
	type ComparisonSelection,
	mrDiffLabel,
	sameHistoricalPin,
	workingChanges,
} from "../../../../../../Internal/comparisonSelection";
import { readPreference, savePreference } from "../../../../../../Internal/layoutPreferences";
import { useSelectedFile, useSelectedFileContent } from "../../../../../../Lib/ChangeSetData/ChangeSetData";
import { MarkdownPreview } from "../../../../../MarkdownPreview/MarkdownPreview";
import { InlineComment } from "./Components/InlineComment/InlineComment";
import styles from "./FileDiff.module.css";
import { ActiveFileContext, PublishFileContext, useObservedAnchors } from "./Internal/activeFileStale";
import type { AnchorEvaluation, FileObservation } from "./Internal/anchorEvaluation";
import type { TextObservation } from "./Internal/pierreAdapter";
import { createFileRenderer, createRenderer, prepareHighlight } from "./Internal/pierreRenderer";
import { type ContextPresentation, type ContextRequest, useDiffPresentation } from "./Internal/useDiffPresentation";
import { type CommentSource, useFileComments } from "./Internal/useFileComments";
import { type Jump, type JumpRequest, useDiffJump, useFileJump, useTextJump } from "./Internal/useFileJump";

const fileModes = ["unified", "split", "view"] as const;
const markdownModes = ["rendered", "raw"] as const;
type Mode = (typeof fileModes)[number];
type DiffMode = Exclude<Mode, "view">;
type MarkdownMode = (typeof markdownModes)[number];

const ModeContext = createContext<{
	mode: Mode;
	setMode: (mode: Mode) => void;
	markdownMode: MarkdownMode;
	setMarkdownMode: (mode: MarkdownMode) => void;
}>({
	mode: fileModes[0],
	setMode: () => {},
	markdownMode: markdownModes[0],
	setMarkdownMode: () => {},
});

function isMarkdownPath(path: string) {
	return /\.md$/i.test(path);
}

function useModePreference<T extends string>(key: string, modes: readonly [T, ...T[]]) {
	const [mode, setMode] = useState<T>(() => {
		const saved = readPreference(key);
		return modes.find((value) => value === saved) ?? modes[0];
	});
	function select(next: T) {
		setMode(next);
		savePreference(key, next);
	}
	return [mode, select] as const;
}

/** Mount once for a review; selection and observations reset the file session, not its mode preferences. */
export function FileDiffScope({ children }: { children: ReactNode }) {
	const [mode, setMode] = useModePreference("forge-file-view-mode", fileModes);
	const [markdownMode, setMarkdownMode] = useModePreference("forge-markdown-view-mode", markdownModes);
	const [active, publish] = useState<AnchorEvaluation>();
	return (
		<PublishFileContext.Provider value={publish}>
			<ActiveFileContext.Provider value={active}>
				<ModeContext.Provider value={{ mode, setMode, markdownMode, setMarkdownMode }}>{children}</ModeContext.Provider>
			</ActiveFileContext.Provider>
		</PublishFileContext.Provider>
	);
}

export function FileDiffMode() {
	const { mode, setMode } = useContext(ModeContext);
	return (
		<fieldset className={styles.mode} aria-label="File view mode">
			{fileModes.map((value) => (
				<button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>
					{value === "unified" ? "Unified" : value === "split" ? "Split" : "View"}
				</button>
			))}
		</fieldset>
	);
}

export function FileDiff({
	path,
	summary,
	comparison = workingChanges,
	pin,
	onNavigatePath,
	jumpRequest,
	onJumpResolved,
}: {
	jumpRequest?: JumpRequest | undefined;
	onJumpResolved?: ((occurrence: number, error?: string) => void) | undefined;
	comparison?: ComparisonSelection;
	pin?: HistoricalComparisonIdentity | undefined;
	path: string;
	summary: AnalysisWireNode;
	onRefresh?: () => void;
	onNavigatePath?: ((path: string) => void) | undefined;
}) {
	const preferences = useContext(ModeContext);
	const { crossing, jump } = useFileJump(jumpRequest, onJumpResolved, isMarkdownPath(path), preferences);
	if (crossing) return null;
	const props = { path, summary, comparison, pin, jump };
	return preferences.mode === "view" ? (
		<FullFileView {...props} onNavigatePath={onNavigatePath} />
	) : (
		<DiffView {...props} diffMode={preferences.mode} />
	);
}

function DiffView({
	path,
	summary,
	comparison,
	pin,
	diffMode,
	jump,
}: {
	jump: Jump | undefined;
	comparison: ComparisonSelection;
	pin?: HistoricalComparisonIdentity | undefined;
	path: string;
	summary: AnalysisWireNode;
	diffMode: DiffMode;
}) {
	const data = useSelectedFile(path, comparison);
	const { file, complete } = data;
	const historical = comparison.kind === "gitlab-mr" || comparison.kind === "git-commits";
	const mismatched =
		file.data && historical && (pin?.kind !== comparison.kind || !sameHistoricalPin(file.data.comparison, pin));
	const observation = mismatched ? undefined : file.data;
	const textJump = useTextJump(jump, file, observation);
	// TextDiff publishes the parsed (possibly hydrated) model instead.
	useObservedAnchors(comparison, path, file.data, file.isSuccess && !file.isFetching && observation?.kind !== "text");
	return (
		<section aria-label="File diff" className={styles.diff}>
			{file.isFetching && <p role="status">{file.data ? "Updating file…" : "Loading file…"}</p>}
			{file.isError && !mismatched && (
				<div role="alert">
					{observation ? "File diff is stale. " : ""}Could not load file.{" "}
					<Button size="compact-xs" variant="subtle" onClick={() => void data.reload()} disabled={file.isFetching}>
						Retry file
					</Button>
				</div>
			)}
			{mismatched && (
				<p role="alert">
					This file response does not match the {comparison.kind === "git-commits" ? "commit pair" : "MR diff"} in the
					change summary. Use Refresh in the workspace header.
				</p>
			)}
			{observation && (
				<>
					<ObservationFacts observation={observation} summary={summary} />
					{observation.kind === "text" ? (
						<TextDiff
							key={data.observation}
							observation={observation}
							comparison={comparison}
							jump={textJump}
							diffMode={diffMode}
							complete={complete.data}
							contextRequest={{
								failed: complete.isError,
								pending: complete.isFetching,
								blocked: !file.isSuccess || file.isFetching,
							}}
							loadComplete={data.loadComplete}
							reload={() => void data.reload()}
						/>
					) : (
						<p>{diffExplanation(observation)}</p>
					)}
				</>
			)}
		</section>
	);
}

function FullFileView({
	path,
	summary,
	comparison,
	pin,
	onNavigatePath,
	jump,
}: {
	jump: Jump | undefined;
	comparison: ComparisonSelection;
	pin?: HistoricalComparisonIdentity | undefined;
	path: string;
	summary: AnalysisWireNode;
	onNavigatePath?: ((path: string) => void) | undefined;
}) {
	const data = useSelectedFileContent(path, comparison);
	const { content } = data;
	const { markdownMode, setMarkdownMode } = useContext(ModeContext);
	const historical = comparison.kind === "gitlab-mr" || comparison.kind === "git-commits";
	const mismatched =
		content.data && historical && (pin?.kind !== comparison.kind || !sameHistoricalPin(content.data.comparison, pin));
	const observation = mismatched ? undefined : content.data;
	const textJump = useTextJump(jump, content, observation);
	const anchors = useObservedAnchors(comparison, path, content.data, content.isSuccess && !content.isFetching);
	const markdown = isMarkdownPath(path);
	return (
		<section aria-label="File view" className={styles.diff}>
			{content.isFetching && <p role="status">{content.data ? "Updating file…" : "Loading file…"}</p>}
			{content.isError && !mismatched && (
				<div role="alert">
					{observation ? "File content is stale. " : ""}Could not load file.{" "}
					<Button size="compact-xs" variant="subtle" onClick={() => void data.reload()} disabled={content.isFetching}>
						Retry file
					</Button>
				</div>
			)}
			{mismatched && (
				<p role="alert">
					This file response does not match the {comparison.kind === "git-commits" ? "commit pair" : "MR diff"} in the
					change summary. Use Refresh in the workspace header.
				</p>
			)}
			{observation && (
				<>
					<ObservationFacts observation={observation} summary={summary} />
					{observation.kind === "text" ? (
						<>
							{observation.side === "base" && (
								<p className={styles.deletedNotice} role="status">
									Deleted file — showing baseline content.
								</p>
							)}
							<div className={styles.viewCard}>
								{markdown && (
									<div className={styles.viewToolbar}>
										<span className={styles.viewToolbarLabel}>
											{markdownMode === "rendered" ? "Markdown preview" : "Markdown source"}
										</span>
										<fieldset className={styles.compactMode} aria-label="Markdown view">
											{markdownModes.map((value) => (
												<button
													key={value}
													type="button"
													aria-pressed={markdownMode === value}
													onClick={() => setMarkdownMode(value)}
												>
													{value === "rendered" ? "Rendered" : "Markdown"}
												</button>
											))}
										</fieldset>
									</div>
								)}
								{markdown && markdownMode === "rendered" ? (
									<MarkdownPreview
										key={data.observation}
										content={observation.content}
										filePath={path}
										onWorkspaceLink={onNavigatePath}
									/>
								) : (
									<FullTextSurface
										key={data.observation}
										source={{ observation, anchors, mode: "view" }}
										jump={textJump}
										reload={() => void data.reload()}
									/>
								)}
							</div>
						</>
					) : (
						<p>{contentExplanation(observation)}</p>
					)}
				</>
			)}
		</section>
	);
}

function diffExplanation(observation: WorkspaceFileDiff) {
	if (observation.kind === "not_changed") return "This entry is no longer changed. Refresh the change summary.";
	if (observation.kind === "unavailable")
		return `${observation.diagnostic.action} ${observation.path}: ${observation.diagnostic.message}`;
	if (observation.kind === "metadata_only")
		return "Metadata-only change. There are no text hunks (empty sides, rename or mode change).";
	if (observation.kind === "unsupported") {
		if (observation.reason === "binary") return "Binary file. A text diff is unavailable.";
		if (observation.reason === "encoding") return "This patch uses an unsupported text encoding.";
		return `This patch exceeds the text size limit${observation.limitBytes ? ` (${observation.limitBytes} bytes)` : ""}.`;
	}
	return "";
}

function contentExplanation(observation: WorkspaceFileContent) {
	if (observation.kind === "not_changed") return "This entry is no longer changed. Refresh the change summary.";
	if (observation.kind === "unavailable")
		return `${observation.diagnostic.action} ${observation.path}: ${observation.diagnostic.message}`;
	if (observation.kind === "unsupported") {
		if (observation.reason === "binary") return "Binary file. A text view is unavailable.";
		if (observation.reason === "encoding") return "This file uses an unsupported text encoding.";
		if (observation.reason === "non_text") return "This entry is not a viewable text file.";
		return `This file exceeds the text size limit${observation.limitBytes ? ` (${observation.limitBytes} bytes)` : ""}.`;
	}
	return "";
}

function baselineLabel(baseline: FileBaseline): string {
	switch (baseline.kind) {
		case "commit":
			return baseline.oid;
		case "empty-tree":
			return "Empty Git tree";
		case "synthetic":
			return `ChunkPlan ${baseline.planPath}`;
		case "unborn":
			return "unborn";
	}
}

function observationLabel(observation: Exclude<FileObservation, { kind: "not_changed" | "unavailable" }>): string {
	const pin = observation.comparison;
	if (pin?.kind === "gitlab-mr") return `Historical observation of ${mrDiffLabel(pin)}.`;
	if (pin?.kind === "git-commits") return `Historical observation of commit ${pin.head}.`;
	return observation.baseline.kind === "synthetic"
		? "Synthetic file observation."
		: "File responses are live observations.";
}

function ObservationFacts({ observation, summary }: { observation: FileObservation; summary: AnalysisWireNode }) {
	if (observation.kind === "not_changed") return null;
	if (observation.kind === "unavailable")
		return <p className={styles.notice}>Synthetic preview · ChunkPlan {observation.baseline.planPath}</p>;
	const differs =
		observation.changeKind !== summary.kind ||
		observation.from !== summary.from ||
		(summary.statistics !== undefined &&
			(observation.statistics.added !== summary.statistics.added ||
				observation.statistics.removed !== summary.statistics.removed ||
				observation.statistics.binary !== summary.statistics.binary)) ||
		(["base", "current"] as const).some((side) => {
			const fact = observation[side];
			const old = summary[side];
			return (
				(fact.present || fact.kind === "directory") !== !!old ||
				(!!old && (fact.path !== old.path || fact.kind !== old.kind || fact.codebase !== old.codebase))
			);
		});
	return (
		<>
			{observation.baseline.kind === "synthetic" && <p className={styles.notice}>Synthetic preview</p>}
			{differs && (
				<p className={styles.notice}>
					The analysis summary describes an older observation. Use Refresh in the workspace header.
				</p>
			)}
			<details className={styles.facts}>
				<summary>File observation</summary>
				<p>
					{observation.changeKind}
					{observation.from ? ` · Renamed from ${observation.from}` : ""} · Repository {observation.repo}
				</p>
				<dl>
					{(["base", "current"] as const).map((side) => {
						const fact = observation[side];
						return (
							<div key={side}>
								<dt>{side === "base" ? "Base" : "Current"}</dt>
								<dd>
									{fact.present ? fact.kind : fact.kind === "directory" ? "directory (no file payload)" : "Absent"} ·{" "}
									<code>{fact.path}</code>
									{fact.mode !== undefined ? ` · mode ${fact.mode}` : ""}
									{fact.codebase !== undefined
										? ` · Codebase ${observation.codebases[fact.codebase]?.id ?? fact.codebase}`
										: ""}
								</dd>
							</div>
						);
					})}
				</dl>
				<p>
					Baseline: {baselineLabel(observation.baseline)}. {observationLabel(observation)}
				</p>
			</details>
		</>
	);
}

function TextDiff({
	comparison,
	jump,
	observation,
	diffMode,
	complete,
	contextRequest,
	loadComplete,
	reload,
}: {
	comparison: ComparisonSelection;
	jump: Jump | undefined;
	observation: TextObservation;
	diffMode: DiffMode;
	complete: WorkspaceFileDiff | undefined;
	contextRequest: ContextRequest;
	loadComplete: () => Promise<unknown>;
	reload: () => void;
}) {
	const presentation = useDiffPresentation({ observation, complete, request: contextRequest });
	const ready = presentation.kind === "ready" ? presentation : undefined;
	const anchors = useObservedAnchors(comparison, observation.path, observation, !contextRequest.blocked, ready?.model);
	const landing = useDiffJump(jump, anchors, observation, ready?.context, contextRequest.pending, loadComplete);
	if (presentation.kind === "failed")
		return (
			<>
				<div role="alert">
					The diff could not be rendered.{" "}
					<Button size="compact-xs" variant="subtle" onClick={reload}>
						Reload file
					</Button>
					<Button size="compact-xs" variant="subtle" onClick={presentation.toggleFallback}>
						{presentation.fallback === "plain" ? "Hide plain patch" : "Show plain patch"}
					</Button>
				</div>
				{presentation.fallback === "plain" && (
					<section aria-label="Plain text patch">
						<pre className={styles.plainPatch}>{observation.patch}</pre>
					</section>
				)}
			</>
		);
	const expandable =
		presentation.context.kind === "inline" || presentation.context.kind === "retry"
			? presentation.context.expandable
			: false;
	return (
		<>
			<ContextControls context={presentation.context} loadComplete={loadComplete} reload={reload} />
			<Canvas
				source={{ model: presentation.model, mode: diffMode, observation, anchors }}
				jump={landing}
				expandable={expandable}
				onRequestContext={loadComplete}
				onError={presentation.onRenderError}
			/>
		</>
	);
}

function ContextControls({
	context,
	loadComplete,
	reload,
}: {
	context: ContextPresentation;
	loadComplete: () => void;
	reload: () => void;
}): ReactElement | null {
	switch (context.kind) {
		case "none":
			return null;
		case "changed":
			return (
				<p role="alert">
					The file changed since this short diff. This is an older observation.{" "}
					<Button size="compact-xs" variant="subtle" onClick={reload}>
						Reload file
					</Button>
				</p>
			);
		case "retry":
			return (
				<p role="alert">
					{context.reason === "size"
						? "Complete context exceeds the text size limit."
						: context.reason === "unavailable"
							? `Complete context is unavailable: ${context.message}`
							: "Could not load omitted context."}{" "}
					The short diff remains available.{" "}
					<Button size="compact-xs" variant="subtle" disabled={context.disabled} onClick={loadComplete}>
						Retry context
					</Button>
				</p>
			);
		case "inline":
			return context.pending ? <p role="status">Loading omitted context…</p> : null;
	}
}

const sharedPierreCss = `
	:host { --diffs-font-family: "JetBrains Mono", Consolas, monospace; --diffs-font-size: 12px; --diffs-line-height: 20px; color-scheme: light; }
	[data-column-number][role="button"] { padding-left: 24px; }
	[data-column-number][role="button"] [data-gutter-utility-slot] { left: 5px; right: auto; justify-content: flex-start; }
	[data-column-number][role="button"]:focus-visible { outline: 2px solid #196845; outline-offset: -2px; }
	[data-column-number][role="button"]:focus-visible:not(:has([data-gutter-utility-slot]))::after {
		content: '+'; position: absolute; left: 6px; color: #196845; font-weight: bold;
	}
	/* Compact spacing must still reserve Pierre's 4px change bar before the first digit. */
	@container (max-width: 160px) {
		[data-overflow="wrap"] [data-separator-content] { min-width: 0; }
		[data-overflow="wrap"] [data-column-number],
		[data-overflow="wrap"] [data-gutter-buffer] { padding-inline: 4px 0; }
		[data-overflow="wrap"] [data-line] { padding-inline: 0; }
		[data-overflow="wrap"] [data-column-number][role="button"] { padding-left: 13px; }
		[data-column-number][role="button"] [data-line-number-content] { min-width: 0; font-size: 10px; }
		[data-column-number][role="button"] [data-gutter-utility-slot] { transform: scale(.5); transform-origin: top left; top: 4px; }
		/* On narrow panes use the blank gutter beside each note, not just the remaining code width. */
		[data-line-annotation] { min-width: 0; z-index: 4; }
		[data-annotation-content] { margin-left: calc(100% - 100cqw + 2px); }
		[data-diff-type="split"] [data-annotation-content] { margin-left: calc(100% - 50cqw + 2px); }
	}
`;

const renderOptions: FileDiffOptions<undefined, undefined> = {
	disableErrorHandling: true,
	theme: "github-light",
	themeType: "light",
	preferredHighlighter: "shiki-js",
	disableFileHeader: true,
	hunkSeparators: "line-info-basic",
	overflow: "wrap",
	tokenizeMaxLineLength: 1000,
	tokenizeMaxLength: 100000,
	lineDiffType: "word-alt",
	unsafeCSS: `${sharedPierreCss}
		:host {
			--diffs-bg-deletion-emphasis-override: rgb(from var(--diffs-deletion-base) r g b / 32%);
			--diffs-bg-addition-emphasis-override: rgb(from var(--diffs-addition-base) r g b / 32%);
		}
	`,
};

const fileRenderOptions: FileOptions<undefined, undefined> = {
	disableErrorHandling: true,
	theme: "github-light",
	themeType: "light",
	preferredHighlighter: "shiki-js",
	disableFileHeader: true,
	overflow: "wrap",
	tokenizeMaxLineLength: 1000,
	tokenizeMaxLength: 100000,
	unsafeCSS: sharedPierreCss,
};

function FullTextSurface({
	source,
	jump,
	reload,
}: {
	source: Extract<CommentSource, { mode: "view" }>;
	jump: Jump | undefined;
	reload: () => void;
}) {
	const contents = source.observation.content;
	const [failed, setFailed] = useState<{ error: unknown; fallback: "message" | "plain" }>();
	const reported = useRef<{ error: unknown } | undefined>(undefined);
	useEffect(() => {
		if (failed && (!reported.current || reported.current.error !== failed.error)) {
			reported.current = { error: failed.error };
			reportUnexpectedError(failed.error);
		}
	}, [failed]);

	// memo-reason: FileCanvas retains its Pierre File instance across unrelated renders;
	// its error callback must remain stable so it does not tear down the Shadow DOM view.
	const onRenderError = useCallback((error: unknown) => {
		setFailed((previous) => previous ?? { error, fallback: "message" });
	}, []);

	const matched = jump && source.anchors.evaluate(jump.comment) === "match";
	useEffect(() => {
		if (!jump) return;
		if (failed) jump.resolve("The file could not be rendered.");
		else if (!matched) jump.resolve("The source no longer matches the quoted line.");
	});
	if (failed) {
		return (
			<>
				<div role="alert">
					The file could not be rendered.{" "}
					<Button size="compact-xs" variant="subtle" onClick={reload}>
						Reload file
					</Button>
					<Button
						size="compact-xs"
						variant="subtle"
						onClick={() =>
							setFailed((previous) =>
								previous ? { ...previous, fallback: previous.fallback === "message" ? "plain" : "message" } : previous,
							)
						}
					>
						{failed.fallback === "plain" ? "Hide plain text" : "Show plain text"}
					</Button>
				</div>
				{failed.fallback === "plain" && (
					<section aria-label="Plain text file">
						<pre className={styles.plainPatch}>{contents}</pre>
					</section>
				)}
			</>
		);
	}
	return <Canvas source={source} jump={matched ? jump : undefined} onError={onRenderError} />;
}

type Renderer = ReturnType<typeof createRenderer | typeof createFileRenderer>;

function Canvas({
	source,
	jump,
	expandable = false,
	onRequestContext,
	onError,
}: {
	source: CommentSource;
	jump: Jump | undefined;
	expandable?: boolean;
	onRequestContext?: () => void;
	onError: (error: unknown) => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	const [renderer, setRenderer] = useState<Renderer>();
	const renderFailed = useRef(false);
	const [container, setContainer] = useState<HTMLElement>();
	const { enabled, locked, slots, open, update, focus } = useFileComments(source);
	const latest = useRef({ source, expandable, onRequestContext, open });
	const name = source.observation.path;
	useLayoutEffect(() => {
		latest.current = { source, expandable, onRequestContext, open };
	});
	useEffect(() => {
		let active = true;
		let instance: Renderer | undefined;
		renderFailed.current = false;
		const fail = (error: unknown) => {
			if (!active) return;
			// A failed in-place repaint can leave the old portal focusable until React mounts the fallback.
			renderFailed.current = true;
			onError(error);
		};
		const trigger = enabled ? (side: "base" | "current", line: number) => latest.current.open(side, line) : undefined;
		void prepareHighlight(name)
			.then(() => {
				if (!active) return;
				const current = latest.current;
				instance =
					current.source.mode === "view"
						? createFileRenderer(fileRenderOptions, fail, trigger, current.source.observation.side)
						: createRenderer(
								{ ...renderOptions, diffStyle: current.source.mode },
								fail,
								() => latest.current.onRequestContext?.(),
								current.expandable,
								trigger,
							);
				setRenderer(instance);
			})
			.catch(fail);
		return () => {
			active = false;
			instance?.cleanUp();
			setRenderer(undefined);
			setContainer(undefined);
		};
	}, [name, onError, enabled]);

	// Pierre replaces the shadow tree when annotations change. Keep React's editors in the light DOM,
	// keyed by slot (not array index), and only send Pierre changes to the set of coordinates.
	const model = source.mode === "view" ? source.observation.content : source.model;
	const previous = useRef<
		{ renderer: Renderer; model: typeof model; mode: Mode; expandable: boolean; keys: string } | undefined
	>(undefined);
	useLayoutEffect(() => {
		const containerWrapper = host.current;
		if (!renderer || !containerWrapper) return;
		const last = previous.current;
		const mode = source.mode;
		const keys = Array.from(slots.keys()).sort().join(",");
		const changed =
			last?.renderer !== renderer || last.model !== model || last.mode !== mode || last.expandable !== expandable;
		if (changed || last.keys !== keys) {
			previous.current = { renderer, model, mode, expandable, keys };
			const active = document.activeElement;
			const coordinates = Array.from(slots.values(), (slot) => slot.coordinate);
			if ("setPresentation" in renderer && source.mode !== "view") {
				if (changed && last?.renderer === renderer) {
					if (source.model.isPartial && !expandable) renderer.resetExpansion();
					renderer.setPresentation({ ...renderOptions, diffStyle: source.mode }, expandable);
				}
				renderer.render({
					fileDiff: source.model,
					containerWrapper,
					forceRender: changed,
					lineAnnotations: coordinates.filter((item): item is DiffLineAnnotation => "side" in item),
				});
			} else if (!("setPresentation" in renderer) && source.mode === "view") {
				renderer.render({
					file: { name, contents: source.observation.content },
					containerWrapper,
					lineAnnotations: coordinates,
				});
			}
			setContainer(renderer.getContainer());
			if (active instanceof HTMLElement && container?.contains(active) && document.activeElement !== active)
				active.focus({ preventScroll: true });
		}
		const request = focus.current;
		if (!request || !container) return;
		focus.current = null;
		if (request.target === "editor")
			container.querySelector<HTMLTextAreaElement>(`[slot="${request.slot}"] textarea`)?.focus();
		else renderer.focusLine(request.side, request.line);
	});
	useEffect(() => {
		if (!jump || !renderer || !container || renderFailed.current || renderer.getContainer() !== container) return;
		const { side, line, id } = jump.comment;
		const slot = Array.from(slots).find(([, item]) => item.comment.id === id)?.[0];
		try {
			if ("revealLineForSide" in renderer) renderer.revealLineForSide(side, line);
			if (renderFailed.current) return;
			renderer.scrollToLine(side, line);
			// An annotation can already be in the light DOM while its row is collapsed.
			// Only a focusable projection proves the jump actually landed.
			const target = slot && container.querySelector<HTMLElement>(`[slot="${slot}"] [data-comment-target]`);
			if (target) {
				target.focus({ preventScroll: true });
				if (document.activeElement === target) return jump.resolve();
			}
			jump.resolve("The comment could not be shown.");
		} catch (error) {
			onError(error);
		}
	});
	return (
		<>
			<div className={styles.canvas} ref={host} />
			{container &&
				Array.from(slots, ([slot, { comment }]) =>
					createPortal(
						<div data-annotation-slot="" slot={slot}>
							<InlineComment
								comment={comment}
								locked={locked}
								open={() => open(comment.side, comment.line)}
								update={(text, editing) => update(comment, text, editing)}
							/>
						</div>,
						container,
						slot,
					),
				)}
		</>
	);
}
