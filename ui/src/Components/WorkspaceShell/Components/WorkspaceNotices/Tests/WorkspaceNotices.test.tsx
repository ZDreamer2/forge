// @vitest-environment jsdom
import type { GitLabMrReviewResult, WorkspaceAgentSendResult } from "@forge/api-contract";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { expect, it, vi } from "vitest";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { type ActiveReviewDraft, createWorkspaceReviewDrafts } from "../../../Lib/ReviewDraftData/ReviewDraftData";
import { WorkspaceNotices } from "../WorkspaceNotices";

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
});

it("dismisses progress independently and surfaces the settled outcome for each scope", async () => {
	const user = userEvent.setup();
	const unfinished = { type: "reject", reason: new Error("teardown") } as const;
	const agent = suite.defer<WorkspaceAgentSendResult>({ label: "local review", unfinished });
	const gitlab = suite.defer<GitLabMrReviewResult>({ label: "MR review", unfinished });
	const drafts = createWorkspaceReviewDrafts(
		localStorage,
		() => agent.promise,
		async () => "/a",
		() => gitlab.promise,
	);
	const mr = drafts.mr({ kind: "gitlab-mr", repository: "app", iid: 42 });
	drafts.bind("/a");
	const recipient = { coreId: "core", address: "t3" };
	drafts.local.upsert({
		id: "local",
		comparison: { kind: "working-changes" },
		path: "a.ts",
		side: "current",
		line: 1,
		quote: "a",
		mode: "view",
		text: "why?",
	});
	drafts.local.setRecipient(recipient);
	const localSend = drafts.local.submit("why?", "Alice");
	const mrSend = mr.submit(7, "approve");
	render(
		<ForgeTheme env="test">
			<WorkspaceNotices
				drafts={drafts}
				activeDraft={drafts.local}
				reviewOpen={false}
				jumpError={undefined}
				copyError=""
				onDismissJump={() => {}}
				onDismissCopy={() => {}}
			/>
		</ForgeTheme>,
	);
	const mrNotice = () => screen.getByText(/^MR app !42:/);
	const dismiss = () => {
		const card = mrNotice().closest<HTMLElement>("[data-tone]");
		if (!card) throw new Error("Missing MR notice card");
		return user.click(within(card).getByRole("button", { name: "Dismiss review notice" }));
	};
	expect(mrNotice().parentElement).toHaveAttribute("data-tone", "info");
	await dismiss();
	expect(screen.getByRole("status")).toHaveTextContent("Sending review to Alice");
	await act(async () => {
		agent.resolve({ status: "accepted", ...recipient, tabName: "Alice" });
		gitlab.resolve({
			status: "submitted",
			actionStatus: "failed",
			publishedInlineCount: 0,
			fallbackCount: 0,
			diagnostic: "Approval refused.",
		});
		await Promise.all([localSend, mrSend]);
	});
	expect(mrNotice()).toHaveTextContent("Approval refused.");
	expect(mrNotice().parentElement).toHaveAttribute("data-tone", "warning");
	await dismiss();
	expect(screen.getByRole("status")).toHaveTextContent("Sent to Alice.");
});

it("keeps unsaved changes visible across scopes but scopes load failures and dismissals to each occurrence", async () => {
	const user = userEvent.setup();
	function blocked(): never {
		throw new DOMException("Storage blocked");
	}
	const storage = {
		getItem: vi.fn<() => string | null>(blocked).mockReturnValueOnce(null),
		setItem: vi.fn(),
		removeItem: vi.fn(),
	};
	const drafts = createWorkspaceReviewDrafts(storage);
	const mr = drafts.mr({ kind: "gitlab-mr", repository: ".", iid: 42 });
	drafts.bind("/a");
	const view = (activeDraft: ActiveReviewDraft) => (
		<ForgeTheme env="test">
			<WorkspaceNotices
				drafts={drafts}
				activeDraft={activeDraft}
				reviewOpen={false}
				jumpError={undefined}
				copyError=""
				onDismissJump={() => {}}
				onDismissCopy={() => {}}
			/>
		</ForgeTheme>
	);
	const { rerender } = render(view(drafts.local));
	expect(screen.queryByRole("status")).toBeNull();
	rerender(view(mr));
	expect(screen.getByRole("status")).toHaveTextContent(/could not load/i);
	const dismiss = () => user.click(screen.getByRole("button", { name: "Dismiss draft warning" }));
	await dismiss();
	act(() => mr.setOverallMessage("in memory"));
	expect(screen.getByRole("status")).toHaveTextContent(/only in memory/i);
	rerender(view(drafts.local));
	expect(screen.getByRole("status")).toHaveTextContent("MR . !42");
	await dismiss();
	act(() => mr.setOverallMessage("still unsaved"));
	expect(screen.queryByRole("status")).toBeNull();
	storage.setItem.mockImplementationOnce(blocked);
	act(() => drafts.local.setOverallMessage("local"));
	rerender(view(mr));
	expect(screen.getByRole("status")).toHaveTextContent("Local");
	await dismiss();
	rerender(view(drafts.local));
	expect(screen.queryByRole("status")).toBeNull();
	act(() => drafts.local.setOverallMessage("saved"));
	storage.setItem.mockImplementationOnce(blocked);
	act(() => drafts.local.setOverallMessage("unsaved again"));
	expect(screen.getByRole("status")).toHaveTextContent("Local");
	act(() => drafts.bind("/b"));
	expect(screen.getByRole("status")).toHaveTextContent(/checkout changed/);
	await dismiss();
	rerender(view(mr));
	expect(screen.queryByRole("status")).toBeNull();
});
