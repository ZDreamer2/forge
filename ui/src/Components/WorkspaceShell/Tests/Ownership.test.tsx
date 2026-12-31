// @vitest-environment jsdom
import type { AnalysisWireNode, WorkspaceIdentity } from "@forge/api-contract";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import {
	configurationReloadHandler,
	emptyWorkspaceAgentsHandlers,
	emptyWorkspaceSummariesHandler,
	fileHandler,
	noChunkPlansHandler,
	noCurrentIssueHandler,
	unconfiguredHubHandler,
} from "../../../Lib/Testing/Testing";
import { ForgeTheme } from "../../ForgeTheme/ForgeTheme";
import type { WorkspaceAnalysis } from "../Internal/guidance";
import { WorkspaceShell } from "../WorkspaceShell";

vi.mock(
	"../Components/ChangesReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../../../Lib/Testing/Testing")).rendererBoundary(),
);

let client: QueryClient;
let viewportDescriptor: PropertyDescriptor | undefined;
const suite = createTestSuiteLifecycle({
	prepare() {
		client = suite.createQueryClient();
		viewportDescriptor = Object.getOwnPropertyDescriptor(window, "innerWidth");
	},
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [
		() => cleanup(),
		() => {
			vi.restoreAllMocks();
			if (viewportDescriptor) Object.defineProperty(window, "innerWidth", viewportDescriptor);
		},
	],
	runCleanup: (finish) => act(finish),
});

function node(path: string, extra: Partial<AnalysisWireNode> = {}): AnalysisWireNode {
	return {
		path,
		children: [],
		classification: { value: "code" },
		effectiveEmphasis: { value: "normal" },
		signals: [],
		signalCounts: { notice: 0, warning: 0 },
		rawTotals: { added: 0, removed: 0 },
		attentionTotals: { added: 0, removed: 0 },
		...extra,
	};
}
function analysis(entries: AnalysisWireNode[]): WorkspaceAnalysis {
	return {
		root: ".",
		nodes: Object.fromEntries(entries.map((entry) => [entry.path, entry])),
		codebases: {},
		guidance: { workspace: [], codebases: {} },
		handlers: {},
	};
}
const identity: WorkspaceIdentity = {
	workspace: { name: "Review", root: "/fixture" },
	repositories: [
		{ path: ".", status: "available", gitRoot: "/fixture" },
		{ path: "nested", status: "available", gitRoot: "/fixture/nested" },
		{ path: "missing", status: "missing" },
	],
};

it("coordinates both public data owners while retaining filters, disclosure, selection and divider width", async () => {
	const user = userEvent.setup();
	let identityReads = 0;
	let analysisReads = 0;
	const facts = analysis([
		node(".", { children: ["src"] }),
		node("src", { children: ["src/file.ts"] }),
		node("src/file.ts", { kind: "modified", statistics: { added: 1, removed: 0, binary: false } }),
	]);
	suite.createHttpScenario(
		unconfiguredHubHandler(),
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		configurationReloadHandler(),
		fileHandler(facts),
		http.get("http://localhost/api/workspace", () => {
			identityReads++;
			return Response.json(identity);
		}),
		http.get("http://localhost/api/changes/analysis", () => {
			analysisReads++;
			return Response.json(facts);
		}),
	);
	render(
		<QueryClientProvider client={suite.createQueryClient()}>
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceShell selectedPath="src/file.ts" onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>
		</QueryClientProvider>,
	);
	await screen.findByRole("button", { name: "Select src/file.ts", pressed: true });
	await user.click(screen.getByRole("button", { name: "Docs", pressed: true }));
	await user.click(screen.getByRole("button", { name: "Collapse src" }));
	const divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	divider.focus();
	await user.keyboard("{ArrowLeft}");
	const width = divider.getAttribute("aria-valuenow");
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh workspace" })).toBeEnabled());
	expect(identityReads).toBe(2);
	expect(analysisReads).toBe(2);
	expect(screen.getByRole("button", { name: "Docs", pressed: false })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Expand src" })).toBeInTheDocument();
	expect(screen.getByRole("heading", { name: "src/file.ts" })).toBeInTheDocument();
	expect(divider).toHaveAttribute("aria-valuenow", width);
});

async function resetWidth(user: ReturnType<typeof userEvent.setup>, divider: HTMLElement) {
	// jsdom lacks pointer capture for the clicks preceding dblclick. Chromium covers dragging.
	Object.assign(divider, {
		setPointerCapture() {},
		hasPointerCapture: () => false,
		releasePointerCapture() {},
	});
	await user.dblClick(divider);
}

it("retains independent sidebar preferences through temporary bounds and restores live defaults on reset", async () => {
	const user = userEvent.setup();
	const facts = analysis([node(".")]);
	suite.createHttpScenario(
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		unconfiguredHubHandler(),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
	);
	function mount() {
		return render(
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceShell onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>,
		);
	}
	function resize(width: number) {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
		act(() => window.dispatchEvent(new Event("resize")));
	}
	resize(1200);
	window.localStorage.setItem("forge-sidebar-width", "510");
	let rendered = mount();
	let divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	expect(divider).toHaveAttribute("aria-valuenow", "510");
	divider.focus();
	await user.keyboard("{ArrowLeft}");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	expect(window.localStorage.getItem("forge-sidebar-width")).toBe("490");
	const rail = screen.getByRole("separator", { name: "Resize workspace sidebar" });
	expect(rail).toHaveAttribute("aria-valuenow", "244");
	rail.focus();
	await user.keyboard("{ArrowRight}{ArrowRight}");
	expect(rail).toHaveAttribute("aria-valuenow", "284");
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBe("284");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	resize(1024);
	expect(rail).toHaveAttribute("aria-valuenow", "264");
	expect(divider).toHaveAttribute("aria-valuenow", "451");
	await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	await user.click(screen.getByRole("button", { name: "Show sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "451");
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBe("284");
	resize(600);
	expect(divider).toHaveAttribute("aria-valuenow", "355");
	expect(window.localStorage.getItem("forge-sidebar-width")).toBe("490");
	rendered.unmount();
	rendered = mount();
	divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
	expect(divider).toHaveAttribute("aria-valuenow", "355");
	resize(1440);
	const restored = screen.getByRole("separator", { name: "Resize workspace sidebar" });
	expect(restored).toHaveAttribute("aria-valuenow", "284");
	expect(divider).toHaveAttribute("aria-valuenow", "490");
	await resetWidth(user, divider);
	expect(window.localStorage.getItem("forge-sidebar-width")).toBeNull();
	expect(divider).toHaveAttribute("aria-valuenow", "439");
	await resetWidth(user, restored);
	expect(window.localStorage.getItem("forge-workspace-sidebar-width")).toBeNull();
	expect(restored).toHaveAttribute("aria-valuenow", "244");
	expect(divider).toHaveAttribute("aria-valuenow", "454");
	await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
	expect(divider).toHaveAttribute("aria-valuenow", "547");
	await user.click(screen.getByRole("button", { name: "Show sidebar" }));
	resize(1024);
	expect(divider).toHaveAttribute("aria-valuemax", "463");
	rendered.unmount();
	for (const saved of ["", " ", "not-a-width", "Infinity", "0", "-20"]) {
		window.localStorage.setItem("forge-sidebar-width", saved);
		rendered = mount();
		expect(screen.getByRole("separator", { name: "Resize changes sidebar" })).toHaveAttribute("aria-valuenow", "400");
		rendered.unmount();
	}
	for (const [saved, displayed] of [
		["1", "240"],
		["900", "463"],
	] as const) {
		window.localStorage.setItem("forge-sidebar-width", saved);
		rendered = mount();
		divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
		expect(divider).toHaveAttribute("aria-valuenow", displayed);
		expect(window.localStorage.getItem("forge-sidebar-width")).toBe(saved);
		rendered.unmount();
	}
});

it("keeps resizing usable when storage access, reads or writes are blocked", async () => {
	const user = userEvent.setup();
	const facts = analysis([node(".")]);
	suite.createHttpScenario(
		...emptyWorkspaceAgentsHandlers(),
		emptyWorkspaceSummariesHandler(),
		noCurrentIssueHandler(),
		noChunkPlansHandler(),
		unconfiguredHubHandler(),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(facts)),
	);
	for (const failure of ["access", "read", "write", "remove"]) {
		window.localStorage.removeItem("forge-sidebar-width");
		window.localStorage.removeItem("forge-workspace-sidebar-width");
		window.localStorage.removeItem("forge-workspace-sidebar-collapsed");
		const blocked = () => {
			throw new DOMException("Storage blocked", "SecurityError");
		};
		if (failure === "access") vi.spyOn(window, "localStorage", "get").mockImplementation(blocked);
		if (failure === "read") vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
		if (failure === "write") vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
		if (failure === "remove") vi.spyOn(Storage.prototype, "removeItem").mockImplementation(blocked);
		const rendered = render(
			<QueryClientProvider client={client}>
				<ForgeTheme env="test">
					<WorkspaceShell onNavigate={() => {}} />
				</ForgeTheme>
			</QueryClientProvider>,
		);
		const divider = screen.getByRole("separator", { name: "Resize changes sidebar" });
		expect(divider).toHaveAttribute("aria-valuenow", "400");
		divider.focus();
		await user.keyboard("{ArrowRight}");
		expect(divider).toHaveAttribute("aria-valuenow", "420");
		const rail = screen.getByRole("separator", { name: "Resize workspace sidebar" });
		rail.focus();
		await user.keyboard("{ArrowLeft}");
		expect(rail).toHaveAttribute("aria-valuenow", "224");
		await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
		expect(screen.queryByRole("separator", { name: "Resize workspace sidebar" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Show sidebar" }));
		expect(rail).toHaveAttribute("aria-valuenow", "224");
		expect(divider).toHaveAttribute("aria-valuenow", "420");
		await resetWidth(user, rail);
		await resetWidth(user, divider);
		expect(rail).toHaveAttribute("aria-valuenow", "244");
		expect(divider).toHaveAttribute("aria-valuenow", "400");
		rendered.unmount();
		vi.restoreAllMocks();
	}
});
