import type { CurrentIssueContext } from "@forge/api-contract";
import styles from "./CurrentIssue.module.css";

type Props = { context: CurrentIssueContext | undefined; failed: boolean };

export function CurrentIssue({ context, failed }: Props) {
	const text =
		context?.status === "selected"
			? context.issue.forgeDirectory
			: context?.status === "none"
				? "No current issue"
				: failed || context?.status === "unavailable"
					? "Current issue unavailable"
					: "Loading current issue…";
	const retained = context !== undefined && context.status !== "unavailable";
	const stale = retained && (failed || context.stale);
	const unavailable = failed || context?.status === "unavailable";
	return (
		<div
			className={styles.root}
			role="status"
			aria-label="Current issue"
			data-warning={unavailable || stale || undefined}
		>
			<span
				className={styles.directory}
				data-path={context?.status === "selected" || undefined}
				title={`${text}${stale ? " · Could not refresh current issue; showing the last accepted selection. Use Refresh to retry." : unavailable ? " · Use Refresh to retry." : ""}`}
			>
				{text}
			</span>
			{stale && <span className={styles.stale}>(stale)</span>}
		</div>
	);
}
