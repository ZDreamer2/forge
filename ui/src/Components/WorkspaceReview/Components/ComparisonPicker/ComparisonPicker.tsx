import type { ChunkPlanCatalog } from "@forge/api-contract";
import { Button, Menu } from "@mantine/core";
import { useRef, useState } from "react";
import type { ComparisonSelection } from "../../Internal/comparisonSelection";
import styles from "./ComparisonPicker.module.css";
export function ComparisonPicker({
	selection,
	invalid = false,
	catalog,
	failed,
	pending,
	onSelect,
	onRetry,
}: {
	selection: ComparisonSelection;
	invalid?: boolean;
	catalog: ChunkPlanCatalog | undefined;
	failed: boolean;
	pending: boolean;
	onSelect: (selection: ComparisonSelection) => void;
	onRetry: () => void;
}) {
	const plans = catalog?.entries ?? [];
	const touch = useRef(false);
	const [opened, setOpened] = useState(false);
	const [plansOpened, setPlansOpened] = useState(false);
	function select(value: ComparisonSelection) {
		setOpened(false);
		setPlansOpened(false);
		onSelect(value);
	}
	return (
		<Menu
			opened={opened}
			onChange={(value) => {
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
					title={
						invalid
							? "Invalid comparison address"
							: selection.kind === "chunk-plan"
								? selection.planPath
								: "Working Changes"
					}
				>
					{invalid ? "Invalid comparison" : selection.kind === "chunk-plan" ? "ChunkPlan" : "Working Changes"} ▾
				</Button>
			</Menu.Target>
			<Menu.Dropdown className={styles.menu}>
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
			</Menu.Dropdown>
		</Menu>
	);
}
