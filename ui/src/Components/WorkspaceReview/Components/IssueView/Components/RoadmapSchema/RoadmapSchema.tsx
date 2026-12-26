import type { RoadmapDetailNode, RoadmapRootNode, RoadmapStructure } from "@forge/api-contract";
import type { CSSProperties, ReactNode } from "react";
import { InlineMarkdown } from "../../../MarkdownPreview/MarkdownPreview";
import styles from "./RoadmapSchema.module.css";

type Props = {
	structure: Extract<RoadmapStructure, { status: "valid" }>;
	open: ReadonlySet<number>;
	onToggle: (number: number) => void;
};

function Details({ items }: { items: readonly RoadmapDetailNode[] }) {
	return (
		<ul>
			{items.map((item) => (
				<li key={item.line}>
					<InlineMarkdown>{item.text}</InlineMarkdown>
					{item.children.length > 0 && <Details items={item.children} />}
				</li>
			))}
		</ul>
	);
}

export function RoadmapSchema({ structure, open, onToggle }: Props) {
	function level(items: readonly (RoadmapRootNode | RoadmapDetailNode)[], depth: number): ReactNode {
		const Heading = `h${Math.min(depth + 2, 6)}` as "h2" | "h3" | "h4" | "h5" | "h6";
		let digits = 3;
		const rows: ReactNode[] = [];
		let context: RoadmapDetailNode[] = [];
		function flushContext() {
			if (context.length) rows.push(<Details key={context[0]?.line} items={context} />);
			context = [];
		}
		for (const item of items) {
			if (item.kind === "detail") {
				context.push(item);
				continue;
			}
			flushContext();
			if (item.kind === "group") {
				rows.push(
					<section key={item.line} className={styles.group}>
						<Heading className={styles.heading}>
							<span>
								<InlineMarkdown>{item.title}</InlineMarkdown>
							</span>
						</Heading>
						{level(item.children, depth + 1)}
					</section>,
				);
				continue;
			}
			const number = String(item.number).padStart(2, "0");
			digits = Math.max(digits, number.length);
			const done = item.status === "done";
			const status = done ? "Done" : "Planned";
			const row = (
				<>
					<span className={styles.status} role="img" title={status} aria-label={status}>
						{done ? "✓" : "○"}
					</span>
					<span className={styles.number} title={`Chunk ${item.number}`}>
						{number}
					</span>
					<span className={styles.title}>
						<InlineMarkdown>{item.title}</InlineMarkdown>
					</span>
				</>
			);
			const expanded = open.has(item.number);
			rows.push(
				<div key={`chunk:${number}`} data-status={item.status}>
					{item.details.length ? (
						<>
							<button
								className={styles.row}
								type="button"
								aria-expanded={expanded}
								onClick={() => onToggle(item.number)}
							>
								{row}
							</button>
							{expanded && <Details items={item.details} />}
						</>
					) : (
						<div className={styles.row}>{row}</div>
					)}
				</div>,
			);
		}
		flushContext();
		return (
			<div className={styles.level} style={{ "--roadmap-number-width": `${digits}ch` } as CSSProperties}>
				{rows}
			</div>
		);
	}
	return (
		<div className={styles.schema}>
			{structure.intro.map((text, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: Static intro paragraphs can repeat and have no source IDs.
				<p key={index}>
					<InlineMarkdown>{text}</InlineMarkdown>
				</p>
			))}
			{level(structure.items, 0)}
		</div>
	);
}
