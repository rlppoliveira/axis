/* AXIS Intelligence: explicit context, local proposals and reviewed handoffs. */
let intelligence = { record: null, config: null, records: [] };
const intelligencePanel = document.querySelector('[data-quick-panel="ai"]');
intelligencePanel.innerHTML = `
  <h3>Intelligence briefing</h3>
  <section id="ticket-briefing" aria-live="polite"></section>
  <details id="ai-advanced" class="overview-disclosure"><summary>Advanced proposal tools</summary>
  <form id="ticket-ai-form" class="panel-form">
    <label>Action<select id="ticket-ai-action" class="text-input"><option>Smart Summary</option></select></label>
    <details class="ai-source-picker" open><summary>Context sources</summary><fieldset class="ai-context"><legend class="sr-only">Select context sources</legend>
    ${Object.entries({
      description: "Jira description",
      comments: "Jira comments",
      jira: "Related Jira issues",
      servicenow: "ServiceNow references",
      emails: "Email references",
      meetings: "Meeting references",
      notes: "Private notes",
      documentation: "Documentation references",
      related: "Decisions and tasks",
      activity: "Jira activity",
    })
      .map(
        ([value, label]) =>
          `<label><input type="checkbox" name="ai-source" value="${value}" ${value === "description" ? "checked" : ""}> ${label}</label>`,
      )
      .join("")}
    </fieldset><label class="ai-consent"><input type="checkbox" id="ai-private-consent"> I authorize local processing of the selected private notes, email and meeting context.</label>
    <button type="button" id="ai-preview" class="history-button">Preview selected context</button><div id="ai-context-preview" hidden></div></details>
    <label>Instructions (optional)<textarea id="ticket-ai-instructions" class="text-input" maxlength="4000" rows="2"></textarea></label>
    <button id="ticket-ai-generate" type="submit" class="history-button">Generate proposal</button>
  </form></details>
  <div id="ai-review-host"><section id="ticket-ai-result" hidden aria-label="Proposal review">
    <div id="ai-proposal-meta" class="panel-hint"></div><p id="ai-affected" class="panel-hint"></p>
    <label>Target<select id="ai-target" class="text-input"><option value="local">AXIS · local draft</option><option value="comment">Jira · new comment</option><option value="description">Jira · description</option><option value="status">Jira · status</option><option value="documentation">AXIS Docs · documentation draft</option></select></label>
    <details><summary>Original content</summary><pre id="ai-original" class="ai-readable"></pre></details>
    <label>Proposed content<textarea id="ticket-ai-text" class="text-input" maxlength="12000" rows="7"></textarea></label>
    <details><summary>Differences</summary><pre id="ai-difference" class="ai-readable"></pre></details>
    <h4>Reason for the change</h4><p id="ai-reason"></p>
    <details><summary>Evidence and sources</summary><div id="ai-evidence"></div><ul id="ai-sources"></ul><p id="ai-coverage" class="panel-hint"></p></details>
    <div id="ai-word-coverage" hidden class="context-entry">
      <strong>Check requirement coverage</strong>
      <p class="panel-hint" id="ai-word-coverage-status"></p><ul id="ai-word-coverage-list"></ul>
      <label class="ai-consent"><input id="ai-word-coverage-reviewed" type="checkbox"> I checked the flagged evidence and accept the remaining gaps for this review copy.</label>
    </div>
    <label class="ai-consent"><input type="checkbox" id="ai-approval"> I reviewed this text, its evidence and its target.</label>
    <div class="ai-actions"><button type="button" id="ai-save" class="history-button">Save as draft</button><button type="button" id="ai-approve" class="history-button" disabled>Approve</button><button type="button" id="ai-reject" class="history-button">Reject</button><button type="button" id="ai-regenerate" class="history-button">Regenerate</button></div>
    <button type="button" id="ai-prepare" class="history-button" disabled>Prepare approved change</button>
    <div id="ai-publication-review" hidden><p id="ai-publication-description"></p><label class="ai-consent"><input id="ai-publish-confirm" type="checkbox"> Publish this approved comment to the ticket shown above.</label><button type="button" id="ai-publish" class="history-button" disabled>Publish approved comment</button></div>
    <button type="button" id="ticket-ai-note" class="history-button">Use in private note</button>
    <p class="panel-hint">Description and status proposals open the existing Jira editor for final review. Documentation stays a local proposal until reviewed in Docs.</p>
  </section></div>
  <details id="ai-history"><summary>Saved proposals</summary><div id="ai-history-list"></div><button type="button" id="ai-history-refresh" class="history-button">Refresh proposals</button></details>
  <details id="ai-settings"><summary>Intelligence settings</summary><form id="ai-settings-form" class="panel-form"><label><input id="ai-enabled" type="checkbox"> Enable AXIS Intelligence</label><label>Provider<select class="text-input" disabled><option>Ollama · local</option></select></label><label>Model override<input id="ai-model" class="text-input" maxlength="100" required></label><label>Context limit (characters)<input id="ai-limit" class="text-input" type="number" min="2000" max="48000" required></label><label>Reuse unchanged results (hours)<input id="ai-cache" class="text-input" type="number" min="0" max="168" required></label><fieldset id="ai-capabilities" class="ai-context"><legend>Enabled actions</legend></fieldset><button class="history-button" type="submit">Save settings</button><p class="panel-hint">Use auto to let AXIS select a local model, or enter an installed model to override the selection.</p></form>
  <details class="overview-disclosure" id="ai-metrics"><summary>Execution metrics</summary><div aria-live="polite"></div></details></details>`;

$("#ai-metrics").addEventListener("toggle", async (event) => {
  const detail = event.currentTarget;
  if (!detail.open) return;
  const area = detail.querySelector("div");
  try {
    const data = await draftRequest("/api/intelligence/metrics");
    area.innerHTML = `<p class="panel-hint">Latest local executions and latest approved Word versions.</p>
      <ul>${data.executions.map((item) => `<li>${escapeHtml(item.method)} · ${escapeHtml(item.status)} · ${item.count} runs · ${Math.round(item.averageMs)} ms average${item.inputTokens == null ? "" : ` · ${item.inputTokens} input tokens`}${item.outputTokens == null ? "" : ` · ${item.outputTokens} output tokens`}</li>`).join("") || "<li>No executions recorded.</li>"}</ul>
      <ul>${data.wordReviewOutcomes.map((item) => `<li>Word · ${escapeHtml(item.outcome)} · ${item.count}</li>`).join("") || "<li>No approved Word reviews.</li>"}</ul>`;
  } catch (error) {
    area.textContent = error.message;
  }
});

function resetIntelligence() {
  intelligence.record = null;
  intelligence.records = [];
  intelligence.publication = null;
  $("#ai-history-list").textContent = "";
  $("#ticket-briefing").textContent = "";
  $("#ai-advanced").open = false;
  $("#ticket-ai-form").reset();
  $("#ticket-ai-result").hidden = true;
  $("#ai-review-host").append($("#ticket-ai-result"));
  $("#ticket-ai-text").value = "";
  $("#ai-context-preview").hidden = true;
  $("#ai-publication-review").hidden = true;
  $("#ai-approval").checked = false;
  $("#ai-word-coverage-reviewed").checked = false;
}
async function loadBriefing(serial) {
  const area = $("#ticket-briefing");
  const request = (intelligence.briefRequest || 0) + 1;
  intelligence.briefRequest = request;
  const current = () =>
    serial === jiraQuickViewSerial && request === intelligence.briefRequest;
  area.textContent = "Checking ticket evidence…";
  try {
    const data = await draftRequest(intelligencePath("knowledge/briefing"));
    if (!current()) return;
    area.innerHTML =
      (data.findings
        .map(
          (item) =>
            `<article class="context-entry"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.text)}</p></article>`,
        )
        .join("") ||
        '<p class="panel-hint">No additional findings in the evidence checked.</p>') +
      (data.sources.length
        ? `<details class="overview-disclosure"><summary>Supporting evidence</summary>${data.sources.map((item) => `<article class="context-entry"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.excerpt)}</p><small>${escapeHtml(item.relationship)}</small></article>`).join("")}</details>`
        : "") +
      `<p class="panel-hint">${escapeHtml(data.coverage)}</p>
       <button type="button" class="history-button" data-briefing-related>Explore in Related</button>
       <button type="button" class="history-button" data-briefing-docs>Review documents</button>`;
    area.querySelector("[data-briefing-related]").onclick = () =>
      openKnowledgeDiscovery(data.objective);
    area.querySelector("[data-briefing-docs]").onclick = () =>
      switchQuickTab("documentation");
  } catch (error) {
    if (current()) {
      area.innerHTML =
        '<p></p><button type="button" class="history-button">Retry briefing</button>';
      area.querySelector("p").textContent = error.message;
      area.querySelector("button").onclick = () => loadBriefing(serial);
    }
  }
}
function intelligencePath(suffix) {
  return `/api/issues/${encodeURIComponent(sideEditor.key)}/${suffix}`;
}
function selectedIntelligenceContext() {
  return {
    sources: [...document.querySelectorAll('[name="ai-source"]:checked')].map(
      (input) => input.value,
    ),
    privateConsent: $("#ai-private-consent").checked,
    action: $("#ticket-ai-action").value,
  };
}
async function loadIntelligence() {
  const serial = jiraQuickViewSerial;
  const briefing = loadBriefing(serial);
  const [configuration, history] = await Promise.all([
    draftRequest("/api/intelligence/settings"),
    draftRequest(intelligencePath("ai-proposals")),
  ]);
  if (serial !== jiraQuickViewSerial) return;
  intelligence.config = configuration.settings;
  const selected = $("#ticket-ai-action").value;
  $("#ticket-ai-action").innerHTML = configuration.actions
    .map(
      (action) =>
        `<option ${configuration.settings.disabledActions.includes(action) ? "disabled" : ""}>${escapeHtml(action)}</option>`,
    )
    .join("");
  if (configuration.actions.includes(selected))
    $("#ticket-ai-action").value = selected;
  $("#ticket-ai-generate").disabled = !configuration.settings.enabled;
  $("#ticket-ai-generate").textContent = configuration.settings.enabled
    ? "Generate proposal"
    : "Intelligence disabled";
  $("#ai-enabled").checked = configuration.settings.enabled;
  $("#ai-model").value = configuration.settings.model;
  $("#ai-limit").value = configuration.settings.maxContextChars;
  $("#ai-cache").value = configuration.settings.cacheHours;
  $("#ai-capabilities").innerHTML =
    "<legend>Enabled actions</legend>" +
    configuration.actions
      .map(
        (action) =>
          `<label><input type="checkbox" name="ai-capability" value="${escapeHtml(action)}" ${configuration.settings.disabledActions.includes(action) ? "" : "checked"}> ${escapeHtml(action)}</label>`,
      )
      .join("");
  renderIntelligenceHistory(history.proposals);
  await briefing;
}
function renderIntelligenceHistory(records) {
  intelligence.records = records;
  $("#ai-history-list").innerHTML = records.length
    ? records
        .map(
          (record) =>
            `<button class="ai-history-item history-button" type="button" data-ai-record="${escapeHtml(record.id)}"><span>${escapeHtml(record.action)} · ${escapeHtml(record.state)}</span><small>${escapeHtml(formatNoteTimestamp(record.created_at))}</small></button>`,
        )
        .join("")
    : '<p class="panel-hint">No saved proposals for this ticket.</p>';
}
function showIntelligenceProposal(record, coverage = []) {
  intelligence.record = record;
  intelligence.publication = null;
  if (record.target === "documentation") {
    $("#ticket-doc-review-editor").append($("#ticket-ai-result"));
    $("#ticket-doc-proposals").open = true;
    if (document.querySelector('[data-quick-panel="documentation"]').hidden)
      switchQuickTab("documentation");
  } else {
    $("#ai-review-host").append($("#ticket-ai-result"));
  }
  $("#ai-publication-review").hidden = true;
  $("#ticket-ai-result").hidden = false;
  $("#ticket-ai-text").value = record.body;
  $("#ai-target").value = record.target;
  $("#ai-proposal-meta").textContent =
    `${record.state} · ${record.model} · ${formatNoteTimestamp(record.created_at)}${record.cached ? " · reused unchanged result" : ""}`;
  $("#ai-affected").textContent =
    `${record.targetSystem} ? ${record.affectedFields?.join(", ") || "No external fields"}${record.target === "status" ? ` ? ${record.proposedValue}` : ""}`;
  $("#ai-original").textContent =
    record.original || "No existing content for this target.";
  $("#ai-difference").textContent = record.difference || "No text differences.";
  $("#ai-reason").textContent = record.reason;
  $("#ai-evidence").innerHTML = record.evidence.length
    ? record.evidence
        .map(
          (item) =>
            `<blockquote><p>${escapeHtml(item.quote)}</p><small>${escapeHtml(record.sources.find((source) => source.id === item.sourceId)?.title || item.sourceId)}</small></blockquote>`,
        )
        .join("")
    : '<p class="panel-hint">No supporting excerpts supplied. Verify the proposal before approval.</p>';
  $("#ai-sources").innerHTML = record.sources
    .map(
      (source) =>
        `<li>${escapeHtml(source.title)} <small>${escapeHtml(source.origin)}</small></li>`,
    )
    .join("");
  $("#ai-coverage").textContent = (
    coverage.length ? coverage : record.selection.coverage || []
  ).join(" ");
  $("#ai-approval").checked = false;
  $("#ai-word-coverage-reviewed").checked = false;
  updateIntelligenceActions();
}
function updateIntelligenceActions() {
  const record = intelligence.record;
  const locked =
    !record ||
    record.comment_draft_id != null ||
    ["published", "publishing", "unknown"].includes(record.state);
  const same =
    record &&
    record.body === $("#ticket-ai-text").value &&
    record.target === $("#ai-target").value;
  const quality = record?.documentQuality;
  const needsCoverageReview = Boolean(
    quality && (quality.needsReview || !same),
  );
  $("#ai-word-coverage").hidden = !needsCoverageReview;
  if (needsCoverageReview) {
    $("#ai-word-coverage-status").textContent = !same
      ? "This text changed. Save as draft to refresh the checks, or compare it against the evidence before approving."
      : quality.repeatsOriginal
        ? "The proposal repeats existing text. Check whether the Jira requires a distinct change."
        : "These checks flag possible gaps. Compare the proposal against the cited requirements.";
    const requirements = !same
      ? record.baseline.documentRequirements || []
      : quality.missing;
    $("#ai-word-coverage-list").innerHTML =
      requirements
        .map(
          (
            item,
          ) => `<li>${item.issues?.includes("plannedRelease") ? "<strong>Keep the planned-release qualifier.</strong> " : ""}${item.issues?.includes("manualCheck") ? "<strong>Describe the expected system result.</strong> " : ""}${escapeHtml(item.text)}
        <button type="button" class="history-button" data-word-evidence="${escapeHtml(item.id)}">Insert excerpt</button></li>`,
        )
        .join("") +
      (same && quality.containsReviewLanguage
        ? "<li>Check for Jira references or review commentary in the guide text.</li>"
        : "");
  }
  for (const id of ["ai-save", "ai-reject"]) $("#" + id).disabled = locked;
  $("#ticket-ai-text").readOnly = locked;
  $("#ai-target").disabled =
    locked || Boolean(record?.selection.documentImpact);
  $("#ai-approve").disabled =
    locked ||
    !$("#ai-approval").checked ||
    (needsCoverageReview && !$("#ai-word-coverage-reviewed").checked);
  $("#ai-prepare").disabled = !same || record.state !== "approved";
  $("#ai-prepare").textContent =
    record?.target === "comment"
      ? "Review approved comment for publication"
      : record?.target === "local"
        ? "Keep approved local draft"
        : "Prepare approved change";
}
async function generateIntelligence(regenerate = false) {
  $("#ticket-ai-generate").disabled = true;
  $("#quick-action-feedback").textContent =
    "Preparing proposal with the local model…";
  try {
    const data = await draftRequest(intelligencePath("ai-proposal"), "POST", {
      ...selectedIntelligenceContext(),
      instructions: $("#ticket-ai-instructions").value,
      regenerate,
    });
    showIntelligenceProposal(data.record, data.coverage);
    renderIntelligenceHistory(
      (await draftRequest(intelligencePath("ai-proposals"))).proposals,
    );
    $("#quick-action-feedback").textContent =
      "Proposal saved for review. Nothing has been published.";
  } finally {
    $("#ticket-ai-generate").disabled = intelligence.config?.enabled === false;
  }
}
$("#ticket-ai-form").addEventListener("submit", (event) => {
  event.preventDefault();
  sideAction(() => generateIntelligence());
});
$("#ai-regenerate").onclick = () =>
  sideAction(() => generateIntelligence(true));
$("#ai-preview").onclick = () =>
  sideAction(async () => {
    const result = await draftRequest(
      intelligencePath("ai-context"),
      "POST",
      selectedIntelligenceContext(),
    );
    $("#ai-context-preview").innerHTML =
      `<p class="panel-hint">${result.characters} characters. No model called.</p>` +
      result.sources
        .map(
          (source) =>
            `<details><summary>${escapeHtml(source.title)}</summary><pre class="ai-readable">${escapeHtml(source.text)}</pre></details>`,
        )
        .join("") +
      `<p class="panel-hint">${escapeHtml(result.coverage.join(" "))}</p>`;
    $("#ai-context-preview").hidden = false;
  });
for (const input of document.querySelectorAll(
  '[name="ai-source"], #ai-private-consent',
))
  input.addEventListener("change", () => {
    $("#ai-context-preview").hidden = true;
  });
for (const id of ["ticket-ai-text", "ai-target"])
  $("#" + id).addEventListener("input", () => {
    $("#ai-approval").checked = false;
    $("#ai-word-coverage-reviewed").checked = false;
    $("#ai-publication-review").hidden = true;
    intelligence.publication = null;
    $("#ai-difference").textContent =
      `Original:\n${$("#ai-original").textContent}\n\nCurrent proposal:\n${$("#ticket-ai-text").value}`;
    updateIntelligenceActions();
  });
$("#ai-approval").onchange = updateIntelligenceActions;
$("#ai-word-coverage-reviewed").onchange = updateIntelligenceActions;
$("#ai-word-coverage-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-word-evidence]");
  if (!button) return;
  const evidence = intelligence.record?.baseline.documentRequirements?.find(
    (item) => item.id === button.dataset.wordEvidence,
  );
  if (!evidence) return;
  const editor = $("#ticket-ai-text");
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const before = start > 0 && !/\s/.test(editor.value[start - 1]) ? " " : "";
  const after =
    end < editor.value.length && !/\s/.test(editor.value[end]) ? " " : "";
  editor.setRangeText(before + evidence.text + after, start, end, "end");
  editor.focus();
  editor.dispatchEvent(new Event("input"));
});
for (const [id, decision] of [
  ["ai-save", "draft"],
  ["ai-approve", "approved"],
  ["ai-reject", "rejected"],
])
  $("#" + id).onclick = () =>
    sideAction(async () => {
      const record = intelligence.record;
      const data = await draftRequest(
        intelligencePath(`ai-proposals/${record.id}`),
        "PUT",
        {
          body: $("#ticket-ai-text").value,
          target: $("#ai-target").value,
          version: record.version,
          decision,
          confirmed: $("#ai-approval").checked,
          reviewedCoverage: $("#ai-word-coverage-reviewed").checked,
        },
      );
      showIntelligenceProposal(data.record);
      renderIntelligenceHistory(
        (await draftRequest(intelligencePath("ai-proposals"))).proposals,
      );
      $("#quick-action-feedback").textContent =
        `Proposal ${decision}. Nothing published.`;
    });
$("#ai-prepare").onclick = () =>
  sideAction(async () => {
    const record = intelligence.record;
    const result = await draftRequest(
      intelligencePath(`ai-proposals/${record.id}/prepare`),
      "POST",
      { version: record.version, confirmed: true },
    );
    if (record.target === "comment") {
      const review = await draftRequest(
        intelligencePath(`drafts/${result.draftId}/review`),
        "POST",
        {},
      );
      record.comment_draft_id = result.draftId;
      intelligence.publication = { id: result.draftId, review };
      $("#ai-publication-description").textContent =
        `${state.demoMode ? "Demo simulation" : "Jira"} · ${review.issueKey} · ${review.summary}\n\n${review.body}`;
      $("#ai-publish-confirm").checked = false;
      $("#ai-publish").disabled = true;
      $("#ai-publication-review").hidden = false;
      updateIntelligenceActions();
    } else if (record.target === "description" || record.target === "status") {
      if (
        sideEditor.inline &&
        sideEditor.controls?.some((item) => item.input.value !== item.initial)
      )
        throw new Error(
          "Save or discard current field edits before preparing this proposal.",
        );
      switchQuickTab("overview");
      sideEditor.inline = true;
      $("#quick-inline-edit").setAttribute("aria-pressed", "true");
      document.querySelector('[data-quick-panel="edit"]').hidden = false;
      await loadSideEditor();
      if (record.target === "description") {
        const field = sideEditor.controls.find(
          (item) => item.key === "description",
        );
        if (!field || field.input.disabled)
          throw new Error(
            "Jira does not allow editing the description for this ticket. The proposal remains saved.",
          );
        const original = sideEditor.data.values.description;
        if (
          JSON.stringify(original) !==
          JSON.stringify(record.baseline.description)
        )
          throw new Error(
            "Description changed. Regenerate and review before applying.",
          );
        if (field.input.dataset.adf === "true") field.input.value = record.body;
        else if (typeof original === "string")
          field.input.value = JSON.stringify(record.body);
        else
          throw new Error(
            "The description contains rich formatting. Edit it manually using the saved proposal to preserve that formatting.",
          );
        field.input.dispatchEvent(new Event("input", { bubbles: true }));
        $("#quick-action-feedback").textContent =
          "Description prepared. Use Save to review the field change before applying.";
      } else {
        const select = $("#quick-transition");
        if (
          !record.transition_id ||
          ![...select.options].some(
            (option) => option.value === record.transition_id,
          )
        )
          throw new Error(
            "No permitted transition matches this proposal. Review the available status options manually.",
          );
        select.value = record.transition_id;
        $("#quick-action-feedback").textContent =
          "Suggested status selected. Review this transition before applying.";
        // The existing status review handler owns permission checks and confirmation.
        setTimeout(() => $("#quick-transition-review").click(), 0);
      }
    } else if (record.target === "documentation") {
      await prepareDocumentationHandoff(result.record || record);
    } else
      $("#quick-action-feedback").textContent =
        "Approved proposal kept locally. Nothing published.";
  });
$("#ai-publish-confirm").onchange = () => {
  $("#ai-publish").disabled =
    !$("#ai-publish-confirm").checked ||
    !intelligence.publication?.review.canPublish;
};
$("#ai-publish").onclick = () =>
  sideAction(async () => {
    const publication = intelligence.publication;
    if (!publication?.review.canPublish || !$("#ai-publish-confirm").checked)
      return;
    intelligence.publication = null;
    $("#ai-publish").disabled = true;
    try {
      await draftRequest(
        intelligencePath(`drafts/${publication.id}/publish`),
        "POST",
        { reviewToken: publication.review.reviewToken, confirmed: true },
      );
    } finally {
      const history = await draftRequest(intelligencePath("ai-proposals"));
      renderIntelligenceHistory(history.proposals);
      const latest = history.proposals.find(
        (record) => record.id === intelligence.record.id,
      );
      if (latest) showIntelligenceProposal(latest);
    }
    await refreshSideTicket();
    $("#quick-action-feedback").textContent = state.demoMode
      ? "Approved comment simulated locally."
      : "Approved comment published to Jira.";
  });
$("#ticket-ai-note").onclick = () =>
  sideAction(async () => {
    const body = $("#ticket-ai-text").value;
    if (body.length > 4000)
      throw new Error(
        "This proposal exceeds the note limit. Shorten it to 4,000 characters before copying.",
      );
    await loadSelectedPanel("notes");
    if (
      $("#quick-note-body").value.trim() &&
      !window.confirm("Replace the current note draft?")
    )
      return;
    $("#quick-note-body").value = body;
    $("#quick-note-body").dispatchEvent(new Event("input", { bubbles: true }));
    switchQuickTab("notes");
  });
$("#ai-history-list").onclick = (event) => {
  const button = event.target.closest("[data-ai-record]");
  if (!button || sideEditor.busy) return;
  if (
    intelligence.record &&
    $("#ticket-ai-text").value !== intelligence.record.body &&
    !window.confirm("Discard unsaved proposal edits?")
  )
    return;
  const record = intelligence.records.find(
    (item) => item.id === button.dataset.aiRecord,
  );
  if (record) {
    showIntelligenceProposal(record);
    $("#ticket-ai-action").value = record.action;
    $("#ticket-ai-instructions").value = record.selection.instructions || "";
    $("#ai-context-preview").hidden = true;
    for (const input of document.querySelectorAll('[name="ai-source"]'))
      input.checked = record.selection.sources.includes(input.value);
    $("#ai-private-consent").checked = false;
  }
};
$("#ai-history-refresh").onclick = () => sideAction(loadIntelligence);
$("#ai-settings-form").onsubmit = (event) => {
  event.preventDefault();
  sideAction(async () => {
    await draftRequest("/api/intelligence/settings", "PUT", {
      enabled: $("#ai-enabled").checked,
      provider: "ollama-local",
      model: $("#ai-model").value,
      maxContextChars: Number($("#ai-limit").value),
      cacheHours: Number($("#ai-cache").value),
      disabledActions: [
        ...document.querySelectorAll('[name="ai-capability"]:not(:checked)'),
      ].map((input) => input.value),
    });
    await loadIntelligence();
    $("#quick-action-feedback").textContent =
      "Local intelligence settings saved.";
  });
};
