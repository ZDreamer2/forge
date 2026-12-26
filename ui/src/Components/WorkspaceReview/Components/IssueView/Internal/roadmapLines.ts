import type { RoadmapDiagnostic } from "@forge/api-contract";

export function highlightLines(body: HTMLElement, diagnostics: readonly RoadmapDiagnostic[]) {
	const targets = new Map<number, HTMLElement>();
	const ranges = Array.from(body.querySelectorAll<HTMLElement>("[data-md-line]"), (element) => ({
		element,
		start: Number(element.dataset.mdLine),
		end: Number(element.dataset.mdLineEnd),
	}));
	for (const { line } of diagnostics) {
		let width = Infinity;
		// Document order visits parents first. Prefer their descendants on ties,
		// especially where a list, item and its leading text all start together.
		for (const { element, start, end } of ranges) {
			if (start > line || end < line) continue;
			const score = start === line ? -1 : end - start;
			if (score <= width) {
				width = score;
				targets.set(line, element);
			}
		}
	}
	for (const target of targets.values()) {
		target.dataset.invalidLine = "";
		target.tabIndex = -1;
	}
	return {
		targets,
		cleanup() {
			for (const target of targets.values()) {
				delete target.dataset.invalidLine;
				target.removeAttribute("tabindex");
			}
		},
	};
}
