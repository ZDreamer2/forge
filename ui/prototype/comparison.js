(() => {
	const $ = (id) => document.getElementById(id);
	const picker = $("comparison-picker");
	const trigger = $("comparison-trigger");
	const currentIssue = $("current-issue").textContent;
	const entry = (path, kind, lines, message, extra = {}) => ({
		path,
		kind,
		lines,
		message,
		type: path.endsWith(".md") ? "doc" : "code",
		importance: "medium",
		root: ".",
		repo: "Bico",
		added: lines.filter(([sign]) => sign === "+").length,
		removed: lines.filter(([sign]) => sign === "-").length,
		...(path.endsWith(".md")
			? {
					markdownBytes:
						message != null
							? null
							: kind === "A"
								? { base: null, current: 1434 }
								: kind === "D"
									? { base: 2048, current: null }
									: { base: 4301, current: 4608 },
				}
			: {}),
		...extra,
	});
	const plans = [
		{
			issue: "30476",
			chunk: "04",
			title: "Comparison sources",
			path: `${currentIssue}/04-ComparisonSources/ChunkPlan.md`,
			files: [
				entry("library/tools/forge/ui/prototype/comparison.js", "A", [
					["+", "Prototype source selection and recovery flows."],
				]),
				entry("library/tools/forge/ui/prototype/UiSpec.md", "M", [
					["+", "Describe comparison selection and feedback."],
					[" ", "# Forge workspace review UI"],
				]),
				entry("library/tools/forge/ui/prototype/legacy-picker.js", "D", [["-", "// Retired picker example"]]),
				entry(
					"library/tools/forge/ui/prototype/old-plan-notes.md",
					"M",
					[],
					"Missing baseline: this planned update cannot be previewed because the local file does not exist.",
				),
			],
		},
		{
			issue: "30476",
			chunk: "05",
			title: "Picker integration",
			path: `${currentIssue}/05-PickerIntegration/ChunkPlan.md`,
			files: [
				entry("library/tools/forge/ui/src/App.tsx", "M", [
					["+", "Connect the picker to the review URL."],
					[" ", "export function App() {"],
				]),
			],
		},
		{
			issue: "30510",
			chunk: "01",
			title: "Tender review",
			path: "plans/ZDreamer/30510-TenderReview/01-Review/ChunkPlan.md",
			files: [entry("src/Modules/Tender/Review.md", "A", [["+", "Document the tender review flow."]])],
		},
	];
	// Most recent first; no filesystem or Git timestamps are read by the prototype.
	for (const [chunk, title] of [
		["03", "Current issue"],
		["02", "Markdown deltas"],
		["01", "Review usability"],
		["01", "Workspace navigation"],
		["01", "Review basics"],
	]) {
		const slug = title.replaceAll(" ", "");
		plans.push({
			issue: "30476",
			chunk,
			title,
			path: `${currentIssue}/${chunk}-${slug}/ChunkPlan.md`,
			files: [entry("docs/Review.md", "M", [["+", title]])],
		});
	}
	const retried = new Set();
	const newer = new Set();
	const planItems = $("plan-items");
	const chunkMenu = $("chunk-menu");
	const currentPlan = $("current-plan");
	const mrDialog = $("mr-dialog");
	const mrInput = $("mr-link");
	const commitsDialog = $("commits-dialog");
	const commitsForm = $("commits-form");
	const commitRepo = $("commit-repo");
	const commitMode = commitsForm.elements.namedItem("commit-mode");
	const commitFields = {
		commit: $("commit"),
		base: $("commit-base"),
		head: $("commit-head"),
	};
	const commitRepos = {
		".": { name: "Bico", path: "src/Modules/Tender/TenderList.tsx" },
		"library/tools/forge": { name: "Forge", path: "library/tools/forge/ui/src/App.tsx" },
	};
	// Known examples, not a local Git resolver.
	const exampleRevisions = new Set(["abc1234", "abc1234^", "0f1a2b3", "master", "origin/master", "origin/master~5"]);
	const invalidRevision = (ref) => !ref || ref.startsWith("-") || /\s|\.\./.test(ref);
	const repoPaths = { app: "src/Modules/Tender/TenderList.tsx", forge: "library/tools/forge/ui/src/App.tsx" };
	const validNumber = (input) => /^[1-9]\d*$/.test(input);
	const projectPaths = { app: "bico/app", forge: "tools/forge" };
	const gitlabOrigin = "https://gitlab.example.com";
	const mrLink = (repo, mr) => `${gitlabOrigin}/${projectPaths[repo]}/-/merge_requests/${mr}`;
	function parseLink(value) {
		try {
			const url = new URL(value.trim());
			if (url.origin !== gitlabOrigin || url.username || url.password) return;
			const match = url.pathname.match(/^\/(.+)\/-\/merge_requests\/([1-9]\d*)\/?$/);
			if (!match) return;
			const repo = Object.keys(projectPaths).find((key) => projectPaths[key] === match[1]);
			if (repo) return { repo, mr: match[2] };
		} catch {
			// Incomplete or malformed links stay in the form.
		}
	}

	let pending;
	let loadTimer;
	let menuCloseTimer;
	let plansCloseTimer;
	let openedByHover = false;
	function resolve() {
		const query = new URLSearchParams(location.search);
		const type = query.get("comparison");
		if (!type) return { type: "working", label: "Working Changes" };
		if (type === "gitlab-mr") {
			const repo = query.get("repo") || "";
			const mr = query.get("mr") || "";
			const label = repo && mr ? `GitLab MR · ${repo} !${mr}` : "GitLab MR";
			const key = `${repo}:${mr}`;
			const selection = { type, repo, mr, label, key, title: "Improve the review toolbar" };
			if (!Object.hasOwn(repoPaths, repo) || !validNumber(mr))
				return { ...selection, error: "Open a merge request link for a known project." };
			if (!["42", "404", "503"].includes(mr) || mr === "404")
				return { ...selection, error: "This merge request was not found in the example repository." };
			if (mr === "503" && !retried.has(key))
				return { ...selection, error: "GitLab is temporarily unavailable in this example." };
			const lines = [
				[" ", "function ReviewToolbar() {"],
				["-", '  return <Toolbar label="Changes" />;'],
				["+", '  return <Toolbar label="Review changes" />;'],
				[" ", "}"],
			];
			if (newer.has(key)) lines.push(["+", "export default ReviewToolbar;"]);
			return { ...selection, files: [entry(repoPaths[repo], "M", lines)] };
		}
		if (type === "git-commits") return resolveCommits(query);
		if (type === "chunk-plan") {
			const path = query.get("planPath");
			const plan = plans.find((item) => item.path === path);
			if (!plan)
				return { type, label: "ChunkPlan", path, error: "This ChunkPlan is not available in the example workspace." };
			return { type, label: `ChunkPlan · #${plan.issue} / ${plan.chunk}`, ...plan };
		}
		return { type, label: "Unknown comparison", error: "This comparison type is not supported." };
	}

	function resolveCommits(query) {
		const repo = query.get("repo") ?? "";
		const mode = query.get("mode") ?? "";
		const commit = query.get("commit") ?? "";
		const base = query.get("base") ?? "";
		const head = query.get("head") ?? "";
		const refs = mode === "single" ? [commit] : [base, head];
		const scope = Object.hasOwn(commitRepos, repo) ? commitRepos[repo] : null;
		const label = ["Commits", scope?.name ?? repo, refs.every(Boolean) && refs.join(" → ")].filter(Boolean).join(" · ");
		const key = JSON.stringify(["commits", repo, mode, ...refs]);
		const selection = { type: "git-commits", repo, mode, commit, base, head, label, key };
		if (!scope || !["single", "range"].includes(mode) || refs.some(invalidRevision))
			return { ...selection, error: "Choose an available repository and enter a revision for each required field." };
		const missing = refs.find((ref) => !exampleRevisions.has(ref));
		if (missing)
			return {
				...selection,
				error: `Revision “${missing}” is not available in this repository. Fetch it locally and retry, or change the comparison. In this example, use a listed revision.`,
			};
		const rootCommit = mode === "single" && commit === "0f1a2b3";
		const lines = rootCommit
			? [["+", "export const reviewTitle = 'Review changes';"]]
			: [
					["-", "export const reviewTitle = 'Changes';"],
					["+", "export const reviewTitle = 'Review changes';"],
				];
		if (mode === "range") lines.push(["+", "export const reviewScope = 'Committed files';"]);
		if (newer.has(key)) lines.push(["+", "export const reviewHint = 'Select a changed file';"]);
		return {
			...selection,
			rootCommit,
			moving: refs.some((ref) => ref === "master" || ref.startsWith("origin/master")),
			files:
				mode === "range" && base === head
					? []
					: [{ ...entry(scope.path, rootCommit ? "A" : "M", lines), root: repo, repo: scope.name }],
		};
	}

	function read() {
		const active = resolve();
		return pending === location.search ? { ...active, error: undefined, files: [], loading: true } : active;
	}
	function renderLabel() {
		const { label, type, repo } = read();
		$("comparison-label").textContent = label;
		trigger.title = `Change comparison: ${label}${type === "git-commits" && repo ? ` (repository: ${repo})` : ""}`;
	}
	function open(params) {
		const url = new URL(location.href);
		for (const key of ["comparison", "repo", "mr", "planPath", "mode", "commit", "base", "head", "file", "folder"])
			url.searchParams.delete(key);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		if (read().type !== "working" || Object.keys(params).length) {
			history.pushState({}, "", url);
			const search = location.search;
			pending = search || undefined;
			document.dispatchEvent(new Event("comparisonchange"));
			clearTimeout(loadTimer);
			if (search)
				loadTimer = setTimeout(() => {
					if (pending !== search) return;
					pending = undefined;
					if (location.search === search) document.dispatchEvent(new Event("comparisonloaded"));
				}, 300);
		}
		picker.hidePopover();
		trigger.focus();
	}
	function expandPlans(expanded) {
		planItems.hidden = !expanded;
		currentPlan.setAttribute("aria-expanded", expanded);
	}
	function openPlan(path) {
		open({ comparison: "chunk-plan", planPath: path });
	}
	function renderPlans(activePath) {
		const issue = $("current-issue");
		const directory = issue.textContent.replace(/ \(stale\)$/, "");
		const available = plans.filter((plan) => plan.path.startsWith(`${directory}/`));
		const latest = available[0];
		currentPlan.disabled = !latest;
		currentPlan.onclick = latest
			? (event) => {
					if (event.pointerType === "touch" && planItems.hidden) expandPlans(true);
					else openPlan(latest.path);
				}
			: null;
		planItems.replaceChildren(
			...available.map((plan) => {
				const item = document.createElement("button");
				item.type = "button";
				item.textContent = `${plan.chunk} · ${plan.title}`;
				if (plan.path === activePath) item.setAttribute("aria-current", "true");
				item.addEventListener("click", () => openPlan(plan.path));
				return item;
			}),
		);
		expandPlans(false);
		const hint = $("plan-hint");
		hint.hidden = available.length > 0;
		hint.textContent =
			issue.dataset.state === "none"
				? "No current issue is selected."
				: issue.dataset.state === "unavailable"
					? "Current issue is unavailable. Try Refresh workspace."
					: "No ChunkPlans are available for the current issue in this example.";
	}
	function fieldError(input, errorId, text = "") {
		$(errorId).textContent = text;
		$(errorId).hidden = !text;
		input.setAttribute("aria-invalid", Boolean(text));
	}
	picker.addEventListener("beforetoggle", (event) => {
		if (event.newState !== "open") return;
		const current = read();
		const rect = trigger.getBoundingClientRect();
		picker.style.left = `${rect.left}px`;
		picker.style.setProperty("--menu-height", `calc(100dvh - ${rect.bottom + 16}px)`);
		picker.style.maxHeight = "var(--menu-height)";
		picker.style.top = `${rect.bottom + 8}px`;
		$("use-working").setAttribute("aria-current", current.type === "working" ? "true" : "false");
		$("open-mr-dialog").setAttribute("aria-current", current.type === "gitlab-mr" ? "true" : "false");
		$("open-commits-dialog").setAttribute("aria-current", current.type === "git-commits" ? "true" : "false");
		renderPlans(current.path);
	});
	trigger.addEventListener("pointerenter", (event) => {
		if (event.pointerType !== "mouse" || document.querySelector(".comparison-dialog[open]")) return;
		clearTimeout(menuCloseTimer);
		if (!picker.matches(":popover-open")) {
			openedByHover = true;
			picker.showPopover({ source: trigger });
		}
	});
	trigger.addEventListener("click", (event) => {
		if (openedByHover && picker.matches(":popover-open")) {
			event.preventDefault();
			openedByHover = false;
		}
	});
	function scheduleMenuClose(event) {
		if (event.pointerType !== "mouse" || !openedByHover) return;
		clearTimeout(menuCloseTimer);
		menuCloseTimer = setTimeout(() => {
			if (openedByHover && !trigger.matches(":hover") && !picker.matches(":hover, :focus-within")) picker.hidePopover();
		}, 220);
	}
	trigger.addEventListener("pointerleave", scheduleMenuClose);
	picker.addEventListener("pointerleave", scheduleMenuClose);
	picker.addEventListener("pointerenter", () => clearTimeout(menuCloseTimer));
	picker.addEventListener("beforetoggle", (event) => {
		if (event.newState === "closed") {
			openedByHover = false;
			clearTimeout(menuCloseTimer);
			clearTimeout(plansCloseTimer);
		}
	});
	chunkMenu.addEventListener("pointerenter", (event) => {
		clearTimeout(plansCloseTimer);
		if (event.pointerType === "mouse" && !currentPlan.disabled) expandPlans(true);
	});
	chunkMenu.addEventListener("pointerleave", (event) => {
		if (event.pointerType !== "mouse") return;
		plansCloseTimer = setTimeout(() => {
			if (!chunkMenu.matches(":hover, :focus-within")) expandPlans(false);
		}, 220);
	});
	chunkMenu.addEventListener("focusin", () => {
		if (!currentPlan.disabled && currentPlan.matches(":focus-visible")) expandPlans(true);
	});
	chunkMenu.addEventListener("focusout", (event) => {
		if (!chunkMenu.contains(event.relatedTarget) && !chunkMenu.matches(":hover")) expandPlans(false);
	});
	function showDialog(dialog) {
		picker.hidePopover();
		trigger.focus();
		dialog.showModal();
	}
	$("open-mr-dialog").addEventListener("click", () => {
		const current = read();
		mrInput.value = Object.hasOwn(projectPaths, current.repo) && current.mr ? mrLink(current.repo, current.mr) : "";
		fieldError(mrInput, "mr-input-error");
		showDialog(mrDialog);
	});
	function showCommitMode(mode) {
		commitMode.value = mode;
		$("commit-single-fields").hidden = mode !== "single";
		$("commit-range-fields").hidden = mode !== "range";
		for (const input of Object.values(commitFields)) fieldError(input, `${input.id}-error`);
	}
	$("open-commits-dialog").addEventListener("click", () => {
		const current = read();
		const selection = current.type === "git-commits" ? current : {};
		commitRepo.value = Object.hasOwn(commitRepos, selection.repo) ? selection.repo : ".";
		for (const [key, input] of Object.entries(commitFields)) input.value = selection[key] ?? "";
		showCommitMode(selection.mode === "range" ? "range" : "single");
		showDialog(commitsDialog);
	});
	commitsForm.addEventListener("change", (event) => {
		if (event.target.name === "commit-mode") showCommitMode(commitMode.value);
	});
	for (const input of Object.values(commitFields))
		input.addEventListener("input", () => fieldError(input, `${input.id}-error`));
	for (const button of commitsDialog.querySelectorAll("[data-commit-example]"))
		button.addEventListener("click", () => {
			if (button.dataset.commitExample === "range") {
				showCommitMode("range");
				commitFields.base.value = "origin/master~5";
				commitFields.head.value = "origin/master";
				commitFields.base.focus();
			} else {
				showCommitMode("single");
				commitFields.commit.value = button.dataset.commitExample === "missing" ? "topic/not-fetched" : "abc1234";
				commitFields.commit.focus();
			}
		});
	commitsForm.addEventListener("submit", (event) => {
		event.preventDefault();
		const mode = commitMode.value;
		const refs = mode === "single" ? ["commit"] : ["base", "head"];
		const params = { comparison: "git-commits", repo: commitRepo.value, mode };
		let firstError;
		for (const key of refs) {
			const input = commitFields[key];
			const value = input.value.trim();
			const error = invalidRevision(value) ? "Enter one commit SHA, ref, or revision expression." : "";
			fieldError(input, `${input.id}-error`, error);
			if (error) firstError ??= input;
			params[key] = value;
		}
		if (firstError) {
			firstError.focus();
			return;
		}
		commitsDialog.close();
		open(params);
	});
	addEventListener("popstate", () => {
		for (const dialog of [mrDialog, commitsDialog]) if (dialog.open) dialog.close();
	});
	for (const button of document.querySelectorAll("[data-close-dialog]"))
		button.addEventListener("click", () => button.closest("dialog").close());
	mrInput.addEventListener("input", () => fieldError(mrInput, "mr-input-error"));
	for (const button of mrDialog.querySelectorAll("[data-example-mr]"))
		button.addEventListener("click", () => {
			mrInput.value = mrLink("app", button.dataset.exampleMr);
			fieldError(mrInput, "mr-input-error");
			mrInput.focus();
		});
	$("use-working").addEventListener("click", () => open({}));
	$("mr-form").addEventListener("submit", (event) => {
		event.preventDefault();
		const selection = parseLink(mrInput.value);
		if (!selection) {
			fieldError(mrInput, "mr-input-error", "Paste a GitLab merge request link for an example workspace project.");
			mrInput.focus();
			return;
		}
		mrDialog.close();
		open({ comparison: "gitlab-mr", ...selection });
	});
	function refresh() {
		const current = read();
		if (current.loading) return;
		if (current.type === "git-commits" && current.moving && !newer.has(current.key)) {
			newer.add(current.key);
			window.forgeFeedback.show({
				id: "newer-commits",
				text: "Refresh found a different commit comparison.",
				severity: "warning",
			});
		}
		if (current.type !== "gitlab-mr") return;
		if (current.mr === "503" && current.error && Object.hasOwn(repoPaths, current.repo)) {
			retried.add(current.key);
			window.forgeFeedback.show({ id: "mr-recovered", text: "Merge request loaded." });
		} else if (!current.error && !newer.has(current.key)) {
			newer.add(current.key);
			window.forgeFeedback.show({ id: "newer-mr", text: "Refresh found a newer MR diff.", severity: "warning" });
		}
	}
	window.forgeComparison = { read, renderLabel, refresh };
})();
