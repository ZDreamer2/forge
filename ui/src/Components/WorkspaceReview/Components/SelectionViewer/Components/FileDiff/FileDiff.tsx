import type {
	AnalysisWireNode,
	FileBaseline,
	HistoricalComparisonIdentity,
	WorkspaceFileContent,
	WorkspaceFileDiff,
} from "@forge/api-contract";
import { Button } from "@mantine/core";
import type { FileDiffMetadata, FileDiffOptions, FileOptions } from "@pierre/diffs";
import {
	createContext,
	type ReactElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { reportUnexpectedError } from "../../../../../../Lib/Report/Report";
import { type ComparisonSelection, sameHistoricalPin, workingChanges } from "../../../../Internal/comparisonSelection";
import { readPreference, savePreference } from "../../../../Internal/layoutPreferences";
import { useSelectedFile, useSelectedFileContent } from "../../../../Lib/ChangeSetData/ChangeSetData";
import { MarkdownPreview } from "../../../MarkdownPreview/MarkdownPreview";
import styles from "./FileDiff.module.css";
import type { TextObservation } from "./Internal/pierreAdapter";
import { createFileRenderer, createRenderer, prepareHighlight } from "./Internal/pierreRenderer";
import { type ContextPresentation, type ContextRequest, useDiffPresentation } from "./Internal/useDiffPresentation";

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
	return (
		<ModeContext.Provider value={{ mode, setMode, markdownMode, setMarkdownMode }}>{children}</ModeContext.Provider>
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
}: {
	comparison?: ComparisonSelection;
	pin?: HistoricalComparisonIdentity | undefined;
	path: string;
	summary: AnalysisWireNode;
	onRefresh?: () => void;
	onNavigatePath?: ((path: string) => void) | undefined;
}) {
	const { mode } = useContext(ModeContext);
	if (mode === "view") {
		return (
			<FullFileView path={path} summary={summary} comparison={comparison} pin={pin} onNavigatePath={onNavigatePath} />
		);
	}
	return <DiffView path={path} summary={summary} comparison={comparison} pin={pin} diffMode={mode} />;
}

function DiffView({
	path,
	summary,
	comparison,
	pin,
	diffMode,
}: {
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
					This file response does not match the {comparison.kind === "git-commits" ? "commit pair" : "saved diff"} in
					the change summary. Use Refresh in the workspace header.
				</p>
			)}
			{observation && (
				<>
					<ObservationFacts observation={observation} summary={summary} />
					{observation.kind === "text" ? (
						<TextDiff
							key={data.observation}
							observation={observation}
							diffMode={diffMode}
							complete={complete.data}
							contextRequest={{
								failed: complete.isError,
								pending: complete.isFetching,
								blocked: !file.isSuccess || file.isFetching,
							}}
							loadComplete={() => void data.loadComplete()}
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
}: {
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
					This file response does not match the {comparison.kind === "git-commits" ? "commit pair" : "saved diff"} in
					the change summary. Use Refresh in the workspace header.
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
										name={path}
										contents={observation.content}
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

type FileObservation = WorkspaceFileDiff | WorkspaceFileContent;

function observationLabel(observation: Exclude<FileObservation, { kind: "not_changed" | "unavailable" }>): string {
	const pin = observation.comparison;
	if (pin?.kind === "gitlab-mr") return `Historical observation of saved diff ${pin.versionId}.`;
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
	observation,
	diffMode,
	complete,
	contextRequest,
	loadComplete,
	reload,
}: {
	observation: TextObservation;
	diffMode: DiffMode;
	complete: WorkspaceFileDiff | undefined;
	contextRequest: ContextRequest;
	loadComplete: () => void;
	reload: () => void;
}) {
	const presentation = useDiffPresentation({ observation, complete, request: contextRequest });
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
			<DiffCanvas
				model={presentation.model}
				mode={diffMode}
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
	/* Compact spacing must still reserve Pierre's 4px change bar before the first digit. */
	@container (max-width: 160px) {
		[data-overflow="wrap"] [data-separator-content] { min-width: 0; }
		[data-overflow="wrap"] [data-column-number],
		[data-overflow="wrap"] [data-gutter-buffer] { padding-inline: 4px 0; }
		[data-overflow="wrap"] [data-line] { padding-inline: 0; }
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

function FullTextSurface({ name, contents, reload }: { name: string; contents: string; reload: () => void }) {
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
	return <FileCanvas name={name} contents={contents} onError={onRenderError} />;
}

function FileCanvas({
	name,
	contents,
	onError,
}: {
	name: string;
	contents: string;
	onError: (error: unknown) => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	useEffect(() => {
		let active = true;
		let renderer: ReturnType<typeof createFileRenderer> | undefined;
		const fail = (error: unknown) => {
			if (active) onError(error);
		};

		void prepareHighlight(name)
			.then(() => {
				if (!active || !host.current) return;
				renderer = createFileRenderer(fileRenderOptions, fail);
				renderer.render({ file: { name, contents }, containerWrapper: host.current });
			})
			.catch(fail);
		return () => {
			active = false;
			renderer?.cleanUp();
		};
	}, [name, contents, onError]);
	return <div className={styles.canvas} ref={host} />;
}

function DiffCanvas({
	model,
	mode,
	expandable,
	onRequestContext,
	onError,
}: {
	model: FileDiffMetadata;
	mode: DiffMode;
	expandable: boolean;
	onRequestContext: () => void;
	onError: (error: unknown) => void;
}) {
	const host = useRef<HTMLDivElement>(null);
	const instance = useRef<ReturnType<typeof createRenderer> | undefined>(undefined);
	const latest = useRef({ model, mode, expandable, onRequestContext });
	latest.current = { model, mode, expandable, onRequestContext };

	useEffect(() => {
		let active = true;
		let renderer: ReturnType<typeof createRenderer> | undefined;
		const fail = (error: unknown) => {
			if (active) onError(error);
		};

		void prepareHighlight(model.name)
			.then(() => {
				if (!active || !host.current) return;
				const current = latest.current;
				renderer = createRenderer(
					{ ...renderOptions, diffStyle: current.mode },
					fail,
					() => latest.current.onRequestContext(),
					current.expandable,
				);
				instance.current = renderer;
				renderer.render({ fileDiff: current.model, containerWrapper: host.current });
			})
			.catch(fail);
		return () => {
			active = false;
			renderer?.cleanUp();
			if (instance.current === renderer) instance.current = undefined;
		};
	}, [model.name, onError]);

	useEffect(() => {
		const renderer = instance.current;
		if (!renderer || !host.current) return;
		if (model.isPartial && !expandable) renderer.resetExpansion();
		renderer.setPresentation({ ...renderOptions, diffStyle: mode }, expandable);
		renderer.render({ fileDiff: model, containerWrapper: host.current, forceRender: true });
	}, [model, mode, expandable]);

	return <div className={styles.canvas} ref={host} />;
}
