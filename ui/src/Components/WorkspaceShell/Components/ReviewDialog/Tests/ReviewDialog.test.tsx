// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it } from "vitest";
import { ForgeTheme } from "../../../../ForgeTheme/ForgeTheme";
import { type ActiveReviewDraft, createWorkspaceReviewDrafts } from "../../../Lib/ReviewDraftData/ReviewDraftData";
import { ReviewDialog } from "../ReviewDialog";

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
});
const url = "http://localhost/api/changes/gitlab-mr/review";
const mr = { kind: "gitlab-mr", repository: ".", iid: 42 } as const;
const note = {
	id: "one",
	comparison: mr,
	pin: { ...mr, versionId: 7, base: "parent", head: "saved" },
	path: "app.ts",
	side: "current",
	line: 3,
	quote: "return 1;",
	mode: "unified",
	text: "Check the default",
} as const;
const submitted = { status: "submitted", publishedInlineCount: 0, fallbackCount: 0, actionStatus: "applied" };
const radio = (name: string) => screen.getByRole("radio", { name });
const button = (name: string) => screen.getByRole("button", { name });
const submit = () => button("Submit review");

function setup() {
	const user = userEvent.setup();
	const network = suite.createHttpScenario(
		http.get("http://localhost/api/workspace", () => Response.json({ workspace: { root: "/fixture" } })),
	);
	const client = suite.createQueryClient();
	const drafts = createWorkspaceReviewDrafts();
	const draft = drafts.mr(mr);
	drafts.bind("/fixture");
	const seenOutcome: { current: { store: ActiveReviewDraft; occurrence: number } | null } = { current: null };
	function open() {
		return render(
			<ForgeTheme env="test">
				<QueryClientProvider client={client}>
					<ReviewDialog
						draft={draft}
						mrVersion={7}
						workspaceName="fixture"
						seenOutcome={seenOutcome}
						onClose={() => {}}
						onJump={() => {}}
					/>
				</QueryClientProvider>
			</ForgeTheme>,
		);
	}
	return { user, network, draft, open, seenOutcome };
}

it("retains approval after refusal and action failure, retrying only the action once feedback is published", async () => {
	const { user, network, draft, open } = setup();
	const attempts: unknown[] = [];
	const responses = [
		{ status: "rejected", reason: "refused", diagnostic: "Not permitted yet." },
		{ ...submitted, publishedInlineCount: 1, actionStatus: "failed" },
		submitted,
	];
	network.use(
		http.post(url, async ({ request }) => {
			attempts.push(await request.json());
			return Response.json(responses.shift());
		}),
	);
	draft.upsert(note);
	open();
	expect(radio("Comment only")).toBeChecked();
	await user.click(radio("Approve"));
	await user.click(submit());
	await waitFor(() => expect(draft.getSnapshot().submission.status).toBe("rejected"));
	expect(screen.getByRole("status")).not.toBeEmptyDOMElement();
	expect(radio("Approve")).toBeChecked();
	expect(screen.getByDisplayValue(note.text)).toBeEnabled();
	await user.click(submit());
	await waitFor(() => expect(screen.queryByDisplayValue(note.text)).not.toBeInTheDocument());
	expect(radio("Approve")).toBeChecked();
	expect(button("Copy review")).toBeDisabled();
	expect(submit()).toBeEnabled();
	await user.click(submit());
	await waitFor(() => expect(radio("Comment only")).toBeChecked());
	expect(submit()).toBeDisabled();
	expect(attempts[2]).toMatchObject({ action: "approve", comments: [] });
});

it("does not reset a new action on reopening after background success; uncertain actions need dismissal", async () => {
	const { user, network, draft, open, seenOutcome } = setup();
	const held = network.deferResponse();
	network.use(http.post(url, ({ request }) => held.handle(request)));
	const view = open();
	await user.click(radio("Make MR draft"));
	await user.click(submit());
	await waitFor(() => expect(held.request).toBeDefined());
	expect(button("Submitting…")).toBeDisabled();
	expect(radio("Approve")).toBeDisabled();
	view.unmount();
	held.release(Response.json(submitted));
	await waitFor(() => expect(draft.getSnapshot().submission.status).toBe("submitted"));
	open();
	expect(seenOutcome.current?.store).toBe(draft);
	expect(radio("Comment only")).toBeChecked();
	await user.click(radio("Approve"));
	expect(radio("Approve")).toBeChecked();
	network.use(http.post(url, () => Response.json({ ...submitted, actionStatus: "uncertain" })));
	await user.click(submit());
	const dismiss = await screen.findByRole("button", { name: "Dismiss" });
	expect(seenOutcome.current).toBeNull();
	expect(radio("Comment only")).toBeChecked();
	await user.click(dismiss);
	expect(dismiss).not.toBeInTheDocument();
});

it("blocks both MR actions while an empty editor remains, even with no saved feedback", async () => {
	const { user, draft, open } = setup();
	draft.upsert(note);
	open();
	await user.clear(screen.getByDisplayValue(note.text));
	expect(screen.getByRole("status")).toHaveTextContent("before copying or submitting");
	await user.click(radio("Make MR draft"));
	expect(submit()).toBeDisabled();
	await user.click(radio("Approve"));
	expect(submit()).toBeDisabled();
	await user.click(screen.getByRole("button", { name: /Remove comment/ }));
	expect(submit()).toBeEnabled();
	expect(button("Copy review")).toBeDisabled();
});
