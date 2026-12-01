/* Documentation metadata and the consolidated factual activity timeline. */
const docsActivity = { documents: [], events: [] };
const documentStates = [
  "Unknown",
  "Draft",
  "Pending Approval",
  "Up to Date",
  "Review Required",
  "Outdated",
];
async function loadTicketDocuments() {
  const key = sideEditor.key,
    serial = jiraQuickViewSerial;
  const data = await draftRequest(
    `/api/issues/${encodeURIComponent(key)}/documents`,
  );
  if (serial !== jiraQuickViewSerial) return;
  docsActivity.documents = data.documents;
  $("#docs-warning").textContent = data.warnings.join(" ");
  const review = data.wordReviews;
  const sourceChanges = data.documents.filter(
    (item) => item.reviewSuggested,
  ).length;
  $("#ticket-doc-state").textContent = [
    sourceChanges ? `${sourceChanges} reference(s) to review` : "",
    review.pending ? `${review.pending} pending Word review(s)` : "",
    review.approved ? `${review.approved} approved Word review(s)` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  $("#ticket-documentation-list").innerHTML =
    data.documents
      .map(
        (item) =>
          `<article class="context-entry" data-doc-id="${item.id}"><small>${escapeHtml(item.kind)} · AXIS reference</small><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.doc_status)} · ${item.source_version ? `Source version ${escapeHtml(item.source_version)}` : "Source version unknown"}</p><small>Reference updated: ${escapeHtml(item.updated_at ? formatNoteTimestamp(item.updated_at) : "Unknown")}</small>${item.reviewSuggested ? '<p class="doc-review-suggestion">Jira requirements changed since the recorded review. Consider reviewing this document; its status has not been changed automatically.</p>' : ""}${safeReferenceUrl(item.url) ? `<p><a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open original document</a></p>` : ""}<details><summary>Record review / status</summary><form class="panel-form" data-doc-review="${item.id}"><label>Status<select name="status" class="text-input">${documentStates.map((status) => `<option ${status === item.doc_status ? "selected" : ""}>${status}</option>`).join("")}</select></label><label>Recorded source version<input name="version" class="text-input" maxlength="100" value="${escapeHtml(item.source_version)}"></label><label>Evidence / review rationale<textarea name="evidence" class="text-input" maxlength="2000">${escapeHtml(item.evidence)}</textarea></label><button type="submit" class="history-button">Save local review</button></form></details><button type="button" class="history-button" data-doc-versions="${item.id}">Compare recorded versions</button><div class="doc-version-list"></div></article>`,
      )
      .join("") ||
    '<p class="panel-hint">No linked documentation. Add an existing document reference.</p>';
  $("#ticket-word-drafts").innerHTML =
    data.wordDrafts
      .map(
        (item) =>
          `<article class="context-entry"><strong>${escapeHtml(item.draft_filename)}</strong><p>${escapeHtml(item.state)} · ${escapeHtml(item.guide_version || "Version unknown")} · ${escapeHtml(formatNoteTimestamp(item.created_at))}</p><a href="/api/documentation/drafts/${encodeURIComponent(item.id)}/file">Download Word review draft</a></article>`,
      )
      .join("") ||
    '<p class="panel-hint">No generated Word drafts for this ticket.</p>';
  await Promise.all([
    loadDocumentationImpact(key, serial),
    loadDocumentationProposals(key, serial),
  ]);
}
async function loadDocumentationProposals(key, serial) {
  const area = $("#ticket-doc-proposal-list");
  try {
    const { proposals } = await draftRequest(
      `/api/issues/${encodeURIComponent(key)}/ai-proposals`,
    );
    if (serial !== jiraQuickViewSerial) return;
    const records = proposals.filter(
      (record) => record.target === "documentation",
    );
    area.innerHTML =
      records
        .map(
          (record) => `<article class="context-entry">
      <strong>${escapeHtml(record.baseline.documentTitle || record.action)}</strong>
      <p class="panel-hint">${escapeHtml(record.state)} · ${escapeHtml(formatNoteTimestamp(record.created_at))}</p>
      <button class="history-button" type="button" data-doc-review-proposal="${escapeHtml(record.id)}">Review proposal</button>
    </article>`,
        )
        .join("") ||
      '<p class="panel-hint">No saved documentation proposals.</p>';
    area.querySelectorAll("[data-doc-review-proposal]").forEach((button) => {
      button.onclick = () => {
        const record = records.find(
          (item) => item.id === button.dataset.docReviewProposal,
        );
        showIntelligenceProposal(record);
      };
    });
  } catch (error) {
    if (serial === jiraQuickViewSerial) area.textContent = error.message;
  }
}
function impactPath(key) {
  return `/api/issues/${encodeURIComponent(key)}/documents/impact`;
}
async function loadDocumentationImpact(key, serial) {
  const area = $("#ticket-impact-reports");
  try {
    const { reports } = await draftRequest(impactPath(key));
    if (serial !== jiraQuickViewSerial) return;
    area.innerHTML = reports.map(renderImpactReport).join("");
  } catch (error) {
    if (serial === jiraQuickViewSerial) area.textContent = error.message;
  }
}
function renderImpactReport(report) {
  const releases = report.source.releases;
  const limitations = [];
  if (!report.source.acceptanceCriteriaAvailable)
    limitations.push("No separate acceptance criteria field was available.");
  if (report.source.limitedFields.length)
    limitations.push(
      `Evidence was limited for ${report.source.limitedFields.join(", ")}.`,
    );
  return `<details class="context-entry" data-impact-id="${report.id}"><summary><strong>${escapeHtml(report.filename)}</strong> · ${escapeHtml(report.status)}</summary>
    <p class="panel-hint">Saved ${escapeHtml(formatNoteTimestamp(report.createdAt))} · ${report.sectionCount} headings</p>
    <p>${escapeHtml(report.uncertainty)}</p>
    <p class="panel-hint">${escapeHtml(report.coverage)} ${escapeHtml(limitations.join(" "))}</p>
    <button type="button" class="history-button" data-impact-find="${escapeHtml(report.candidates[0]?.sectionTitle || "")}">Find related evidence</button>
    ${
      report.candidates.length
        ? `<form class="panel-form" data-prepare-documentation>
      <label>Target section<select class="text-input" name="section">${report.candidates.map((item) => `<option value="${escapeHtml(item.sectionId)}">${escapeHtml(item.sectionTitle)}</option>`).join("")}</select></label>
      <button type="submit" class="history-button">Prepare Documentation Updates</button>
    </form>`
        : ""
    }
    ${releases.length ? `<p>Jira fix versions: ${escapeHtml(releases.join(", "))}</p>` : ""}
    ${report.candidates
      .map(
        (candidate) => `<details class="version-comparison">
      <summary>${escapeHtml(candidate.sectionTitle)}</summary>
      ${candidate.originalContent.map(({ excerpt }) => `<p><strong>Word</strong> · ${escapeHtml(excerpt)}</p>`).join("")}
      ${candidate.jiraEvidence.map(({ label, text }) => `<p><strong>${escapeHtml(report.source.issueKey)} · ${escapeHtml(label)}</strong> · ${escapeHtml(text)}</p>`).join("")}
    </details>`,
      )
      .join("")}
    <details class="overview-disclosure" data-word-review data-preferred-section="${escapeHtml(report.candidates[0]?.sectionId || "body")}">
      <summary>Prepare Word review</summary>
      <div data-word-review-area></div>
    </details>
  </details>`;
}
const impactReports = $("#ticket-impact-reports");
impactReports.addEventListener("click", (event) => {
  const button = event.target.closest("[data-impact-find]");
  if (button) openKnowledgeDiscovery(button.dataset.impactFind);
});
impactReports.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-prepare-documentation]");
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector("button");
  const key = sideEditor.key;
  const serial = jiraQuickViewSerial;
  const reportId = Number(form.closest("[data-impact-id]").dataset.impactId);
  sideAction(async () => {
    button.disabled = true;
    $("#quick-action-feedback").textContent = "Preparing a local proposal…";
    try {
      await draftRequest(
        `/api/issues/${encodeURIComponent(key)}/ai-proposal`,
        "POST",
        {
          action: "Update Documentation",
          sources: ["description", "documentation"],
          documentImpact: { reportId, sectionId: form.elements.section.value },
        },
      );
      if (serial !== jiraQuickViewSerial) return;
      await loadDocumentationProposals(key, serial);
      $("#ticket-doc-proposals").open = true;
      $("#quick-action-feedback").textContent =
        "Documentation proposal saved for review.";
    } finally {
      button.disabled = false;
    }
  });
});
async function prepareDocumentationHandoff(record) {
  if (hasUnsavedDocumentDraft()) {
    $("#quick-action-feedback").textContent =
      "Finish the current Word or Confluence draft in Docs before loading another proposal.";
    return;
  }
  switchQuickTab("documentation");
  await loadSelectedPanel("documentation");
  $("#ticket-doc-proposals").open = true;
  const target = record.selection.documentImpact;
  const report =
    target &&
    impactReports.querySelector(`[data-impact-id="${target.reportId}"]`);
  if (!report) {
    $("#quick-action-feedback").textContent =
      "Approved proposal available in Docs. Choose its target report to prepare a Word review.";
    return;
  }
  if (
    (record.baseline.documentOriginal || "")
      .split("\n")
      .some((line) => line.trim() && line.trim() === record.body.trim())
  ) {
    $("#quick-action-feedback").textContent =
      "The proposal repeats existing section text. Review its rationale before drafting a change.";
    return;
  }
  $("#ticket-impact").open = true;
  report.open = true;
  const details = report.querySelector("[data-word-review]");
  details.wordProposal = record;
  details.open = true;
  await loadWordReview(details);
  fillWordProposal(details);
}
function fillWordProposal(details) {
  const record = details.wordProposal;
  const form = details.querySelector("[data-word-review-form]");
  if (!record || !form) return;
  const { section, text } = form.elements;
  const feedback = form.querySelector("[data-word-review-status]");
  if (text.value.trim() && text.value !== record.body) {
    feedback.textContent =
      "Your unsaved Word text is still here. Open the saved proposal to copy its text.";
    return;
  }
  section.value = record.selection.documentImpact.sectionId;
  section.dispatchEvent(new Event("change"));
  text.value = record.body;
  feedback.textContent =
    /[\r\n]/.test(record.body) || record.body.length > 4000
      ? "Choose one paragraph from the proposal before creating a Word review copy."
      : "Proposal loaded. Choose the original DOCX and review the text before creating a copy.";
  details.wordProposal = null;
}
function wordReviewPath(details) {
  const report = details.closest("[data-impact-id]");
  return `${impactPath(sideEditor.key)}/${report.dataset.impactId}/word-review`;
}
function wordReviewLink(review) {
  return `<article><p><a href="${escapeHtml(review.downloadUrl)}" download>${escapeHtml(review.filename)}</a>
    <small> · ${escapeHtml(formatNoteTimestamp(review.createdAt))}</small></p>
    <details class="overview-disclosure" data-learning="${escapeHtml(review.downloadUrl)}/learning">
      <summary>Approve Word version and compare</summary>
      <p class="panel-hint" data-learning-status role="status"></p>
      <div data-learning-area></div>
    </details></article>`;
}

const wordWorkPath = "/api/documentation/word-work";
const wordWorkResult = $("#word-work-result");
const wordOperations = {
  insert: "Insert paragraph",
  replace: "Replace paragraph",
  heading: "Add heading",
  subheading: "Add subheading",
};
let currentWordPlan = null;
let wordWorkSequence = 0;

const wordWorkModeLabels = {
  update: "Update User Guide",
  release: "Release Documentation",
  audit: "Audit Documentation",
  history: "Version History",
};

let wordRun = null;
let wordRunActive = false;
let wordRunPaused = false;
const wordRunStorageKey = "axis-word-batch-run";

async function openWordWork(
  items,
  issueKey = "",
  mode = "update",
  dashboard = null,
) {
  const dialog = $("#word-preview-dialog");
  const sequence = ++wordWorkSequence;
  wordBatchState.items = items;
  wordBatchState.issueKey = issueKey;
  wordBatchState.mode = mode;
  wordBatchState.dashboard = dashboard;
  wordRun = null;
  $("#word-batch-progress").hidden = true;
  const showSource = items.length || mode === "audit";
  currentWordPlan = null;
  wordWorkResult.replaceChildren();
  $("#word-preview-feedback").textContent = "";
  $("#word-preview-title").textContent =
    wordWorkModeLabels[showSource ? mode : "history"];
  $("#word-preview-key").textContent = "Documentation";
  $("#word-draft-selected").textContent = items
    .map(({ key, summary }) => (summary ? `${key} · ${summary}` : key))
    .join("\n");
  $("#word-document-file").value = "";
  $("#word-learning-profile").open = false;
  document.querySelectorAll("[data-learning-profile]").forEach((field) => {
    field.value = "";
  });
  const select = $("#word-draft-base");
  select.replaceChildren(new Option("Upload a guide", ""));
  $("#word-work-source").hidden = !showSource;
  $("#word-audit-controls").hidden = mode !== "audit";
  $("#word-audit-issues").value = items.map(({ key }) => key).join(", ");
  $("#word-work-history").open = !showSource;
  $("#word-work-history-list").textContent = "Loading history…";
  updateWordWorkSource();
  if (!dialog.open) dialog.showModal();
  try {
    const query = new URLSearchParams();
    if (issueKey) query.set("issueKey", issueKey);
    const result = await draftRequest(
      query.size ? `${wordWorkPath}?${query}` : wordWorkPath,
    );
    if (sequence !== wordWorkSequence || !dialog.open) return;
    result.sources.forEach((source) => {
      const type = source.id.startsWith("approved:") ? "Approved" : "Original";
      select.add(
        new Option(
          `${type} · ${source.filename} · ${source.issue_key}`,
          `stored:${source.id}`,
        ),
      );
    });
    if (
      !issueKey &&
      mode === "update" &&
      !dashboard?.versionId &&
      items.length <= (state.documentationBatchLimit || 5)
    ) {
      currentDocumentationDrafts().forEach((batch) =>
        select.add(
          new Option(
            `Continue existing draft · ${batch.source_filename}`,
            `legacy:${batch.id}`,
          ),
        ),
      );
    }
    $("#word-work-history-list").innerHTML = wordHistoryCards(result.plans);
  } catch (error) {
    if (sequence === wordWorkSequence)
      $("#word-work-history-list").textContent = error.message;
  }
}

function wordHistoryCards(plans) {
  return (
    plans
      .map(
        (plan) => `<article class="context-entry">
        <strong>${escapeHtml(plan.filename)}</strong>
        <p>${escapeHtml(plan.issueKeys.join(", "))} · ${escapeHtml(formatNoteTimestamp(plan.createdAt))}</p>
        <p class="panel-hint">${escapeHtml(wordWorkModeLabels[plan.kind] || wordWorkModeLabels.update)} · ${plan.status === "approved" ? `Approved · ${plan.approvalCount} approval version(s)` : plan.status === "pending" ? "Awaiting approval" : "Plan prepared"}</p>
        ${plan.review ? wordReviewLink(plan.review) : ""}
        ${!plan.review || plan.kind !== "update" ? `<button type="button" class="history-button" data-open-word-plan="${escapeHtml(plan.id)}">${plan.review ? "Open assessment" : "Open proposed changes"}</button>` : ""}
      </article>`,
      )
      .join("") || '<p class="panel-hint">No Word review plans yet.</p>'
  );
}

async function refreshDocumentationReviews() {
  const queue = $("#documentation-review-queue");
  $("#documentation-resume-run").hidden =
    !sessionStorage.getItem(wordRunStorageKey);
  if ($("#documentation-word-history").open) void refreshDocumentationHistory();
  try {
    const { plans } = await draftRequest(`${wordWorkPath}?view=queue`);
    queue.innerHTML = wordHistoryCards(plans);
  } catch (error) {
    queue.textContent = error.message;
  }
}

function wordWorkKeys() {
  if (wordBatchState.mode === "audit")
    return [
      ...new Set(
        $("#word-audit-issues")
          .value.toUpperCase()
          .split(/[\s,]+/)
          .filter(Boolean),
      ),
    ];
  return wordBatchState.items.map(({ key }) => key);
}

function updateWordWorkSource() {
  const source = $("#word-draft-base").value;
  wordBatchState.baseDraftId = source.startsWith("legacy:")
    ? source.slice(7)
    : "";
  $("#word-upload-source").hidden = Boolean(source);
  const keys = wordWorkKeys();
  const disabled =
    documentationState.busy ||
    !keys.length ||
    (!wordBatchState.dashboard &&
      keys.length > (state.documentationBatchLimit || 5)) ||
    keys.some((key) => !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) ||
    (!source && !$("#word-document-file").files?.[0]);
  $("#word-create-local-draft").disabled = disabled;
  $("#word-create-local-draft").textContent = wordBatchState.baseDraftId
    ? "Continue existing draft"
    : "Analyze and propose changes";
  const manual = $("#word-work-manual");
  manual.disabled = disabled || Boolean(wordBatchState.baseDraftId);
  manual.textContent = wordBatchState.dashboard?.versionId
    ? "Analyze release without AI"
    : wordBatchState.mode === "audit"
      ? "Audit without AI"
      : "Prepare manual changes";
}

function closeWordWork() {
  if (documentationState.busy) return;
  ++wordWorkSequence;
  $("#word-preview-dialog").close();
  if (state.filter === "documentation") void refreshDocumentationReviews();
}

async function runWordWork(message, action) {
  if (documentationState.busy) return;
  documentationState.busy = true;
  $("#word-preview-feedback").textContent = message;
  $("#word-preview-close").disabled = true;
  $("#word-draft-base").disabled = true;
  $("#word-document-file").disabled = true;
  updateWordWorkSource();
  try {
    await action();
  } catch (error) {
    $("#word-preview-feedback").textContent = error.message;
  } finally {
    documentationState.busy = false;
    $("#word-preview-close").disabled = false;
    $("#word-draft-base").disabled = false;
    $("#word-document-file").disabled = false;
    updateWordWorkSource();
    if (wordRun) renderWordRun();
  }
}

async function analyzeWordWork(manual) {
  if (wordBatchState.baseDraftId && !manual) {
    await updateSelectedWordAutomatically();
    return;
  }
  const source = $("#word-draft-base").value;
  const file = $("#word-document-file").files?.[0];
  const keys = wordWorkKeys();
  if (!keys.length || (!source && !file)) return;
  await runWordWork(
    manual ? "Reading the guide…" : "Analyzing the guide with the local model…",
    async () => {
      const data = new FormData();
      const labels = Object.fromEntries(
        [...document.querySelectorAll("[data-learning-profile]")].map(
          (field) => [field.dataset.learningProfile, field.value],
        ),
      );
      data.append("learningProfile", JSON.stringify(labels));
      data.append("issueKeys", JSON.stringify(keys));
      data.append("mode", wordBatchState.mode);
      if (wordBatchState.dashboard?.versionId) {
        data.set("mode", "release");
        data.append("project", wordBatchState.dashboard.project);
        data.append("versionId", wordBatchState.dashboard.versionId);
      }
      if (source.startsWith("stored:")) data.append("source", source.slice(7));
      else data.append("document", file);
      if (manual) data.append("manual", "yes");
      if (
        wordBatchState.dashboard &&
        keys.length > (state.documentationBatchLimit || 5)
      ) {
        wordRun = await draftRequest(`${wordWorkPath}/runs`, "POST", data);
        sessionStorage.setItem(wordRunStorageKey, wordRun.id);
        $("#word-work-source").hidden = true;
        await executeWordBatches(wordRun.batches);
        return;
      }
      const { plan } = await draftRequest(wordWorkPath, "POST", data);
      renderWordWorkPlan(plan);
    },
  );
}

function renderWordRun() {
  const container = $("#word-batch-progress");
  container.hidden = false;
  const complete = wordRun.batches.filter(({ planId }) => planId).length;
  container.innerHTML = `<h3>${escapeHtml(wordRun.filename)}</h3>
    <p role="status">${complete} of ${wordRun.batches.length} batches analyzed</p>
    ${wordRunActive ? `<button class="history-button" type="button" data-word-run-pause ${wordRunPaused ? "disabled" : ""}>Pause after this batch</button>` : ""}
    <button class="history-button" type="button" data-word-run-continue ${documentationState.busy || complete === wordRun.batches.length ? "disabled" : ""}>Analyze remaining batches</button>
    ${wordRun.batches
      .map(
        ({
          number,
          issueKeys,
          planId,
          error,
        }) => `<article class="context-entry">
      <strong>Batch ${number}</strong><p>${escapeHtml(issueKeys.join(", "))}</p>
      ${error ? `<p>${escapeHtml(error)}</p>` : ""}
      ${
        planId
          ? `<button class="history-button" type="button" data-open-word-plan="${escapeHtml(planId)}" ${documentationState.busy ? "disabled" : ""}>Open proposed changes</button>`
          : `<button class="history-button" type="button" data-word-run-retry="${number}" ${documentationState.busy ? "disabled" : ""}>${error ? "Retry batch" : "Analyze batch"}</button>`
      }
    </article>`,
      )
      .join("")}`;
}

async function executeWordBatches(batches) {
  wordRunActive = true;
  wordRunPaused = false;
  renderWordRun();
  for (const batch of batches) {
    $("#word-preview-feedback").textContent =
      `Analyzing batch ${batch.number} of ${wordRun.batches.length}…`;
    try {
      const { planId } = await draftRequest(
        `${wordWorkPath}/runs/${wordRun.id}/${batch.number}`,
        "POST",
        {},
      );
      batch.planId = planId;
      batch.error = null;
    } catch (error) {
      batch.error = error.message;
    }
    renderWordRun();
    if (wordRunPaused) break;
  }
  wordRunActive = false;
  $("#word-preview-feedback").textContent = wordRunPaused
    ? "Batch analysis paused. Continue when ready."
    : "Review the prepared batches.";
}

function wordPlanOption(value, label, selected) {
  return `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
}

function wordPlanEvidence(operation) {
  return [
    ...(operation.evidence || []).map(
      ({ field, quote }) =>
        `<p class="panel-hint">${escapeHtml(field)} · ${escapeHtml(quote)}</p>`,
    ),
    ...(operation.references || []).map(
      ({
        title,
        url,
        version,
        kind,
        productScope,
        productionEvidence,
        verifiedOn,
        learningScope,
        learningCategory,
        text,
      }) =>
        `<details class="overview-disclosure"><summary>${escapeHtml(title)}${version ? ` · ${escapeHtml(version)}` : ""}</summary>
        <p class="panel-hint">${[kind, learningScope, learningCategory, productScope, productionEvidence, verifiedOn].filter(Boolean).map(escapeHtml).join(" · ")}</p>
        ${text ? `<p>${escapeHtml(text)}</p>` : ""}
        ${
          safeReferenceUrl(url)
            ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open source</a>`
            : ""
        }</details>`,
    ),
  ].join("");
}

function addWordPlanOperation(operation = {}) {
  const { sections, issueKeys } = currentWordPlan;
  const article = document.createElement("article");
  article.className = "context-entry";
  article.dataset.wordPlanEdit = operation.id || "";
  const field = (name) => escapeHtml(operation[name] || "");
  article.innerHTML = `
    <label><input type="checkbox" data-use-word-operation checked> Include in Word review</label>
    <label>Jira<select class="text-input" data-word-op-key>${issueKeys
      .map((key) => wordPlanOption(key, key, operation.issueKey))
      .join("")}</select></label>
    <label>Operation<select class="text-input" data-word-op-type>${Object.entries(
      wordOperations,
    )
      .map(([value, title]) =>
        wordPlanOption(value, title, operation.operation),
      )
      .join("")}</select></label>
    <label>Section<select class="text-input" data-word-op-section>${sections
      .map((section) =>
        wordPlanOption(
          section.id,
          `${section.level ? `H${section.level} · ` : ""}${section.title}`,
          operation.sectionId,
        ),
      )
      .join("")}</select></label>
    <label data-word-op-target>Existing paragraph<select class="text-input" data-word-op-block></select></label>
    <p class="panel-hint" data-word-op-existing></p>
    <label>Proposed content<textarea class="text-input" maxlength="4000" data-word-op-text rows="3">${field("text")}</textarea></label>
    <label>Rationale<input class="text-input" maxlength="1000" data-word-op-reason value="${field("reason")}"></label>
    <label>Uncertainty<input class="text-input" maxlength="1000" data-word-op-uncertainty value="${field("uncertainty")}"></label>
    <div data-word-op-evidence>${wordPlanEvidence(operation)}</div>
  `;
  const target = article.querySelector("[data-word-op-block]");
  const type = article.querySelector("[data-word-op-type]");
  const section = article.querySelector("[data-word-op-section]");
  const existing = article.querySelector("[data-word-op-existing]");
  const jira = article.querySelector("[data-word-op-key]");
  jira.addEventListener("change", () => {
    article.querySelector("[data-word-op-evidence]").hidden =
      jira.value !== operation.issueKey;
  });
  function showExisting() {
    const chosen = sections.find((item) => item.id === section.value);
    existing.textContent =
      type.value === "replace"
        ? chosen.paragraphs.find((item) => String(item.index) === target.value)
            ?.text || ""
        : "";
  }
  function updateTarget(blockIndex) {
    const chosen = sections.find((item) => item.id === section.value);
    article.querySelector("[data-word-op-target]").hidden =
      type.value !== "replace";
    target.innerHTML = chosen.paragraphs
      .map(({ index, text }) =>
        wordPlanOption(String(index), text.slice(0, 160), String(blockIndex)),
      )
      .join("");
    showExisting();
  }
  section.addEventListener("change", () => updateTarget(-1));
  type.addEventListener("change", () => updateTarget(-1));
  target.addEventListener("change", showExisting);
  updateTarget(operation.blockIndex);
  wordWorkResult.querySelector("[data-word-plan-edits]").append(article);
}

function wordAssessment(plan) {
  const report = plan.assessment;
  if (!report) return "";
  if (report.kind === "release") {
    const release = report.release;
    return `<section>
      <h4>${escapeHtml(report.project)} · ${escapeHtml(release.name)}</h4>
      <p>${report.members.length} visible tickets analyzed · ${plan.issueKeys.length} selected for Word proposals or manual changes.</p>
      <p class="panel-hint">Jira version: ${release.jiraReleased ? "Released" : "Unreleased"}${release.archived ? " · Archived" : ""}${release.releaseDate ? ` · ${escapeHtml(release.releaseDate)}` : ""}. Verify production separately.</p>
      ${report.truncated ? `<p class="panel-hint">This assessment covers the first ${report.windowSize || 100} visible tickets and any selected batch tickets beyond that window.</p>` : ""}
      ${
        report.sharedSections.length
          ? `<details class="overview-disclosure"><summary>Guide sections matched to multiple Jira tickets</summary>
        ${report.sharedSections.map(({ title, issueKeys }) => `<p>${escapeHtml(title)} · ${escapeHtml(issueKeys.join(", "))}</p>`).join("")}
      </details>`
          : ""
      }
      <details class="overview-disclosure" open><summary>Release ticket assessment</summary>
        ${report.members
          .map(
            (
              item,
            ) => `<article class="context-entry"><strong>${escapeHtml(item.key)} · ${escapeHtml(item.summary)}</strong>
          <p class="panel-hint">${escapeHtml(item.workflowStatus)} · ${item.selected ? "Selected for Word" : "Impact assessment only"}${item.sourceLimited ? " · Jira text clipped" : ""}</p>
          <p>${item.matchingSections.length ? `Possible guide sections: ${escapeHtml(item.matchingSections.map(({ title }) => title).join("; "))}` : "No matching guide section was found."}</p>
        </article>`,
          )
          .join("")}
      </details>
    </section>`;
  }
  return `<section>
    <h4>Guide audit</h4>
    <p>${report.sectionsExamined} sections · ${report.textBlocksExamined} text blocks · ${report.requirementsChecked} requirements from ${report.issuesChecked} Jira ticket(s).</p>
    <p class="panel-hint">These findings use structure and text matches. Verify their functional meaning before editing.</p>
    <p>${
      Object.entries(report.findingCounts)
        .map(([kind, count]) => `${escapeHtml(kind)} (${count})`)
        .join(" · ") || "No findings in the checked scope."
    }</p>
    ${report.findingCount > report.findings.length ? `<p class="panel-hint">Showing ${report.findings.length} of ${report.findingCount} findings.</p>` : ""}
    ${report.findings
      .map(
        (item, index) => `<article class="context-entry">
      <strong>${escapeHtml(item.kind)} · ${escapeHtml(item.sectionTitle)}</strong>
      <p>${escapeHtml(item.note)}</p>
      ${item.excerpt ? `<p>${escapeHtml(item.excerpt)}</p>` : ""}
      ${item.evidence ? `<p class="panel-hint">${escapeHtml(item.issueKey)} · ${escapeHtml(item.evidence)}</p>` : ""}
      ${!plan.review && item.issueKey ? `<button type="button" class="history-button" data-word-audit-finding="${index}">Prepare manual change</button>` : ""}
    </article>`,
      )
      .join("")}
  </section>`;
}

function renderWordWorkPlan(plan) {
  currentWordPlan = plan;
  $("#word-preview-feedback").textContent = plan.review
    ? "Word review copy saved."
    : plan.assessment
      ? "Assessment ready for review."
      : "Review the proposed changes.";
  wordWorkResult.innerHTML = `<h3>${escapeHtml(plan.filename)}</h3>
    <p>${escapeHtml(plan.issueKeys.join(", "))}</p>
    ${plan.warnings.map((warning) => `<p class="panel-hint">${escapeHtml(warning)}</p>`).join("")}
    ${wordAssessment(plan)}
    ${
      plan.review
        ? wordReviewLink(plan.review)
        : `
      ${plan.operations
        .filter((op) => !wordOperations[op.operation])
        .map(
          (op) =>
            `<article class="context-entry"><strong>${op.operation === "manual" ? "Review in Word" : "No change proposed"} · ${escapeHtml(op.sectionTitle)} · ${escapeHtml(op.issueKey)}</strong><p>${escapeHtml(op.reason)}</p><p>${escapeHtml(op.text)}</p><p>${escapeHtml(op.uncertainty)}</p>
          ${wordPlanEvidence(op)}
        </article>`,
        )
        .join("")}
      <div data-word-plan-edits></div>
      <div class="dialog-actions">
        <button type="button" class="history-button" data-word-plan-add>Add manual change</button>
        <button type="button" class="history-button" data-word-plan-manual-copy>Create copy for manual Word edits</button>
        <button type="button" class="save-button" data-word-plan-render>Create Word review copy</button>
      </div>`
    }`;
  if (!plan.review) {
    plan.operations
      .filter((op) => wordOperations[op.operation])
      .forEach(addWordPlanOperation);
  }
}

$("#ticket-update-user-guide").addEventListener("click", () => {
  if (sideEditor.key)
    void openWordWork([{ key: sideEditor.key }], sideEditor.key);
});
async function refreshDocumentationHistory() {
  const list = $("#documentation-version-history-list");
  list.textContent = "Loading history…";
  try {
    list.innerHTML = wordHistoryCards((await draftRequest(wordWorkPath)).plans);
  } catch (error) {
    list.textContent = error.message;
  }
}
$("#documentation-word-history").addEventListener("toggle", ({ target }) => {
  if (target.open) void refreshDocumentationHistory();
});
$("#documentation-resume-run").addEventListener("click", async () => {
  await openWordWork([]);
  $("#word-preview-title").textContent = "Update User Guide";
  $("#word-work-history").open = false;
  void runWordWork("Loading batches…", async () => {
    wordRun = await draftRequest(
      `${wordWorkPath}/runs/${sessionStorage.getItem(wordRunStorageKey)}`,
    );
    $("#word-preview-feedback").textContent = "";
    renderWordRun();
  });
});
$("#documentation-audit").addEventListener(
  "click",
  () => void openWordWork([], "", "audit"),
);
$("#word-audit-issues").addEventListener("input", updateWordWorkSource);
$("#word-work-manual").addEventListener(
  "click",
  () => void analyzeWordWork(true),
);
$("#word-batch-progress").addEventListener("click", (event) => {
  if (event.target.closest("[data-word-run-pause]")) {
    wordRunPaused = true;
    renderWordRun();
    return;
  }
  const control = event.target.closest(
    "[data-word-run-retry], [data-word-run-continue]",
  );
  if (!control) return;
  const batches = wordRun.batches.filter(
    ({ planId, number }) =>
      !planId &&
      (!control.dataset.wordRunRetry ||
        String(number) === control.dataset.wordRunRetry),
  );
  void runWordWork("Preparing batches…", () => executeWordBatches(batches));
});
document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-open-word-plan]");
  if (!button || documentationState.busy) return;
  if (!$("#word-preview-dialog").open) await openWordWork([]);
  void runWordWork("Loading plan…", async () => {
    const { plan } = await draftRequest(
      `${wordWorkPath}/${encodeURIComponent(button.dataset.openWordPlan)}`,
    );
    renderWordWorkPlan(plan);
  });
});
wordWorkResult.addEventListener("click", (event) => {
  const findingButton = event.target.closest("[data-word-audit-finding]");
  if (findingButton) {
    const finding =
      currentWordPlan.assessment.findings[
        Number(findingButton.dataset.wordAuditFinding)
      ];
    const section = currentWordPlan.sections.find(
      ({ id }) => id === finding.sectionId,
    );
    const canReplace = section.paragraphs.some(
      ({ index }) => index === finding.blockIndex,
    );
    addWordPlanOperation({
      issueKey: finding.issueKey,
      sectionId: finding.sectionId,
      operation: canReplace ? "replace" : "insert",
      blockIndex: finding.blockIndex,
      uncertainty: finding.note,
    });
  }
  if (event.target.closest("[data-word-plan-add]")) addWordPlanOperation();
  const button = event.target.closest(
    "[data-word-plan-render], [data-word-plan-manual-copy]",
  );
  if (!button || documentationState.busy || !currentWordPlan) return;
  const manualReview = button.matches("[data-word-plan-manual-copy]");
  const operations = manualReview
    ? []
    : [...wordWorkResult.querySelectorAll("[data-word-plan-edit]")]
        .filter(
          (card) => card.querySelector("[data-use-word-operation]").checked,
        )
        .map((card) => {
          const value = (name) =>
            card.querySelector(`[data-word-op-${name}]`).value;
          return {
            id: card.dataset.wordPlanEdit || null,
            issueKey: value("key"),
            operation: value("type"),
            sectionId: value("section"),
            blockIndex: Number(value("block") || "-1"),
            text: value("text"),
            reason: value("reason"),
            uncertainty: value("uncertainty"),
          };
        });
  button.disabled = true;
  void runWordWork("Creating the Word copy…", async () => {
    const { plan } = await draftRequest(
      `${wordWorkPath}/${encodeURIComponent(currentWordPlan.id)}`,
      "POST",
      { operations, manualReview },
    );
    renderWordWorkPlan(plan);
  }).finally(() => {
    button.disabled = false;
  });
});

async function loadWordLearning(details, version) {
  const endpoint = details.dataset.learning;
  const status = details.querySelector("[data-learning-status]");
  const area = details.querySelector("[data-learning-area]");
  const sequence = String(Number(details.dataset.request || 0) + 1);
  details.dataset.request = sequence;
  status.textContent = "Loading review…";
  try {
    const data = await draftRequest(
      version ? `${endpoint}?version=${version}` : endpoint,
    );
    if (!details.isConnected || details.dataset.request !== sequence) return;
    area.innerHTML = renderWordLearning(data);
    learningComparisons.set(details, data.approval?.comparison.structure || {});
    details.dataset.loaded = "true";
    status.textContent = "";
  } catch (error) {
    if (details.dataset.request === sequence)
      status.textContent = error.message;
  }
}
const learningComparisons = new WeakMap();
const comparisonPageSize = 30;

function structuralRows(changes) {
  return changes
    .map(
      (item) => `<article class="context-entry">
    <small>${escapeHtml(item.changes.join(" · "))}${item.outcome ? ` · ${escapeHtml(item.outcome)}` : ""}</small>
    ${item.before ? `<p><del>${escapeHtml(item.before.text)}</del><small> · ${escapeHtml(item.before.section)}</small></p>` : ""}
    ${item.after ? `<p><ins>${escapeHtml(item.after.text)}</ins><small> · ${escapeHtml(item.after.section)}</small></p>` : ""}
  </article>`,
    )
    .join("");
}

function learningScopeFields(scopes, item = {}) {
  const mode = item.scope || "jira";
  const labeled = ["product", "area", "document_type"].includes(mode);
  return `
    <label>Scope<select name="scope" class="text-input">${Object.entries(scopes)
      .map(([code, label]) => wordPlanOption(code, label, mode))
      .join("")}</select></label>
    <label data-learning-scope-label ${labeled ? "" : "hidden"}>Exact scope label
      <input class="text-input" name="scopeValue" maxlength="100" value="${labeled ? escapeHtml(item.scopeValue || "") : ""}" ${labeled ? "required" : ""}>
    </label>`;
}

function learningFormFields(categories, scopes, item = {}) {
  return `
    <label>Category<select class="text-input" name="category">${Object.entries(
      categories,
    )
      .map(([key, caption]) =>
        wordPlanOption(key, caption, item.category || "example"),
      )
      .join("")}</select></label>
    ${learningScopeFields(scopes, item)}
    <label>Guidance<textarea class="text-input" name="guidance" maxlength="1200" rows="2" required>${escapeHtml(item.guidance || "")}</textarea></label>`;
}

function renderWordLearning(data) {
  const { approval, latestVersion, categories, versions, scopes } = data;
  const isCurrent = !approval || approval.version === latestVersion;
  const pairs = {
    originalToProposal: "Original → proposal",
    proposalToApproved: "Proposal → approved",
    originalToApproved: "Original → approved",
  };
  const decisions = {
    pending: [
      ["validated", "Validate"],
      ["rejected", "Reject"],
    ],
    validated: [
      ["revoked", "Revoke"],
      ["superseded", "Supersede"],
    ],
    rejected: [["validated", "Validate"]],
    revoked: [["validated", "Validate"]],
  };
  return `
    ${data.originalUrl ? `<p><a href="${escapeHtml(data.originalUrl)}" download>Download original (V1)</a></p>` : ""}
    ${
      versions.length
        ? `<label>Approved version <select class="text-input" data-learning-version>${versions
            .map(
              ({ version }) =>
                `<option value="${version}" ${version === approval.version ? "selected" : ""}>V3 · Revision ${version}</option>`,
            )
            .join("")}</select></label>`
        : ""
    }
    ${
      isCurrent
        ? `<form class="panel-form" data-word-approval>
      <input type="hidden" name="expectedVersion" value="${latestVersion}">
      ${data.originalAvailable ? "" : '<label>Original file used in this review<input class="text-input" type="file" name="original" accept=".docx" required></label>'}
      <label>Final Word document<input class="text-input" type="file" name="document" accept=".docx" required></label>
      <label><input type="checkbox" name="approve" value="yes" required> I approve this as the final document for this review.</label>
      <button type="submit" class="history-button">Record approved version</button>
    </form>`
        : ""
    }
    ${
      approval
        ? `<p><a href="${escapeHtml(approval.downloadUrl)}" download>Download approved document (V3)</a></p>
    <p>Proposal outcome based on main document text · <strong>${escapeHtml(approval.comparison.outcome)}</strong></p>
    <p class="panel-hint">${approval.comparison.structure ? "Structural comparison covers the main document and table paragraphs, including direct formatting. Ambiguous moves are marked uncertain." : escapeHtml(approval.comparison.scope)}</p>
    ${Object.entries(pairs)
      .map(([key, label]) => {
        const structure = approval.comparison.structure?.[key];
        if (structure) {
          return `<details class="version-comparison" data-structure-comparison="${key}">
            <summary>${label} · ${structure.count}</summary>
            <div data-structure-rows>${structuralRows(structure.changes.slice(0, comparisonPageSize))}</div>
            ${structure.count > comparisonPageSize ? `<button type="button" class="history-button" data-structure-more="${comparisonPageSize}">Show more differences</button>` : ""}
          </details>`;
        }
        const pair = approval.comparison[key];
        return `<details class="version-comparison"><summary>${label} · ${pair.count}</summary>
        ${pair.changes
          .map(
            (change) => `<div>
          ${change.before.map((line) => `<p><del>${escapeHtml(line)}</del></p>`).join("")}
          ${change.after.map((line) => `<p><ins>${escapeHtml(line)}</ins></p>`).join("")}
          ${change.truncated ? '<p class="panel-hint">Excerpt limited.</p>' : ""}
        </div>`,
          )
          .join("")}
        ${pair.count > pair.changes.length ? '<p class="panel-hint">Only the first 25 differences are shown.</p>' : ""}
      </details>`;
      })
      .join("")}
    <h4>Review learning</h4>
    <p class="panel-hint">Validated guidance can inform relevant proposals within its scope.</p>
    ${approval.candidates
      .map(
        (item) => `<article class="context-entry" data-learning-item>
      <small>${escapeHtml(categories[item.category])} · ${escapeHtml(item.state)} · ${escapeHtml(scopes[item.scope])} · v${item.version}</small>
      <p>${escapeHtml(item.guidance).replaceAll("\n", "<br>")}</p>
      ${item.functionalEvidence ? `<p class="panel-hint">${escapeHtml(item.functionalEvidence.method)} · ${escapeHtml(item.functionalEvidence.issueKey)}${item.functionalEvidence.quote ? ` · ${escapeHtml(item.functionalEvidence.quote)}` : ""}</p>` : ""}
      ${
        isCurrent
          ? `${
              item.category === "functional" &&
              (decisions[item.state] || []).some(
                ([state]) => state === "validated",
              )
                ? `<label><input type="checkbox" data-learning-functional-confirmation> I explicitly confirm this functional rule.</label>
               <label>Or exact Jira evidence from this review<textarea class="text-input" data-learning-evidence maxlength="700" rows="2"></textarea></label>
               <label>Evidence Jira (optional)<input class="text-input" data-learning-evidence-issue maxlength="80"></label>`
                : ""
            }
          ${(decisions[item.state] || [])
            .map(
              ([state, label]) => `<button type="button" class="history-button"
        data-learning-decision="${state}" data-candidate="${escapeHtml(item.id)}" data-version="${item.version}"
        data-approval-version="${approval.version}">${label}</button>`,
            )
            .join(" ")}`
          : ""
      }
      ${
        isCurrent && item.state !== "superseded"
          ? `<details class="overview-disclosure"><summary>Edit candidate</summary>
        <form class="panel-form" data-learning-edit="${escapeHtml(item.id)}">
          <input type="hidden" name="approvalVersion" value="${approval.version}">
          <input type="hidden" name="version" value="${item.version}">
          ${learningFormFields(categories, scopes, item)}
          <button type="submit" class="history-button">Save for validation</button>
        </form></details>`
          : ""
      }
      ${
        item.history?.length
          ? `<details><summary>Decision history</summary>${item.history
              .map(
                (event) =>
                  `<p>v${event.version} · ${escapeHtml(event.state)} · ${escapeHtml(formatNoteTimestamp(event.occurred_at))}</p>
        ${event.snapshot?.guidance ? `<p class="panel-hint">${escapeHtml(event.snapshot.guidance)}</p>` : ""}`,
              )
              .join("")}</details>`
          : ""
      }
    </article>`,
      )
      .join("")}
    ${
      isCurrent
        ? `<form class="panel-form" data-learning-candidate>
      <input type="hidden" name="approvalVersion" value="${approval.version}">
      ${learningFormFields(categories, scopes)}
      <button type="submit" class="history-button">Add learning candidate</button>
    </form>`
        : ""
    }`
        : ""
    }`;
}
document.addEventListener(
  "toggle",
  (event) => {
    const details = event.target;
    if (
      details.matches("[data-learning]") &&
      details.open &&
      !details.dataset.loaded
    )
      void loadWordLearning(details);
  },
  true,
);
document.addEventListener("change", (event) => {
  if (event.target.matches("[data-learning-version]"))
    void loadWordLearning(
      event.target.closest("[data-learning]"),
      event.target.value,
    );
  if (
    event.target.matches(
      "[data-learning-candidate] select[name=scope], [data-learning-edit] select[name=scope]",
    )
  ) {
    const field = event.target.form.querySelector(
      "[data-learning-scope-label]",
    );
    field.hidden = !["product", "area", "document_type"].includes(
      event.target.value,
    );
    field.querySelector("input").required = !field.hidden;
  }
});
function updateWordLearning(details, button, path, method, payload) {
  sideAction(async () => {
    const status = details.querySelector("[data-learning-status]");
    button.disabled = true;
    status.textContent = "Saving review…";
    try {
      await draftRequest(path, method, payload);
      if (details.isConnected) await loadWordLearning(details);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
document.addEventListener("submit", (event) => {
  const form = event.target.closest(
    "[data-word-approval], [data-learning-candidate], [data-learning-edit]",
  );
  if (!form) return;
  event.preventDefault();
  const details = form.closest("[data-learning]");
  const endpoint = details.dataset.learning;
  const formData = new FormData(form);
  if (form.matches("[data-word-approval]")) {
    updateWordLearning(
      details,
      form.querySelector("button"),
      endpoint,
      "POST",
      formData,
    );
  } else {
    const data = Object.fromEntries(formData);
    data.approvalVersion = Number(data.approvalVersion);
    const editing = form.matches("[data-learning-edit]");
    if (editing) data.version = Number(data.version);
    updateWordLearning(
      details,
      form.querySelector("button"),
      `${endpoint}/candidates${editing ? `/${encodeURIComponent(form.dataset.learningEdit)}` : ""}`,
      editing ? "PATCH" : "POST",
      data,
    );
  }
});
document.addEventListener("click", (event) => {
  const more = event.target.closest("[data-structure-more]");
  if (more) {
    const section = more.closest("[data-structure-comparison]");
    const comparisons = learningComparisons.get(
      more.closest("[data-learning]"),
    );
    const changes =
      comparisons?.[section.dataset.structureComparison]?.changes || [];
    const offset = Number(more.dataset.structureMore);
    section
      .querySelector("[data-structure-rows]")
      .insertAdjacentHTML(
        "beforeend",
        structuralRows(changes.slice(offset, offset + comparisonPageSize)),
      );
    more.dataset.structureMore = offset + comparisonPageSize;
    if (offset + comparisonPageSize >= changes.length) more.remove();
    return;
  }
  const button = event.target.closest("[data-learning-decision]");
  if (!button) return;
  const details = button.closest("[data-learning]");
  const { approvalVersion, version, candidate, learningDecision } =
    button.dataset;
  const card = button.closest("[data-learning-item]");
  updateWordLearning(
    details,
    button,
    `${details.dataset.learning}/candidates/${encodeURIComponent(candidate)}`,
    "PATCH",
    {
      state: learningDecision,
      approvalVersion: Number(approvalVersion),
      version: Number(version),
      functionalConfirmation: Boolean(
        card.querySelector("[data-learning-functional-confirmation]")?.checked,
      ),
      evidenceQuote:
        card.querySelector("[data-learning-evidence]")?.value || "",
      evidenceIssue:
        card.querySelector("[data-learning-evidence-issue]")?.value.trim() ||
        "",
    },
  );
});
async function loadWordReview(details) {
  if (details.dataset.loaded) return;
  const area = details.querySelector("[data-word-review-area]");
  details.dataset.loaded = "loading";
  area.textContent = "Loading document sections…";
  try {
    const { sections, reviews } = await draftRequest(wordReviewPath(details));
    if (!details.isConnected) return;
    area.innerHTML = `<form class="panel-form" data-word-review-form>
    <label>Original Word document<input class="text-input" name="document" type="file" accept=".docx" required></label>
    <label>Section<select class="text-input" name="section"></select></label>
    <label>Change<select class="text-input" name="operation">
      <option value="insert">Insert paragraph</option>
      <option value="replace">Replace paragraph</option>
      <option value="heading">Add heading after section</option>
      <option value="subheading">Add subheading</option>
    </select></label>
    <label data-review-block hidden>Paragraph<select class="text-input" name="block"></select></label>
    <label>Proposed text<textarea class="text-input" name="text" rows="3" maxlength="4000" required></textarea></label>
    <label>Review rationale (optional)<input class="text-input" name="reason" maxlength="1000"></label>
    <button type="submit" class="history-button">Create review copy</button>
    <p class="panel-hint" data-word-review-status role="status"></p>
  </form><div data-word-review-downloads>${reviews.map(wordReviewLink).join("")}</div>`;
    const form = area.querySelector("form");
    const fields = form.elements;
    for (const section of sections) {
      const title = section.level
        ? `H${section.level} · ${section.title}`
        : section.title;
      fields.section.add(new Option(title, section.id));
    }
    if (
      sections.some(
        (section) => section.id === details.dataset.preferredSection,
      )
    )
      fields.section.value = details.dataset.preferredSection;
    function updateTargets() {
      const section = sections.find((item) => item.id === fields.section.value);
      fields.operation.querySelector('[value="replace"]').disabled =
        !section.paragraphs.length;
      fields.operation.querySelector('[value="heading"]').disabled =
        !section.level;
      fields.operation.querySelector('[value="subheading"]').disabled =
        section.level >= 9;
      if (fields.operation.selectedOptions[0].disabled)
        fields.operation.value = "insert";
      const replace = fields.operation.value === "replace";
      fields.block.replaceChildren(
        ...section.paragraphs.map(
          (item) => new Option(item.excerpt, item.index),
        ),
      );
      fields.block.disabled = !replace;
      fields.block.required = replace;
      form.querySelector("[data-review-block]").hidden = !replace;
    }
    fields.section.addEventListener("change", updateTargets);
    fields.operation.addEventListener("change", updateTargets);
    updateTargets();
    details.dataset.loaded = "true";
    fillWordProposal(details);
  } catch (error) {
    area.textContent = error.message;
    delete details.dataset.loaded;
  }
}
impactReports.addEventListener(
  "toggle",
  (event) => {
    const details = event.target;
    if (details.matches("[data-word-review]") && details.open)
      void loadWordReview(details);
  },
  true,
);
impactReports.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-word-review-form]");
  if (!form) return;
  event.preventDefault();
  const details = form.closest("[data-word-review]");
  const status = form.querySelector("[data-word-review-status]");
  const button = form.querySelector("button");
  const body = new FormData(form);
  sideAction(async () => {
    button.disabled = true;
    status.textContent = "Creating review copy…";
    try {
      const { review } = await draftRequest(
        wordReviewPath(details),
        "POST",
        body,
      );
      if (!details.isConnected) return;
      const links = details.querySelector("[data-word-review-downloads]");
      if (
        !Array.from(links.querySelectorAll("a")).some(
          (link) => link.getAttribute("href") === review.downloadUrl,
        )
      )
        links.insertAdjacentHTML("afterbegin", wordReviewLink(review));
      status.textContent =
        "Review copy ready. Open it in Word to accept or reject changes.";
      form.reset();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
});
$("#ticket-impact-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const key = sideEditor.key;
  const serial = jiraQuickViewSerial;
  const button = form.querySelector("button");
  const upload = new FormData(form);
  sideAction(async () => {
    button.disabled = true;
    try {
      const { report } = await draftRequest(impactPath(key), "POST", upload);
      if (serial !== jiraQuickViewSerial) return;
      form.reset();
      const area = $("#ticket-impact-reports");
      area.querySelector(`[data-impact-id="${report.id}"]`)?.remove();
      area.insertAdjacentHTML("afterbegin", renderImpactReport(report));
      area.firstElementChild.open = true;
      $("#quick-action-feedback").textContent = "Documentation impact saved.";
    } finally {
      if (serial === jiraQuickViewSerial) button.disabled = false;
    }
  });
});
const docsWarning = document.createElement("p");
docsWarning.id = "docs-warning";
docsWarning.className = "panel-hint";
docsWarning.setAttribute("role", "status");
$("#ticket-documentation-list").before(docsWarning);
const wordDrafts = document.createElement("details");
wordDrafts.className = "overview-disclosure";
wordDrafts.innerHTML =
  '<summary>Word review drafts</summary><div id="ticket-word-drafts"></div>';
$("#ticket-documentation-list").after(wordDrafts);
const docsLimit = document.createElement("p");
docsLimit.className = "panel-hint";
docsLimit.textContent =
  "Statuses and comparisons describe AXIS reference metadata. External file contents and publication are not synchronized. Use the existing Word review workflow for document edits.";
wordDrafts.after(docsLimit);
$("#ticket-documentation-list").addEventListener("submit", (event) => {
  const form = event.target.closest("[data-doc-review]");
  if (!form) return;
  event.preventDefault();
  const item = docsActivity.documents.find(
    (doc) => String(doc.id) === form.dataset.docReview,
  );
  if (!item) return;
  sideAction(async () => {
    await draftRequest(
      `/api/issues/${encodeURIComponent(sideEditor.key)}/documents/${item.id}`,
      "PATCH",
      {
        revision: item.revision,
        status: form.elements.status.value,
        sourceVersion: form.elements.version.value,
        evidence: form.elements.evidence.value,
      },
    );
    await loadTicketDocuments();
    $("#quick-action-feedback").textContent =
      "Review metadata saved locally. No document was published.";
  });
});
$("#ticket-documentation-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-doc-versions]");
  if (!button) return;
  sideAction(async () => {
    const data = await draftRequest(
      `/api/issues/${encodeURIComponent(sideEditor.key)}/documents/${button.dataset.docVersions}/versions`,
    );
    const area = button
      .closest("[data-doc-id]")
      .querySelector(".doc-version-list");
    area.innerHTML =
      `<p class="panel-hint">${escapeHtml(data.scope)}</p>` +
      data.versions
        .map((version, index) => {
          const older = data.versions[index + 1];
          const fields = [
            ["doc_status", "Status"],
            ["source_version", "Recorded source version"],
            ["evidence", "Review evidence"],
          ];
          return `<article class="version-comparison"><strong>Revision ${version.revision}</strong><small> ${escapeHtml(version.updated_at || version.saved_at ? formatNoteTimestamp(version.updated_at || version.saved_at) : "Date unknown")}</small><dl>${fields.map(([field, label]) => `<div><dt>${label}</dt><dd>${older && older[field] !== version[field] ? `<del>${escapeHtml(older[field] || "(empty)")}</del> → ` : ""}${escapeHtml(version[field] || "(empty)")}</dd></div>`).join("")}</dl></article>`;
        })
        .join("");
  });
});
const activityPanel = $('[data-quick-panel="activity"]');
activityPanel.innerHTML =
  '<div class="activity-toolbar"><h3>Activity</h3><button type="button" id="activity-refresh" class="activity-refresh" title="Refresh activity" aria-label="Refresh activity"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1"/></svg></button></div><div class="activity-filters"><label>Source<select id="activity-source" class="text-input"><option value="">All sources</option><option>Jira</option><option>AXIS</option></select></label><label>Event<select id="activity-type" class="text-input"><option value="">All events</option></select></label><label>User<input id="activity-user" class="text-input" type="search" placeholder="Filter user…"></label><label>From<input id="activity-from" type="date" class="text-input"></label><label>To<input id="activity-to" type="date" class="text-input"></label></div><p id="activity-coverage" class="panel-hint"></p><p id="activity-warnings" class="panel-hint" role="status"></p><ol id="ticket-activity-timeline" class="history-list"></ol>';
async function loadTicketActivity() {
  const serial = jiraQuickViewSerial;
  const button = $("#activity-refresh");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await fetchTicketActivity();
  } finally {
    if (serial === jiraQuickViewSerial) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }
}
async function fetchTicketActivity() {
  const key = sideEditor.key,
    serial = jiraQuickViewSerial;
  const data = await draftRequest(
    `/api/issues/${encodeURIComponent(key)}/activity`,
  );
  if (serial !== jiraQuickViewSerial) return;
  docsActivity.events = data.events;
  $("#activity-coverage").textContent =
    (data.demoMode ? "Demo · Jira events are simulated. " : "") + data.coverage;
  $("#activity-warnings").textContent = data.warnings.join(" ");
  const selected = $("#activity-type").value;
  $("#activity-type").innerHTML =
    '<option value="">All events</option>' +
    [...new Set(data.events.map((item) => item.type))]
      .sort()
      .map((type) => `<option>${escapeHtml(type)}</option>`)
      .join("");
  $("#activity-type").value = selected;
  renderTicketActivity();
}
function renderTicketActivity() {
  const source = $("#activity-source").value,
    type = $("#activity-type").value,
    user = $("#activity-user").value.toLowerCase(),
    from = $("#activity-from").value,
    to = $("#activity-to").value;
  const events = docsActivity.events.filter((event) => {
    const timestamp = parseDate(event.timestamp);
    const day = timestamp
      ? new Intl.DateTimeFormat("en-CA", {
          timeZone: "Europe/Lisbon",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(timestamp)
      : "";
    return (
      (!source || event.source === source) &&
      (!type || event.type === type) &&
      (!user || event.user.toLowerCase().includes(user)) &&
      (!from || (day && day >= from)) &&
      (!to || (day && day <= to))
    );
  });
  $("#ticket-activity-timeline").innerHTML =
    events
      .map(
        (event) =>
          `<li><strong>${escapeHtml(event.type)}</strong><small class="activity-provenance">${escapeHtml(event.source)} · ${escapeHtml(event.user)} · ${escapeHtml(event.reference || "")}</small>${event.previous != null || event.new != null ? `<p>${event.previous != null ? `${escapeHtml(event.previous)} → ` : ""}${escapeHtml(event.new || "")}</p>` : ""}<time>${escapeHtml(event.timestamp ? formatNoteTimestamp(event.timestamp) : "Timestamp unavailable")}</time></li>`,
      )
      .join("") ||
    '<li class="activity-empty">No activity matches these filters.</li>';
}
for (const id of ["source", "type", "user", "from", "to"])
  $(`#activity-${id}`).addEventListener("input", renderTicketActivity);
$("#activity-refresh").onclick = () => sideAction(loadTicketActivity);
const docsRefresh = document.createElement("button");
docsRefresh.type = "button";
docsRefresh.className = "history-button";
docsRefresh.textContent = "Refresh documentation";
docsRefresh.onclick = () => sideAction(loadTicketDocuments);
$("#ticket-queue-documentation").after(docsRefresh);
function resetDocsActivity() {
  resetConfluenceWorkflow();
  docsActivity.documents = [];
  docsActivity.events = [];
  for (const id of ["source", "type", "user", "from", "to"])
    $(`#activity-${id}`).value = "";
  $("#ticket-activity-timeline").textContent = "";
  $("#activity-coverage").textContent = "";
  $("#activity-warnings").textContent = "";
  $("#ticket-word-drafts").textContent = "";
  $("#docs-warning").textContent = "";
  $("#ticket-impact").open = false;
  $("#ticket-impact-form").reset();
  $("#ticket-impact-form button").disabled = false;
  $("#ticket-impact-reports").textContent = "";
  $("#ticket-doc-proposals").open = false;
  $("#ticket-doc-proposal-list").textContent = "";
  $("#ticket-doc-state").textContent = "";
}

function hasDocumentReviewEdits() {
  return (
    hasUnsavedDocumentDraft() ||
    [...document.querySelectorAll("[data-doc-review]")].some((form) => {
      const item = docsActivity.documents.find(
        (doc) => String(doc.id) === form.dataset.docReview,
      );
      return (
        item &&
        (form.elements.status.value !== item.doc_status ||
          form.elements.version.value !== item.source_version ||
          form.elements.evidence.value !== item.evidence)
      );
    })
  );
}
function hasUnsavedDocumentDraft() {
  return [
    ...document.querySelectorAll("[data-word-review-form], [data-cf-propose]"),
  ].some((form) => Boolean(form.elements.text.value.trim()));
}
