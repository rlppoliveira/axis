/* Related context: canonical sources, local relationships and official Jira links. */
const relatedWorkspace = { items: [], jira: null };
const relatedGroups = [
  ["ServiceNow Incidents & Requests", ["ServiceNow ticket"]],
  ["Related Emails", ["Email"]],
  ["Related Meetings", ["Meeting transcript"]],
  ["Decisions", ["Decision"]],
  ["Action Items", ["Task"]],
  ["Follow-ups", ["Follow-up"]],
  ["Dependencies", ["Dependency", "Jira issue"]],
  ["Private note references", ["Personal note"]],
  [
    "Documentation",
    [
      "Word document",
      "Confluence page",
      "Functional Specification",
      "Technical Specification",
      "Deployment Documentation",
      "Test Scenarios",
      "Business Requirements",
      "Release Notes",
    ],
  ],
];
function resetRelatedWorkspace() {
  integrationDetails.open = false;
  reuse.open = false;
  discovery.open = false;
  learningLibrary.open = false;
  learningLibrary.querySelector("form").reset();
  $("#learning-library-results").replaceChildren();
  knowledgeSourceCatalog.open = false;
  knowledgeSourceForm.reset();
  $("#knowledge-source-state").textContent = "";
  $("#knowledge-source-list").replaceChildren();
  discovery.querySelector("form").reset();
  $("#knowledge-results").replaceChildren();
  $("#knowledge-feedback").textContent = "";
  relatedWorkspace.items = [];
  relatedWorkspace.jira = null;
  $("#related-search").value = "";
  $("#related-category").value = "";
  $("#shared-reference-results").textContent = "";
  $("#integration-state-list").textContent = "";
}
function updateRelatedJira(data) {
  relatedWorkspace.jira = data;
  renderRelatedWorkspace();
}
async function loadRelatedWorkspace() {
  const key = sideEditor.key,
    serial = jiraQuickViewSerial;
  const data = await draftRequest(
    `/api/issues/${encodeURIComponent(key)}/context`,
  );
  if (serial !== jiraQuickViewSerial) return;
  relatedWorkspace.items = data.items;
  renderRelatedWorkspace();
}
function renderRelatedWorkspace() {
  const query = $("#related-search").value.toLowerCase().trim(),
    category = $("#related-category").value;
  const matches = (item) =>
    `${item.title || item.summary || ""} ${item.source_ref || item.key || ""} ${item.body || ""} ${item.source_status || item.status || ""}`
      .toLowerCase()
      .includes(query);
  const official = relatedWorkspace.jira;
  const jiraItems = official
    ? [
        ...(official.parent
          ? [{ ...official.parent, relationship: "Parent" }]
          : []),
        ...(official.children || []).map((item) => ({
          ...item,
          relationship: "Child",
        })),
      ]
    : [];
  const jiraLink = (item) =>
    `<article class="context-entry"><small>Official Jira relationship · ${escapeHtml(item.relationship || "Linked")}</small><button type="button" class="history-button" data-related-ticket="${escapeHtml(item.key)}">${escapeHtml(item.key)} · ${escapeHtml(item.summary)}</button><p>${escapeHtml(item.issueType || "Issue")} · ${escapeHtml(item.status || "Unknown")}</p></article>`;
  let html = "";
  if (!category || category === "Linked Jira Issues")
    html += `<section class="related-group"><h4>Linked Jira Issues</h4>${jiraItems.filter(matches).map(jiraLink).join("") || `<p class="panel-hint">${official ? "No matching Jira parent or children." : "Jira relationships have not loaded. Refresh Overview to retry."}</p>`}</section>`;
  for (const [heading, kinds] of relatedGroups) {
    if (category && category !== heading) continue;
    const items = relatedWorkspace.items.filter(
      (item) => kinds.includes(item.kind) && matches(item),
    );
    let rows = items
      .map(
        (item) =>
          `<article class="context-entry" data-context-id="${item.id}"><small>${escapeHtml(item.kind)} · ${item.origin === "AI" ? "AI suggestion" : "AXIS local relationship"} · ${escapeHtml(item.relation_state)}</small><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.body)}</p><small>Reference: ${escapeHtml(item.source_ref || String(item.entity_id))} · Source status: ${escapeHtml(item.source_status || "Unknown")} · ${escapeHtml(item.source_date ? formatNoteTimestamp(item.source_date) : "Source date unknown")}</small>${item.kind === "Personal note" && /^note:\d+$/.test(item.source_ref) ? `<button type="button" class="history-button" data-view-private-note="${item.source_ref.slice(5)}">Read private note</button>` : safeReferenceUrl(item.url) ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open original source</a>` : ""}<div class="note-history-actions">${item.relation_state === "suggested" ? `<button type="button" data-relation-decision="confirmed">Accept link</button><button type="button" data-relation-decision="rejected">Reject link</button>` : ""}<button type="button" data-remove-context="${item.id}" class="history-button">Remove relationship</button></div><div class="related-note-preview"></div></article>`,
      )
      .join("");
    if (heading === "Dependencies" && official)
      rows =
        (official.links || [])
          .map((link) => ({ ...link.issue, relationship: link.relationship }))
          .filter(matches)
          .map(jiraLink)
          .join("") + rows;
    if (heading === "Follow-ups" && !query) {
      const issue = state.issues.find((item) => item.key === sideEditor.key);
      if (issue?.followUpDate)
        rows += `<article class="context-entry"><small>AXIS tracking · shared follow-up</small><p>${escapeHtml(issue.followUpDate)}</p><button class="history-button" type="button" data-related-followup>View / reschedule</button></article>`;
    }
    if (rows || category)
      html += `<section class="related-group"><h4>${heading}</h4>${rows || '<p class="panel-hint">No matching references.</p>'}</section>`;
  }
  $("#related-list").innerHTML =
    html ||
    '<p class="panel-hint">No related information matches this search.</p>';
}
const relatedPanel = $('[data-quick-panel="related"]');
relatedPanel.querySelector(".panel-hint").textContent =
  "Official Jira relationships and local AXIS references. External services are not synchronized; source status and dates on manual references are user-provided.";
const tools = document.createElement("div");
tools.className = "related-search-tools";
tools.innerHTML =
  '<input id="related-search" class="text-input" type="search" placeholder="Search related context…" aria-label="Search related context"><select id="related-category" class="text-input" aria-label="Related category"><option value="">All categories</option><option>Linked Jira Issues</option>' +
  relatedGroups.map(([name]) => `<option>${name}</option>`).join("") +
  "</select>";
$("#related-list").before(tools);
$("#related-search").oninput = renderRelatedWorkspace;
$("#related-category").onchange = renderRelatedWorkspace;
const addDetails = document.createElement("details");
addDetails.className = "overview-disclosure";
addDetails.innerHTML = "<summary>Add relationship manually</summary>";
$("#related-form").before(addDetails);
addDetails.append($("#related-form"));
for (const kind of ["Dependency", "Jira issue"]) {
  const option = document.createElement("option");
  option.textContent = kind;
  $("#related-type").append(option);
}
const fields = document.createElement("div");
fields.className = "panel-form";
fields.innerHTML =
  '<label>Source reference ID (optional)<input id="related-source-ref" class="text-input" maxlength="200"></label><label>Source status (if known)<input id="related-source-status" class="text-input" maxlength="100" placeholder="Unknown"></label><label>Source date (if known)<input id="related-source-date" class="text-input" type="date"></label><label class="related-proposal-toggle"><input id="related-proposed" type="checkbox"> Propose this relationship for review</label>';
$('#related-form button[type="submit"]').before(fields);
const reuse = document.createElement("details");
reuse.className = "overview-disclosure";
reuse.innerHTML =
  '<summary>Link an existing AXIS reference</summary><form id="shared-reference-search" class="panel-form"><label>Search shared sources<input id="shared-reference-query" class="text-input" type="search"></label><button type="submit" class="history-button">Search references</button></form><button type="button" id="find-private-notes" class="history-button">Choose an existing private note</button><div id="shared-reference-results"></div>';
addDetails.after(reuse);
const discovery = document.createElement("details");
discovery.className = "overview-disclosure";
discovery.innerHTML = `<summary>Validate idea</summary>
  <form id="knowledge-search" class="panel-form">
    <label>Idea or capability<textarea class="text-input" name="objective" rows="2" minlength="3" maxlength="500" required></textarea></label>
    <button type="submit" class="history-button">Find existing solutions</button>
  </form>
  <details class="overview-disclosure"><summary>Jira history</summary>
    <p class="panel-hint">Import up to 30 issues at a time from this Jira project.</p>
    <button type="button" class="history-button" data-knowledge-import="next">Import next batch</button>
    <button type="button" class="history-button" data-knowledge-import="restart">Restart from recent issues</button>
  </details>
  <p class="panel-hint" id="knowledge-feedback" role="status"></p>
  <div id="knowledge-results"></div>`;
addDetails.before(discovery);
const learningLibrary = document.createElement("details");
learningLibrary.id = "knowledge-learning-memory";
learningLibrary.className = "overview-disclosure";
learningLibrary.innerHTML = `<summary>Learning Memory</summary>
  <form class="panel-form">
    <label>Search validated guidance<input class="text-input" maxlength="500" type="search" name="q"></label>
    <button type="submit" class="history-button">Search learning</button>
  </form>
  <div id="learning-library-results" aria-live="polite"></div>`;
discovery.after(learningLibrary);
const learningSearch = learningLibrary.querySelector("form");
function loadLearningLibrary() {
  const key = sideEditor.key;
  const serial = jiraQuickViewSerial;
  if (!key) return;
  const area = $("#learning-library-results");
  sideAction(async () => {
    area.textContent = "Loading learning…";
    try {
      const result = await draftRequest(
        `/api/issues/${encodeURIComponent(key)}/knowledge/learning?q=${encodeURIComponent(learningSearch.elements.q.value)}`,
      );
      if (serial !== jiraQuickViewSerial) return;
      area.innerHTML =
        result.items
          .map(
            (item) => `<article class="context-entry">
        <small>${escapeHtml(item.category)} · ${escapeHtml(item.state)} · ${escapeHtml(item.scope)}${item.scopeValue ? ` · ${escapeHtml(item.scopeValue)}` : ""}${item.outdated && item.state === "validated" ? " · Evidence needs revalidation" : ""}</small>
        <p>${escapeHtml(item.guidance)}</p>
        <p class="panel-hint">${escapeHtml(item.issueKey)} · v${item.version}</p>
        ${wordReviewLink(item.review)}
      </article>`,
          )
          .join("") || '<p class="panel-hint">No learning records matched.</p>';
    } catch (error) {
      if (serial === jiraQuickViewSerial) area.textContent = error.message;
    }
  });
}
learningLibrary.addEventListener("toggle", () => {
  if (learningLibrary.open) loadLearningLibrary();
});
learningSearch.onsubmit = (event) => {
  event.preventDefault();
  loadLearningLibrary();
};
const knowledgeSourceCatalog = document.createElement("details");
knowledgeSourceCatalog.id = "knowledge-source-catalog";
knowledgeSourceCatalog.className = "overview-disclosure";
knowledgeSourceCatalog.innerHTML = `
  <summary>Index documentation source</summary>
  <form class="panel-form">
    <label>Source type<select class="text-input" name="kind" required></select></label>
    <label>Product scope<select class="text-input" name="productScope" required></select></label>
    <label>Title<input class="text-input" name="title" maxlength="200" required></label>
    <label>Source reference<input class="text-input" name="reference" maxlength="200" required></label>
    <label>Source version<input class="text-input" name="version" maxlength="100" required></label>
    <label>Source link (optional)<input class="text-input" name="url" type="url" maxlength="1000"></label>
    <label data-production-date hidden>Production verification date<input class="text-input" name="verifiedOn" type="date"></label>
    <label>File (optional)<input class="text-input" name="document" type="file" accept=".docx,.md,.txt"></label>
    <label>Excerpt (if no file)<textarea class="text-input" name="excerpt" rows="4" maxlength="96000"></textarea></label>
    <label><input type="checkbox" name="authorized" value="yes" required> I am authorized to share this source with users who can access this Jira and its project.</label>
    <button class="history-button" type="submit" disabled>Index version</button>
  </form>
  <p class="panel-hint" id="knowledge-source-state" role="status"></p>
  <div id="knowledge-source-list"></div>`;
discovery.insertBefore(knowledgeSourceCatalog, $("#knowledge-feedback"));
const knowledgeSourceForm = knowledgeSourceCatalog.querySelector("form");
const knowledgeSourceButton = knowledgeSourceForm.querySelector("button");

function knowledgeSourcePath(key) {
  return `/api/issues/${encodeURIComponent(key)}/knowledge/sources`;
}

function updateKnowledgeSourceType() {
  const { kind, productScope, verifiedOn } = knowledgeSourceForm.elements;
  const vendor = kind.value.startsWith("Broadcom");
  if (vendor) productScope.value = "Standard Clarity";
  productScope.disabled = vendor;
  const production = kind.value === "Production verification";
  verifiedOn.required = production;
  knowledgeSourceForm.querySelector("[data-production-date]").hidden =
    !production;
}
knowledgeSourceForm.elements.kind.onchange = updateKnowledgeSourceType;

async function loadKnowledgeSources(key, serial) {
  const result = await draftRequest(knowledgeSourcePath(key));
  if (serial !== jiraQuickViewSerial) return;
  for (const [name, values] of [
    ["kind", result.kinds],
    ["productScope", result.productScopes],
  ]) {
    const select = knowledgeSourceForm.elements[name];
    const current = select.value;
    select.replaceChildren(...values.map((value) => new Option(value, value)));
    if (values.includes(current)) select.value = current;
  }
  updateKnowledgeSourceType();
  $("#knowledge-source-list").innerHTML =
    result.sources
      .map(
        (source) =>
          `<article class="context-entry"><strong>${escapeHtml(source.title)}</strong>
      <p>${escapeHtml(source.kind)} · ${escapeHtml(source.product_scope)} · ${escapeHtml(source.version)} · ${escapeHtml(source.issue_key)}</p>
      ${source.issue_key === key ? `<button class="history-button" type="button" data-withdraw-source="${escapeHtml(source.source_id)}" data-source-version="${escapeHtml(source.version)}">Withdraw from search</button>` : ""}
    </article>`,
      )
      .join("") ||
    '<p class="panel-hint">No active sources for this project.</p>';
}
function withKnowledgeSources(action, feedback) {
  const key = sideEditor.key;
  const serial = jiraQuickViewSerial;
  if (!key) return;
  sideAction(async () => {
    knowledgeSourceButton.disabled = true;
    const state = $("#knowledge-source-state");
    try {
      await action(knowledgeSourcePath(key));
      await loadKnowledgeSources(key, serial);
      if (serial === jiraQuickViewSerial) state.textContent = feedback;
    } catch (error) {
      if (serial === jiraQuickViewSerial) state.textContent = error.message;
    } finally {
      if (serial === jiraQuickViewSerial)
        knowledgeSourceButton.disabled = false;
    }
  });
}
knowledgeSourceCatalog.addEventListener("toggle", () => {
  if (knowledgeSourceCatalog.open) withKnowledgeSources(async () => {}, "");
});
knowledgeSourceForm.onsubmit = (event) => {
  event.preventDefault();
  const fields = new FormData(knowledgeSourceForm);
  withKnowledgeSources(async (path) => {
    await draftRequest(path, "POST", fields);
    knowledgeSourceForm.elements.document.value = "";
    knowledgeSourceForm.elements.excerpt.value = "";
  }, "Source version indexed.");
};
$("#knowledge-source-list").onclick = (event) => {
  const button = event.target.closest("[data-withdraw-source]");
  if (!button) return;
  button.disabled = true;
  withKnowledgeSources(async (path) => {
    try {
      await draftRequest(path, "DELETE", {
        id: button.dataset.withdrawSource,
        version: button.dataset.sourceVersion,
      });
    } finally {
      button.disabled = false;
    }
  }, "Source withdrawn from search.");
};

function openKnowledgeDiscovery(objective) {
  switchQuickTab("related");
  discovery.open = true;
  const form = $("#knowledge-search");
  form.elements.objective.value = objective.slice(0, 500);
  form.elements.objective.focus();
  if (objective.trim().length >= 3) form.requestSubmit();
}
function knowledgeAction(action, data, show) {
  const key = sideEditor.key;
  const serial = jiraQuickViewSerial;
  if (!key) return;
  sideAction(async () => {
    const feedback = $("#knowledge-feedback");
    feedback.textContent =
      action === "sync"
        ? "Importing Jira history…"
        : "Searching available evidence…";
    try {
      const result = await draftRequest(
        `/api/issues/${encodeURIComponent(key)}/knowledge/${action}`,
        "POST",
        data,
      );
      if (serial === jiraQuickViewSerial) show(result, feedback);
    } catch (error) {
      if (serial === jiraQuickViewSerial) feedback.textContent = error.message;
    }
  });
}
$("#knowledge-search").onsubmit = (event) => {
  event.preventDefault();
  knowledgeAction(
    "discover",
    { objective: event.currentTarget.elements.objective.value },
    (data, feedback) => {
      feedback.textContent = data.assessment;
      $("#knowledge-results").innerHTML = renderKnowledgeResults(data);
    },
  );
};
function renderKnowledgeResults(data, workspace = false) {
  return (
    `<p class="panel-hint">${escapeHtml(data.coverage)} ${data.moreHistory ? "More history is available to import." : ""} ${data.staleHistory ? "Some matches changed in Jira. Restart the import to refresh them." : ""}</p>` +
    data.results
      .map((item) => {
        const evidence = item.evidence;
        let sourceAction = "";
        if (workspace && item.kind === "Historical Jira") {
          sourceAction = `<button type="button" class="history-button" data-workspace-match="${escapeHtml(item.issueKey)}">Open ticket</button>`;
        } else if (
          item.kind === "Historical Jira" &&
          item.issueKey !== sideEditor.key
        ) {
          if (!jiraCore.relations.has(item.issueKey))
            jiraCore.relations.set(item.issueKey, {
              key: item.issueKey,
              summary: item.title.split(" · ").slice(1).join(" · "),
              status: evidence.workflowStatus,
            });
          sourceAction = `<button type="button" class="history-button" data-related-ticket="${escapeHtml(item.issueKey)}">Open ticket</button>`;
        } else if (item.kind === "Approved Word section") {
          const source = `/api/issues/${encodeURIComponent(item.issueKey)}/documents/impact/${evidence.reportId}/word-review/${encodeURIComponent(evidence.reviewId)}/learning/approved/${evidence.approvalVersion}`;
          sourceAction = `<a href="${source}" download>Download approved Word · v${evidence.approvalVersion}</a>`;
        } else if (safeReferenceUrl(evidence.url)) {
          sourceAction = `<a href="${escapeHtml(evidence.url)}" target="_blank" rel="noopener noreferrer">Open source</a>`;
        }
        return `<article class="context-entry">
            <small>${escapeHtml(item.kind)} · ${escapeHtml(item.relationship)}</small>
            <h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.excerpt)}</p>
            <small>${escapeHtml(item.issueKey)} · Lifecycle: ${escapeHtml(evidence.lifecycle)}
            ${evidence.workflowStatus ? ` · Source status: ${escapeHtml(evidence.workflowStatus)}` : ""}
            ${evidence.fixVersions?.length ? ` · Jira fix versions: ${escapeHtml(evidence.fixVersions.join(", "))}` : ""}
            ${evidence.sourceVersion ? ` · Source version: ${escapeHtml(evidence.sourceVersion)}` : ""}
            ${evidence.productScope ? ` · ${escapeHtml(evidence.productScope)}` : ""}
            ${evidence.updated ? ` · ${escapeHtml(formatNoteTimestamp(evidence.updated))}` : ""}</small>
            ${evidence.evidenceOrigin ? `<p class="panel-hint">${escapeHtml(evidence.evidenceOrigin)}</p>` : ""}
            ${evidence.verifiedOn ? `<p class="panel-hint">${escapeHtml(evidence.productionEvidence)} · ${escapeHtml(evidence.verifiedOn)}</p>` : ""}
            <div>${sourceAction}</div></article>`;
      })
      .join("")
  );
}
const workspaceDiscovery = $("#workspace-discovery");
const workspaceDiscoveryForm = workspaceDiscovery.querySelector("form");
const workspaceMatches = new Map();
workspaceDiscovery.addEventListener("toggle", () => {
  if (!workspaceDiscovery.open) return;
  const projects = [
    ...new Set(state.issues.map((issue) => issue.projectKey).filter(Boolean)),
  ].sort();
  $("#discovery-projects").replaceChildren(
    ...projects.map((project) => new Option(project, project)),
  );
  if (projects.length === 1 && !workspaceDiscoveryForm.elements.project.value)
    workspaceDiscoveryForm.elements.project.value = projects[0];
});
workspaceDiscoveryForm.onsubmit = async (event) => {
  event.preventDefault();
  const button = workspaceDiscoveryForm.querySelector("button");
  if (button.disabled) return;
  const feedback = workspaceDiscovery.querySelector('[role="status"]');
  const results = $("#workspace-discovery-results");
  button.disabled = true;
  feedback.textContent = "Checking project evidence…";
  results.textContent = "";
  workspaceMatches.clear();
  try {
    const data = await draftRequest("/api/knowledge/discover", "POST", {
      project: workspaceDiscoveryForm.elements.project.value
        .trim()
        .toUpperCase(),
      objective: workspaceDiscoveryForm.elements.objective.value.trim(),
    });
    feedback.textContent = data.assessment;
    results.innerHTML = renderKnowledgeResults(data, true);
    for (const item of data.results) workspaceMatches.set(item.issueKey, item);
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
$("#workspace-discovery-results").addEventListener("click", (event) => {
  const button = event.target.closest("[data-workspace-match]");
  if (!button) return;
  const item = workspaceMatches.get(button.dataset.workspaceMatch);
  if (!item) return;
  openJiraQuickView(item.issueKey, button, {
    key: item.issueKey,
    summary: item.title.split(" · ").slice(1).join(" · "),
    status: item.evidence.workflowStatus,
  });
});
discovery.addEventListener("click", (event) => {
  const button = event.target.closest("[data-knowledge-import]");
  if (button)
    knowledgeAction(
      "sync",
      { restart: button.dataset.knowledgeImport === "restart" },
      (data, feedback) => {
        feedback.textContent = `${data.processed} Jira issues checked for ${data.project}. ${data.more ? "More history is available." : "End of this import."}`;
      },
    );
});
$("#shared-reference-search").onsubmit = (event) => {
  event.preventDefault();
  sideAction(async () => {
    const data = await draftRequest(
      `/api/context/entities?q=${encodeURIComponent($("#shared-reference-query").value)}`,
    );
    $("#shared-reference-results").innerHTML =
      `<p class="panel-hint">${data.entities.length} of ${data.total} shared references</p>` +
      data.entities
        .map(
          (item) =>
            `<article class="context-entry"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.kind)} · ${item.linked_tickets} relationship(s)</p><button type="button" class="history-button" data-reuse-reference="${item.id}">Link to this ticket</button></article>`,
        )
        .join("");
  });
};
$("#find-private-notes").onclick = () =>
  sideAction(async () => {
    const data = await draftRequest("/api/notes");
    $("#shared-reference-results").innerHTML =
      data.notes
        .map(
          (note) =>
            `<article class="context-entry"><strong>Private note #${note.id}</strong><p>${escapeHtml(note.issue_key)} · ${escapeHtml(formatNoteTimestamp(note.updated_at))}</p><button type="button" class="history-button" data-reuse-note="${note.id}">Link private note</button></article>`,
        )
        .join("") || '<p class="panel-hint">No existing private notes.</p>';
  });
$("#shared-reference-results").onclick = (event) => {
  const button = event.target.closest(
    "[data-reuse-reference],[data-reuse-note]",
  );
  if (!button) return;
  sideAction(async () => {
    await draftRequest(
      `/api/issues/${encodeURIComponent(sideEditor.key)}/context`,
      "POST",
      button.dataset.reuseNote
        ? { noteId: Number(button.dataset.reuseNote) }
        : { entityId: Number(button.dataset.reuseReference) },
    );
    await loadRelatedWorkspace();
    $("#quick-action-feedback").textContent =
      "Existing source linked. No source content was copied or published.";
  });
};
$("#related-list").addEventListener("click", (event) => {
  const decision = event.target.closest("[data-relation-decision]"),
    noteButton = event.target.closest("[data-view-private-note]");
  if (event.target.closest("[data-related-followup]")) {
    $(".ticket-more-actions").open = true;
    $("#quick-review-menu").open = true;
    $("#quick-review-date").focus();
  }
  if (decision)
    sideAction(async () => {
      const id = Number(
          decision.closest("[data-context-id]").dataset.contextId,
        ),
        item = relatedWorkspace.items.find((row) => row.id === id);
      await draftRequest(
        `/api/issues/${encodeURIComponent(sideEditor.key)}/context`,
        "PATCH",
        {
          id,
          version: item.link_version,
          state: decision.dataset.relationDecision,
        },
      );
      await loadRelatedWorkspace();
    });
  if (noteButton)
    sideAction(async () => {
      const data = await draftRequest(
          `/api/context/notes/${noteButton.dataset.viewPrivateNote}`,
        ),
        area = noteButton
          .closest("[data-context-id]")
          .querySelector(".related-note-preview");
      area.innerHTML = `<small>Private · ${escapeHtml(data.note.issue_key)} · v${data.note.version}</small><pre>${escapeHtml(data.note.body)}</pre>`;
    });
});
const integrationDetails = document.createElement("details");
integrationDetails.className = "overview-disclosure";
integrationDetails.innerHTML =
  '<summary>Integration availability</summary><div id="integration-state-list"></div>';
reuse.after(integrationDetails);
integrationDetails.addEventListener("toggle", () => {
  if (integrationDetails.open) loadContextIntegrations();
});
async function loadContextIntegrations() {
  try {
    const data = await draftRequest("/api/context/integrations");
    $("#integration-state-list").innerHTML = data.integrations
      .map(
        (item) =>
          `<div class="context-entry"><strong>${escapeHtml(item.name)} · ${escapeHtml(item.state)}</strong><p class="panel-hint">${escapeHtml(item.reason)}</p><label><input type="checkbox" data-context-integration="${escapeHtml(item.name)}" ${item.enabled ? "checked" : ""}> Enable connector when configured</label></div>`,
      )
      .join("");
  } catch (error) {
    $("#integration-state-list").textContent = error.message;
  }
}
$("#integration-state-list").onchange = (event) => {
  const input = event.target.closest("[data-context-integration]");
  if (input)
    sideAction(async () => {
      await draftRequest("/api/context/integrations", "PUT", {
        name: input.dataset.contextIntegration,
        enabled: input.checked,
      });
      await loadContextIntegrations();
    });
};
$("#related-type").addEventListener("change", () => {
  if ($("#related-type").value === "Personal note") {
    reuse.open = true;
    $("#find-private-notes").click();
  }
});

function safeReferenceUrl(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}
