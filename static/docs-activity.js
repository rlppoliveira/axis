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
}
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
  docsActivity.documents = [];
  docsActivity.events = [];
  for (const id of ["source", "type", "user", "from", "to"])
    $(`#activity-${id}`).value = "";
  $("#ticket-activity-timeline").textContent = "";
  $("#activity-coverage").textContent = "";
  $("#activity-warnings").textContent = "";
  $("#ticket-word-drafts").textContent = "";
  $("#docs-warning").textContent = "";
}

function hasDocumentReviewEdits() {
  return [...document.querySelectorAll("[data-doc-review]")].some((form) => {
    const item = docsActivity.documents.find(
      (doc) => String(doc.id) === form.dataset.docReview,
    );
    return (
      item &&
      (form.elements.status.value !== item.doc_status ||
        form.elements.version.value !== item.source_version ||
        form.elements.evidence.value !== item.evidence)
    );
  });
}
