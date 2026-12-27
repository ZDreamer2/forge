(() => {
	const $ = (id) => document.getElementById(id);
	const directory = "plans/ZDreamer/";
	const issues = {
		"30476-SeriyaDorabotok2Po": {
			title: "Forge workspace review",
			goal: "Compare planned changes with the actual implementation across repositories, without losing the selected file.",
			roadmap: window.forgeRoadmaps.forge,
		},
		"30510-TenderReview": {
			title: "Tender review",
			goal: "Show the reviewer why a tender matched the search and which details still need attention.",
			roadmap: window.forgeRoadmaps.tender,
		},
		"30740-SeriyaDorabotok3Po": {
			title: "Forge workspace navigation",
			goal: "Review the Forge workspace UI in a Herdr App pane and in a wider standalone browser.",
			roadmap: window.forgeRoadmaps.workspace,
		},
		"90001-TravelingLibraryCatalog": {
			title: "Traveling library catalog",
			goal: "Find a book and choose a pickup stop on the traveling library’s route.",
			roadmap: window.forgeRoadmaps.library,
		},
		"30419-WorkspaceNotes": {
			title: "Workspace notes",
			goal: "Collect examples of handoffs between development workspaces before planning the next iteration.",
		},
		"30761-GeographicTenderSearch": {
			title: "Geographic search",
			goal: "Distinguish customer location from delivery region when matching tenders.",
			roadmap: window.forgeRoadmaps.geography,
		},
	};
	const defaults = {
		bico: "30476-SeriyaDorabotok2Po",
		bico2: "90001-TravelingLibraryCatalog",
		bico3: "30510-TenderReview",
		bico4: "30740-SeriyaDorabotok3Po",
		bico5: "",
	};
	const gitState = {
		bico: [
			{ path: ".", ahead: 3 },
			{ path: "ai/bc-plugins", ahead: 0 },
			{ path: "library/tools/forge", ahead: 1 },
		],
		bico2: [
			{ path: ".", ahead: 12 },
			{ path: "library/tools/forge", ahead: 0 },
		],
		bico3: [{ path: ".", ahead: 0 }],
		bico4: [
			{ path: ".", ahead: 0 },
			{ path: "library/tools/forge", ahead: 1 },
		],
		bico5: [
			{ path: ".", ahead: 0 },
			{ path: "library/tools/forge", ahead: null, reason: "Configured upstream unavailable" },
		],
	};
	const expandedCommits = new Set();
	const agents = [
		{
			workspace: "bico",
			id: "t1",
			name: "Builder",
			kind: "Pi",
			state: "Working",
			task: "Connect the comparison picker to the review URL.",
			output: "Updated the selection handlers. Running the navigation tests…",
		},
		{
			workspace: "bico",
			id: "t2",
			name: "Review",
			kind: "Antigravity",
			state: "Idle",
			task: "Check the saved review links.",
			output: "The selected path survives refresh. Ready for the next comparison.",
		},
		{
			workspace: "bico2",
			id: "t1",
			name: "Research",
			kind: "Pi",
			state: "Done",
			task: "Compare customer and delivery regions.",
			output: "Finished checking the location examples. Two cases need review.",
		},
		{
			workspace: "bico3",
			id: "t1",
			name: "Tests",
			kind: "Pi",
			state: "Done",
			task: "Run the tender review tests.",
			output: "24 tests passed. No snapshots changed.",
		},
		{
			workspace: "bico3",
			id: "t2",
			name: "Planner",
			kind: "Pi",
			state: "Needs input",
			task: "Plan the tender review screen.",
			output: "Should the match explanation be visible on every tender or only when a reviewer expands it?",
		},
		{
			workspace: "bico4",
			id: "t1",
			name: "Notes",
			kind: "Antigravity",
			state: "Idle",
			task: "Summarize review handoffs.",
			output: "Saved the examples in IssueSpec.md.",
		},
	];
	const priority = ["Needs input", "Done", "Working", "Idle"];
	function activityMark(state) {
		const icon = { "Needs input": "!", Done: "✓", Working: "◔", Idle: "○" }[state];
		return `<span class="activity-mark" aria-hidden="true" title="${state}">${icon ?? ""}</span>`;
	}
	const comment = $("sample-comment");
	const commentText = comment.querySelector("textarea");
	const sampleFile = "src/Modules/Tender/Components/TenderList.tsx";
	const mixed = $("mixed-availability");
	const views = [...document.querySelectorAll("#destinations [data-view]")];
	const spaces = {};
	for (const [name, issue] of Object.entries(defaults)) {
		spaces[name] = { issue, last: "", locations: {}, prompts: {}, comment: "", ...load(name) };
		if (spaces[name].issue === "30761-GeographicSearch") spaces[name].issue = defaults.bico2;
	}
	let current;
	let session;
	let pendingScenario = false;
	let failedPath;
	function load(name) {
		try {
			return JSON.parse(localStorage.getItem(`forge-demo:${name}`));
		} catch {
			return null;
		}
	}
	function save() {
		try {
			localStorage.setItem(`forge-demo:${current}`, JSON.stringify(spaces[current]));
		} catch {
			// Simulated workspace switches still work in memory.
		}
	}
	function button(text, action) {
		const item = document.createElement("button");
		item.textContent = text;
		item.addEventListener("click", action);
		return item;
	}
	function go(workspace, params) {
		const url = new URL(location.href);
		url.search = new URLSearchParams(params);
		url.searchParams.set("workspace", workspace);
		if (url.href === location.href) return;
		history.pushState({}, "", url);
		document.dispatchEvent(new Event("comparisonchange"));
	}
	function openView(view) {
		const state = spaces[current];
		const saved = new URLSearchParams(state.locations[view]);
		if (view === "plan") {
			const plan = latest();
			if (!plan) return;
			if (saved.get("planPath") !== plan.path) return go(current, { comparison: "chunk-plan", planPath: plan.path });
		}
		if (saved.size) return go(current, saved);
		if (view === "agent") return openAgent(agents.find((agent) => agent.workspace === current));
		go(current, view === "issue" ? { view } : {});
	}
	function openAgent(agent) {
		if (!agent) return go(current, { view: "agent" });
		go(agent.workspace, { view: "agent", agent: agent.id });
	}
	function showSidebar(visible) {
		$("workspace-rail").hidden = !visible;
		$("rail-open").hidden = visible;
	}
	$("rail-close").onclick = () => {
		showSidebar(false);
		$("rail-open").focus();
	};
	$("rail-open").onclick = () => {
		showSidebar(true);
		$("rail-close").focus();
	};
	const narrow = matchMedia("(max-width: 1000px)");
	showSidebar(!narrow.matches);
	narrow.onchange = () => showSidebar(!narrow.matches);
	const workspacePicker = $("workspace-picker");
	const workspaceTrigger = $("workspace-trigger");
	workspacePicker.onkeydown = (event) => {
		const item = event.target;
		const next = {
			ArrowDown: item.nextElementSibling ?? workspacePicker.firstElementChild,
			ArrowUp: item.previousElementSibling ?? workspacePicker.lastElementChild,
			Home: workspacePicker.firstElementChild,
			End: workspacePicker.lastElementChild,
		}[event.key];
		if (!next) return;
		event.preventDefault();
		next.focus();
	};
	workspacePicker.onfocusout = (event) => {
		if (!workspacePicker.contains(event.relatedTarget) && event.relatedTarget !== workspaceTrigger) {
			workspacePicker.hidePopover();
		}
	};
	function appendCommits(row, name) {
		const repositories = gitState[name];
		const outgoing = repositories.filter((repo) => repo.ahead > 0);
		const max = Math.max(0, ...outgoing.map((repo) => repo.ahead));
		const unavailable = repositories.filter((repo) => repo.ahead === null);
		const details = document.createElement("div");
		details.className = "commit-details";
		details.id = `commits-${name}`;
		for (const repo of outgoing) {
			const line = document.createElement("div");
			line.innerHTML = `<strong>${repo.path}</strong> · ${repo.ahead} ahead of upstream`;
			details.append(line);
		}
		if (unavailable.length) {
			const reasons = new Set(unavailable.map((repo) => repo.reason));
			details.append(`Incomplete counts: ${[...reasons].join("; ")}`);
		} else if (!max) details.append("No outgoing commits");
		const count = [max ? `↑ ${max}` : "", unavailable.length ? "?" : ""].filter(Boolean).join(" ");
		const toggle = button(count, () => {
			if (details.hidden) expandedCommits.add(name);
			else expandedCommits.delete(name);
			update();
		});
		function update() {
			details.hidden = !expandedCommits.has(name);
			toggle.setAttribute("aria-expanded", String(!details.hidden));
		}
		toggle.className = "outgoing";
		toggle.setAttribute("aria-label", `Outgoing commits for ${name}`);
		toggle.setAttribute("aria-controls", details.id);
		const description = [max && `Highest known count: ${max}`, unavailable.length && "Incomplete counts"];
		toggle.setAttribute("aria-description", description.filter(Boolean).join(". ") || "No outgoing commits");
		update();
		row.append(toggle, details);
	}
	function renderRail() {
		const ordered = [...agents].sort((a, b) => priority.indexOf(a.state) - priority.indexOf(b.state));
		const list = $("server-list");
		list.replaceChildren();
		workspacePicker.replaceChildren();
		for (const [name, state] of Object.entries(spaces)) {
			const status = (mixed.checked && { bico3: "unavailable", bico4: "stale", bico5: "unknown" }[name]) || "reachable";
			const activity = ordered.find((agent) => agent.workspace === name)?.state ?? "No agents";
			const issue = state.scenario === "unavailable" ? "Current issue unavailable" : state.issue || "No current issue";
			const row = document.createElement("div");
			row.className = "workspace-row";
			function resume() {
				if (name !== current) go(name, state.last);
				if (narrow.matches) showSidebar(false);
			}
			const item = button("", resume);
			item.dataset.server = name;
			item.dataset.activity = activity;
			item.dataset.search = `${name} · ${issue}`;
			if (name === current) item.setAttribute("aria-current", "page");
			const issueName = issue.replace(/^\d+-(?=.)/, "");
			const stale = state.scenario === "stale";
			item.title = stale ? `${issueName} (stale)` : issueName;
			item.setAttribute("aria-label", `${name}, ${item.title}, ${activity}, server ${status}`);
			const availability = status === "reachable" ? "" : `<span class="server-status">${status}</span>`;
			const marker = stale ? `<span class="issue-stale">(stale)</span>` : "";
			item.innerHTML = `${activityMark(activity)}<strong>${name}${availability}</strong><span class="rail-detail"></span>${marker}`;
			item.querySelector(".rail-detail").textContent = issueName;
			const choice = item.cloneNode(true);
			choice.autofocus = name === current;
			choice.onclick = () => {
				workspacePicker.hidePopover();
				workspaceTrigger.focus();
				resume();
			};
			workspacePicker.append(choice);
			row.append(item);
			appendCommits(row, name);
			list.append(row);
		}
		$("agent-list").replaceChildren(
			...ordered.map((agent) => {
				const item = button("", () => {
					openAgent(agent);
					if (narrow.matches) showSidebar(false);
				});
				item.dataset.activity = agent.state;
				item.dataset.search = `${agent.workspace} / ${agent.name} · ${agent.kind} · ${agent.state}`;
				if (agent === session) item.setAttribute("aria-current", "page");
				item.innerHTML = `${activityMark(agent.state)}<strong>${agent.workspace} <span> / </span>${agent.name}</strong><span class="rail-detail">${agent.kind} · <b>${agent.state}</b></span>`;
				return item;
			}),
		);
	}
	mixed.onchange = renderRail;
	function latest() {
		return window.forgeComparison.latest(directory + spaces[current].issue);
	}
	function renderIssueHeader() {
		const { issue, scenario = "selected" } = spaces[current];
		const text =
			scenario === "unavailable"
				? "Current issue unavailable"
				: scenario === "long"
					? `/workspaces/shared/development/${directory}${issue}`
					: issue
						? directory + issue
						: "No current issue";
		const label = text + (scenario === "stale" ? " (stale)" : "");
		$("current-issue").textContent = label;
		$("current-issue").dataset.state = $("issue-trigger").dataset.state = scenario;
		$("issue-trigger").title =
			scenario === "stale" ? `${label} · Could not refresh current issue. Use Refresh to retry.` : text;
		$("issue-trigger").setAttribute("aria-label", `Switch current issue: ${label}`);
		const plan = latest();
		const tab = document.querySelector('[data-view="plan"]');
		tab.disabled = !plan;
		tab.title = plan ? `Open latest plan: ${plan.chunk} · ${plan.title}` : `No ChunkPlan · ${text}`;
	}
	function renderIssue(params) {
		const key = spaces[current].issue;
		const issue = issues[key];
		const pane = $("issue-view");
		if (!issue) {
			pane.replaceChildren(
				$("current-issue").textContent,
				button("Choose issue", () => $("issue-trigger").click()),
			);
			return;
		}
		const spec = params.get("section") === "spec";
		pane.innerHTML = `<div class="issue-toolbar"><div class="segments" role="group" aria-label="Issue document"><button title="IssueRoadmap.md" aria-pressed="${!spec}" class="${spec ? "" : "active"}">Roadmap</button><button title="IssueSpec.md" aria-pressed="${spec}" class="${spec ? "active" : ""}">Specification</button></div></div><article></article>`;
		const [roadmap, specification] = pane.querySelectorAll("button");
		roadmap.onclick = () => go(current, { view: "issue" });
		specification.onclick = () => go(current, { view: "issue", section: "spec" });
		const content = pane.querySelector("article");
		if (spec) {
			content.className = "markdown-body";
			content.innerHTML = window.forgeMarkdown(
				`# ${issue.title}\n\n## Issue goal\n\n${issue.goal}`,
				`${directory}${key}/IssueSpec.md`,
			);
		} else if (issue.roadmap) {
			window.renderRoadmap(
				content,
				pane.querySelector(".issue-toolbar"),
				issue.roadmap,
				`${directory}${key}/IssueRoadmap.md`,
			);
		} else {
			content.textContent = "No roadmap yet. Open Specification for context.";
		}
		content.onclick = (event) => {
			const link = event.target.closest("[data-md-link]");
			if (!link) return;
			event.preventDefault();
			event.stopPropagation();
			const path = link.dataset.mdLink;
			if (path === `${directory}${key}/IssueSpec.md`) specification.click();
			else if (window.forgeComparison.hasPlan(path)) go(current, { comparison: "chunk-plan", planPath: path });
			else window.forgeFeedback.show({ id: "md-link", text: `“${path}” isn’t bundled in this prototype.` });
		};
	}
	function changeIssue(issue, scenario = "selected") {
		Object.assign(spaces[current], { issue, scenario });
		renderShell();
	}
	function chooseIssue(key) {
		if ($("fail-issue-save").checked) {
			$("fail-issue-save").checked = false;
			failedPath = key;
			$("issue-switch-error").textContent = `Could not switch to ${key}. The current issue did not change.`;
			$("issue-retry").hidden = false;
			return;
		}
		changeIssue(key);
		$("issue-dialog").close();
	}
	$("issue-scenario").onchange = () => {
		pendingScenario = true;
	};
	$("refresh").addEventListener("click", () => {
		if (!pendingScenario) return;
		pendingScenario = false;
		const scenario = $("issue-scenario").value;
		const example = {
			none: "",
			unavailable: "",
			long: "30476-A-very-long-issue-directory-name-for-header-overflow-in-the-current-development-workspace",
		};
		changeIssue(example[scenario] ?? defaults[current], scenario);
	});
	$("issue-trigger").onclick = () => {
		$("issue-switch-error").textContent = "";
		$("issue-retry").hidden = true;
		$("issue-choices").replaceChildren(
			...Object.keys(issues).map((key) => {
				const row = document.createElement("li");
				const choice = button(key, () => chooseIssue(key));
				choice.title = directory + key;
				if (key === spaces[current].issue) {
					choice.setAttribute("aria-current", "true");
					choice.disabled = true;
					choice.append(Object.assign(document.createElement("small"), { textContent: "Current" }));
				}
				row.append(choice);
				return row;
			}),
		);
		$("issue-dialog").showModal();
		$("issue-choices").querySelector("button:not(:disabled)").focus();
	};
	$("issue-retry").onclick = () => chooseIssue(failedPath);
	function renderAgent() {
		const local = agents.filter((agent) => agent.workspace === current);
		$("sessions").replaceChildren(
			...local.map((agent) => {
				const tab = button(`${agent.name} · ${agent.state}`, () => openAgent(agent));
				if (agent === session) tab.setAttribute("aria-current", "page");
				return tab;
			}),
		);
		$("composer").hidden = !session;
		if (!session) {
			$("screen").textContent = local.length
				? "Session unavailable. Choose a session above."
				: "No active agents in this workspace.";
			return;
		}
		$("screen").innerHTML =
			`<header>${session.kind} · ${current} / ${session.name}<span>Read-only · simulated</span></header><pre><b>❯</b> ${session.task}\n\n<span>  Read</span>  IssueSpec.md\n<span>  Read</span>  IssueRoadmap.md\n\n${session.output}</pre>`;
		if (session.sent) $("screen").querySelector("pre").append(`\n\n❯ ${session.sent}`);
		$("recipient").textContent = `Message ${current} / ${session.name}`;
		$("prompt").value = spaces[current].prompts[session.id] ?? "";
	}
	$("prompt").oninput = () => {
		spaces[current].prompts[session.id] = $("prompt").value;
		save();
	};
	$("composer").onsubmit = (event) => {
		event.preventDefault();
		if (!session || !$("prompt").value.trim()) return;
		session.sent = $("prompt").value;
		session.state = "Working";
		delete spaces[current].prompts[session.id];
		save();
		renderAgent();
		renderRail();
	};
	function updateDraft() {
		$("review-draft").hidden = !commentText.value.trim();
	}
	commentText.oninput = () => {
		spaces[current].comment = commentText.value;
		updateDraft();
		save();
	};
	$("review-draft").onclick = () => {
		if ($("scenario").value === "empty") $("scenario").value = "normal";
		go(current, { file: sampleFile });
		if (!comment.isConnected) document.querySelector('[data-mode="unified"]')?.click();
		comment.open = true;
		commentText.focus();
	};
	function renderShell() {
		workspacePicker.hidePopover();
		const params = new URLSearchParams(location.search);
		const name = params.get("workspace");
		const workspace = Object.hasOwn(spaces, name) ? name : "bico";
		const state = spaces[workspace];
		if (workspace !== current) {
			current = workspace;
			$("workspace-name").textContent = current;
			workspaceTrigger.setAttribute("aria-label", `Switch workspace: ${current}`);
			workspaceTrigger.title = `/workspaces/${current}/newbicotender.ru`;
			commentText.value = state.comment;
			comment.open = Boolean(state.comment);
			updateDraft();
			pendingScenario = false;
			$("issue-scenario").value = state.scenario ?? "selected";
			$("fail-issue-save").checked = false;
			$("scenario").value = "normal";
		}
		const type = window.forgeComparison.read().type;
		const view =
			params.get("view") === "agent" || params.get("view") === "issue"
				? params.get("view")
				: type === "working"
					? "changes"
					: type === "chunk-plan"
						? "plan"
						: "more";
		state.last = params.toString();
		state.locations[view] = state.last;
		save();
		session =
			view === "agent"
				? agents.find((agent) => agent.workspace === current && agent.id === params.get("agent"))
				: undefined;
		renderIssueHeader();
		renderRail();
		for (const tab of [...views, $("other-views")]) {
			if ((tab.dataset.view ?? "more") === view) tab.setAttribute("aria-current", "page");
			else tab.removeAttribute("aria-current");
		}
		$("issue-view").hidden = view !== "issue";
		$("agent-view").hidden = view !== "agent";
		document.querySelector(".review").hidden = view === "issue" || view === "agent";
		if (view === "issue") renderIssue(params);
		if (view === "agent") renderAgent();
	}
	for (const tab of views) tab.onclick = () => openView(tab.dataset.view);
	const quick = $("quick-dialog");
	function results() {
		const term = $("quick-filter").value.trim().toLowerCase();
		const targets = [
			...views,
			$("open-mr-dialog"),
			$("open-commits-dialog"),
			...$("server-list").querySelectorAll("[data-server]"),
			...$("agent-list").children,
		];
		const matches = [];
		for (const target of targets) {
			const label = target.dataset.search ?? target.textContent.trim();
			if (target.disabled || !(label.toLowerCase().includes(term) || (term === "mr" && label === "Merge request")))
				continue;
			matches.push(
				button(label, () => {
					quick.close();
					target.click();
				}),
			);
		}
		$("quick-results").replaceChildren(...(matches.length ? matches : ["No matching destinations"]));
		$("quick-results").scrollTop = 0;
	}
	$("quick-open").onclick = () => {
		$("quick-filter").value = "";
		results();
		quick.showModal();
	};
	$("quick-filter").oninput = results;
	quick.onkeydown = (event) => {
		const focused = document.activeElement;
		const first = $("quick-results").firstElementChild;
		if (event.key === "Enter" && focused === $("quick-filter")) {
			event.preventDefault();
			first?.click();
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (event.key === "ArrowDown") (focused === $("quick-filter") ? first : focused.nextElementSibling)?.focus();
			else (focused.previousElementSibling ?? $("quick-filter")).focus();
		}
	};
	document.addEventListener("keydown", (event) => {
		if ((event.ctrlKey || event.metaKey) && event.code === "KeyK" && !document.querySelector("dialog[open]")) {
			event.preventDefault();
			$("quick-open").click();
		}
		if (event.key === "Escape" && narrow.matches) showSidebar(false);
	});
	addEventListener("popstate", renderShell);
	document.addEventListener("comparisonchange", renderShell);
	document.addEventListener("fileselected", renderShell);
	document.addEventListener("DOMContentLoaded", renderShell);
})();
