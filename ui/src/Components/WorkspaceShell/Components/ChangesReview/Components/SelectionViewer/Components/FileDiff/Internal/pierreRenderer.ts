import {
	type FileDiffOptions,
	type FileDiffRenderProps,
	type FileOptions,
	type FileRenderProps,
	getFiletypeFromFileName,
	getSharedHighlighter,
	File as PierreFile,
	FileDiff as PierreFileDiff,
} from "@pierre/diffs";
import { commentGutter, type OpenComment } from "./commentGutter";
import { collapsedBaseToAdditionLine } from "./lineQuotes";

// Placeholder loader passed to Pierre so DiffHunksRenderer renders inline expand
// controls on partial diffs; ContainedDiff intercepts loadFilesIfNecessary so
// React/Query owns fetching, verification, and error recovery without mutating
// the short model in place.
const inlineContextLoader: NonNullable<FileDiffOptions<undefined, undefined>["loadDiffFiles"]> = () =>
	new Promise(() => {});

function toPierreDiffOptions(
	options: FileDiffOptions<undefined, undefined>,
	expandable: boolean,
): FileDiffOptions<undefined, undefined> {
	const { loadDiffFiles: _, ...rest } = options;
	return expandable
		? { ...rest, disableErrorHandling: true, loadDiffFiles: inlineContextLoader }
		: { ...rest, disableErrorHandling: true };
}

// The React wrapper does not expose the released renderer's asynchronous error
// callback. Keep that callback and queued render failures inside this file view.
class ContainedDiff extends PierreFileDiff {
	private readonly fail: (error: unknown) => void;
	private readonly onRequestContext: () => void;
	private readonly gutter: ReturnType<typeof commentGutter>;
	constructor(
		options: FileDiffOptions<undefined, undefined>,
		fail: (error: unknown) => void,
		onRequestContext: () => void,
		expandable: boolean,
		gutter: ReturnType<typeof commentGutter>,
	) {
		super(toPierreDiffOptions({ ...options, ...gutter.options }, expandable));
		this.fail = fail;
		this.onRequestContext = onRequestContext;
		this.gutter = gutter;
		this.hunksRenderer.onHighlightError = fail;
	}
	override render(input: FileDiffRenderProps<undefined>): boolean {
		try {
			return super.render(input);
		} catch (error) {
			this.fail(error);
			return false;
		}
	}
	override loadFilesIfNecessary(): void {
		if (this.getInputDiff()?.isPartial) this.onRequestContext();
	}
	setPresentation(options: FileDiffOptions<undefined, undefined>, expandable: boolean): void {
		this.setOptions(toPierreDiffOptions({ ...options, ...this.gutter.options }, expandable));
	}
	getContainer() {
		return this.fileContainer;
	}
	private unifiedIndex(side: "base" | "current", line: number) {
		return this.options.diffStyle === "unified"
			? this.getLineIndex(line, side === "base" ? "deletions" : "additions")?.[0]
			: undefined;
	}
	focusLine(side: "base" | "current", line: number) {
		this.gutter.focusLine(side, line, this.unifiedIndex(side, line));
	}
	revealLineForSide(side: "base" | "current", line: number) {
		const model = this.getRenderedDiff();
		if (!model) return;
		const addition = side === "base" ? collapsedBaseToAdditionLine(model, line) : line;
		if (addition !== undefined) this.revealLine(addition);
	}
	scrollToLine(side: "base" | "current", line: number) {
		this.gutter.scrollToLine(side, line, this.unifiedIndex(side, line));
	}
	resetExpansion(): void {
		this.hunksRenderer.setExpandedHunksMap(new Map());
	}
}

class ContainedFile extends PierreFile {
	readonly focusLine: ReturnType<typeof commentGutter>["focusLine"];
	readonly scrollToLine: ReturnType<typeof commentGutter>["scrollToLine"];
	private readonly fail: (error: unknown) => void;
	getContainer() {
		return this.fileContainer;
	}
	constructor(
		options: FileOptions<undefined, undefined>,
		fail: (error: unknown) => void,
		gutter: ReturnType<typeof commentGutter>,
	) {
		super({ ...options, ...gutter.options, disableErrorHandling: true });
		this.fail = fail;
		this.focusLine = gutter.focusLine;
		this.scrollToLine = gutter.scrollToLine;
		this.fileRenderer.onHighlightError = fail;
	}
	override render(input: FileRenderProps<undefined>): boolean {
		try {
			return super.render(input);
		} catch (error) {
			this.fail(error);
			return false;
		}
	}
}

export async function prepareHighlight(name: string) {
	await getSharedHighlighter({
		themes: ["github-light"],
		langs: ["text", getFiletypeFromFileName(name)],
		preferredHighlighter: "shiki-js",
	});
}

export function createRenderer(
	options: FileDiffOptions<undefined, undefined>,
	fail: (error: unknown) => void,
	onRequestContext: () => void,
	expandable: boolean,
	open?: OpenComment,
) {
	return new ContainedDiff(options, fail, onRequestContext, expandable, commentGutter(open));
}

export function createFileRenderer(
	options: FileOptions<undefined, undefined>,
	fail: (error: unknown) => void,
	open: OpenComment | undefined,
	side: "base" | "current",
) {
	return new ContainedFile(options, fail, commentGutter(open, side));
}
