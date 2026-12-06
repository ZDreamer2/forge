import type { ChunkPlanCatalog, GitLabMrSelection, WorkspaceIdentity } from "@forge/api-contract";
import { Button, Menu } from "@mantine/core";
import { useRef, useState } from "react";
import { type ComparisonSelection, comparisonLabel } from "../../Internal/comparisonSelection";
import styles from "./ComparisonPicker.module.css";
import { OpenCommits } from "./Components/OpenCommits/OpenCommits";
import { OpenMergeRequest } from "./Components/OpenMergeRequest/OpenMergeRequest";
export function ComparisonPicker({
	selection,
	invalid = false,
	catalog,
	failed,
	pending,
	onSelect,
	onRetry,
	address = "",
	initialMrLink = "",
	onOpenMr,
	pinChanged = false,
	workspace,
	workspaceFailed = false,
}: {
	selection: ComparisonSelection;
	invalid?: boolean;
	catalog: ChunkPlanCatalog | undefined;
	failed: boolean;
	pending: boolean;
	onSelect: (selection: ComparisonSelection) => void;
	onRetry: () => void;
	address?: string | undefined;
	initialMrLink?: string | undefined;
	onOpenMr?: (selection: GitLabMrSelection, link: string) => void;
	pinChanged?: boolean;
	workspace?: WorkspaceIdentity | undefined;
	workspaceFailed?: boolean;
}) {
	const plans = catalog?.entries ?? [];
	const touch = useRef(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const [dialog, setDialog] = useState<{ address: string; kind: "mr" | "commits" }>();
	if (dialog && dialog.address !== address) setDialog(undefined);
	const activeDialog = dialog?.address === address ? dialog.kind : undefined;
	const dialogOpen = activeDialog !== undefined;
	function closeDialog() {
		setDialog(undefined);
		trigger.current?.focus({ preventScroll: true });
	}
	const label = invalid ? "Invalid comparison" : comparisonLabel(selection);

	const [opened, setOpened] = useState(false);
	const [plansOpened, setPlansOpened] = useState(false);
	function openDialog(kind: "mr" | "commits") {
		setOpened(false);
		setPlansOpened(false);
		setDialog({ address, kind });
	}
	function select(value: ComparisonSelection) {
		setOpened(false);
		setPlansOpened(false);
		onSelect(value);
	}
	return (
		<>
			<Menu
				opened={opened && !dialogOpen}
				disabled={dialogOpen}
				onChange={(value) => {
					// Mantine can deliver a delayed hover-open from the already open dropdown.
					if (dialogOpen || (value && opened)) return;
					setOpened(value);
					if (!value) setPlansOpened(false);
				}}
				trigger="click-hover"
				openDelay={80}
				closeDelay={180}
				withinPortal
				position="bottom-start"
			>
				<Menu.Target>
					<Button
						variant="subtle"
						color="gray"
						size="compact-sm"
						className={styles.control}
						aria-label="Change comparison"
						ref={trigger}
						title={selection.kind === "chunk-plan" && !invalid ? selection.planPath : label}
						classNames={{ label: styles.label }}
					>
						{!invalid && selection.kind === "gitlab-mr" ? (
							<>
								<span className={styles.name}>MR {selection.repository}</span>
								<span>!{selection.iid}</span>
							</>
						) : (
							<span className={styles.name}>{label}</span>
						)}
						<span aria-hidden="true">▾</span>
					</Button>
				</Menu.Target>
				{/* Drop the menu's pending focus return when the dialog takes ownership. */}
				<Menu.Dropdown key={dialogOpen ? "dialog" : "menu"} className={styles.menu}>
					<Menu.Sub opened={plansOpened} onChange={setPlansOpened} position="right-start">
						<Menu.Sub.Target>
							<Menu.Sub.Item
								onPointerDownCapture={(event) => {
									touch.current = event.pointerType === "touch";
								}}
								onFocus={() => setPlansOpened(true)}
								onKeyDown={() => {
									touch.current = false;
								}}
								onClick={() => {
									if (touch.current) setPlansOpened(true);
									else if (catalog?.defaultPlanPath) select({ kind: "chunk-plan", planPath: catalog.defaultPlanPath });
								}}
							>
								ChunkPlan
							</Menu.Sub.Item>
						</Menu.Sub.Target>
						<Menu.Sub.Dropdown className={`${styles.menu} ${styles.plans}`}>
							{catalog?.issue && <Menu.Label>{catalog.issue.forgeDirectory}</Menu.Label>}
							{(failed || catalog?.stale) && (
								<Menu.Label>
									{failed
										? `Could not load ChunkPlans.${catalog ? " Retained catalog is stale." : ""}`
										: "ChunkPlans are stale."}
								</Menu.Label>
							)}
							{!failed && !plans.length && (
								<Menu.Label>
									{pending || !catalog
										? "Loading ChunkPlans…"
										: catalog?.status === "none"
											? "No current issue"
											: catalog?.status === "unavailable"
												? "Current issue unavailable"
												: catalog?.status === "unlistable"
													? "Current issue cannot be listed"
													: "No ChunkPlans in the current issue"}
								</Menu.Label>
							)}
							{!failed && (catalog?.status === "unavailable" || catalog?.status === "unlistable") && (
								<Menu.Label>
									Use Refresh workspace to reload local configuration. Retry ChunkPlans only rereads the accepted
									selection.
								</Menu.Label>
							)}
							{plans.map((plan) => (
								<Menu.Item
									key={plan.planPath}
									title={plan.planPath}
									aria-label={`Chunk ${plan.chunkNumber}: ${plan.name} · ${plan.planPath}`}
									onClick={() => select({ kind: "chunk-plan", planPath: plan.planPath })}
								>
									{plan.chunkNumber} · {plan.name}
									<small className={styles.path}>{plan.planPath}</small>
								</Menu.Item>
							))}
							<Menu.Item disabled={pending} closeMenuOnClick={false} onClick={onRetry}>
								Retry ChunkPlans
							</Menu.Item>
						</Menu.Sub.Dropdown>
					</Menu.Sub>
					<Menu.Item onClick={() => select({ kind: "working-changes" })}>Working Changes</Menu.Item>
					<Menu.Item onClick={() => openDialog("mr")}>MR</Menu.Item>
					<Menu.Item onClick={() => openDialog("commits")}>Commits</Menu.Item>
				</Menu.Dropdown>
			</Menu>
			{(selection.kind === "gitlab-mr" || selection.kind === "git-commits") && (
				<span className={styles.notice} aria-live="polite">
					{pinChanged &&
						(selection.kind === "gitlab-mr" ? (
							<span title="New saved diff">New saved diff</span>
						) : (
							<span title="Refresh found a different commit comparison.">New commit pair</span>
						))}
				</span>
			)}
			{activeDialog === "mr" && (
				<OpenMergeRequest
					initialLink={initialMrLink}
					onClose={closeDialog}
					onAccept={(next, link) => {
						closeDialog();
						onOpenMr?.(next, link);
					}}
				/>
			)}
			{activeDialog === "commits" && (
				<OpenCommits
					initial={selection.kind === "git-commits" ? selection : undefined}
					identity={workspace}
					identityFailed={workspaceFailed}
					onClose={closeDialog}
					onAccept={(next) => {
						closeDialog();
						select(next);
					}}
				/>
			)}
		</>
	);
}
