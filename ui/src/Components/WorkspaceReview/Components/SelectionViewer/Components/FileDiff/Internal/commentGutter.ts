import type { PostRenderPhase } from "@pierre/diffs";
import styles from "../FileDiff.module.css";

type Side = "base" | "current";
export type OpenComment = (side: Side, line: number) => void;

export function commentGutter(open: OpenComment | undefined, fileSide?: Side) {
	let cells: HTMLElement[] = [];
	let current: HTMLElement | undefined;
	function side(cell: HTMLElement): Side {
		return (
			fileSide ?? (cell.dataset.lineType === "change-deletion" || cell.closest("[data-deletions]") ? "base" : "current")
		);
	}
	function select(cell: HTMLElement | undefined) {
		if (current) current.tabIndex = -1;
		current = cell;
		if (cell) cell.tabIndex = 0;
	}
	function activate(cell: HTMLElement) {
		select(cell);
		open?.(side(cell), Number(cell.dataset.columnNumber));
	}
	function keydown(event: Event) {
		if (
			!(event instanceof KeyboardEvent) ||
			!(event.target instanceof HTMLElement) ||
			!event.target.hasAttribute("data-column-number")
		)
			return;
		const cell = event.target;
		const index = cells.indexOf(cell);
		let next: number;
		switch (event.key) {
			case "Enter":
			case " ":
				event.preventDefault();
				activate(cell);
				return;
			case "ArrowUp":
			case "ArrowLeft":
				next = index - 1;
				break;
			case "ArrowDown":
			case "ArrowRight":
				next = index + 1;
				break;
			case "Home":
				next = 0;
				break;
			case "End":
				next = cells.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		select(cells[next] ?? cell);
		current?.focus();
	}
	function onPostRender(host: HTMLElement, _instance: unknown, phase: PostRenderPhase) {
		const root = host.shadowRoot;
		if (!root) return;
		if (phase === "unmount") {
			root.removeEventListener("keydown", keydown);
			cells = [];
			current = undefined;
			return;
		}
		if (phase === "mount") root.addEventListener("keydown", keydown);
		cells = Array.from(root.querySelectorAll<HTMLElement>("[data-column-number]"));
		for (const cell of cells) {
			cell.tabIndex = -1;
			cell.setAttribute("role", "button");
			cell.setAttribute(
				"aria-label",
				`Comment on ${side(cell) === "base" ? "Before " : ""}L${cell.dataset.columnNumber}`,
			);
		}
		select(
			cells.find(
				(cell) => current && side(cell) === side(current) && cell.dataset.columnNumber === current.dataset.columnNumber,
			) ?? cells[0],
		);
	}
	function locateLine(target: Side, line: number, unifiedIndex?: number) {
		// Unified context displays the current number even for a slotted Before comment.
		return cells.find((cell) =>
			unifiedIndex !== undefined
				? Number(cell.dataset.lineIndex?.split(",")[0]) === unifiedIndex
				: side(cell) === target && Number(cell.dataset.columnNumber) === line,
		);
	}
	function focusLine(target: Side, line: number, unifiedIndex?: number) {
		const cell = locateLine(target, line, unifiedIndex);
		if (!cell) return;
		select(cell);
		cell.focus({ preventScroll: true });
	}
	return {
		focusLine,
		scrollToLine(target: Side, line: number, unifiedIndex?: number) {
			locateLine(target, line, unifiedIndex)?.scrollIntoView({ block: "center" });
		},
		options: !open
			? {}
			: {
					onPostRender,
					onLineNumberClick: ({ numberElement }: { numberElement: HTMLElement }) => activate(numberElement),
					enableGutterUtility: true,
					renderGutterUtility: () => {
						const indicator = document.createElement("span");
						indicator.setAttribute("aria-hidden", "true");
						indicator.className = styles.add ?? "";
						indicator.textContent = "+";
						return indicator;
					},
				},
	};
}
