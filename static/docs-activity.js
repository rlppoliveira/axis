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
    details.dataset.loaded = "true";
    status.textContent = "";
  } catch (error) {
    if (details.dataset.request === sequence)
      status.textContent = error.message;
  }
}
function renderWordLearning(data) {
  const { approval, latestVersion, categories, versions } = data;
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
    validated: [["revoked", "Revoke"]],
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
    <p class="panel-hint">${escapeHtml(approval.comparison.scope)}</p>
    ${Object.entries(pairs)
      .map(([key, label]) => {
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
    <p class="panel-hint">Validated guidance can inform future documentation proposals for this Jira.</p>
    ${approval.candidates
      .map(
        (item) => `<article class="context-entry">
      <small>${escapeHtml(categories[item.category])} · ${escapeHtml(item.state)} · v${item.version}</small>
      <p>${escapeHtml(item.guidance).replaceAll("\n", "<br>")}</p>
      ${
        isCurrent
          ? decisions[item.state]
              .map(
                ([
                  state,
                  label,
                ]) => `<button type="button" class="history-button"
        data-learning-decision="${state}" data-candidate="${escapeHtml(item.id)}" data-version="${item.version}"
        data-approval-version="${approval.version}">${label}</button>`,
              )
              .join(" ")
          : ""
      }
    </article>`,
      )
      .join("")}
    ${
      isCurrent
        ? `<form class="panel-form" data-learning-candidate>
      <input type="hidden" name="approvalVersion" value="${approval.version}">
      <label>Category<select class="text-input" name="category">${Object.entries(
        categories,
      )
        .map(
          ([key, label]) =>
            `<option value="${escapeHtml(key)}">${escapeHtml(label)}</option>`,
        )
        .join("")}</select></label>
      <label>Guidance<textarea class="text-input" name="guidance" maxlength="1200" rows="2" required></textarea></label>
      <button type="submit" class="history-button">Add learning candidate</button>
    </form>`
        : ""
    }`
        : ""
    }`;
}
impactReports.addEventListener(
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
impactReports.addEventListener("change", (event) => {
  if (event.target.matches("[data-learning-version]"))
    void loadWordLearning(
      event.target.closest("[data-learning]"),
      event.target.value,
    );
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
impactReports.addEventListener("submit", (event) => {
  const form = event.target.closest(
    "[data-word-approval], [data-learning-candidate]",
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
    updateWordLearning(
      details,
      form.querySelector("button"),
      `${endpoint}/candidates`,
      "POST",
      data,
    );
  }
});
impactReports.addEventListener("click", (event) => {
  const button = event.target.closest("[data-learning-decision]");
  if (!button) return;
  const details = button.closest("[data-learning]");
  const { approvalVersion, version, candidate, learningDecision } =
    button.dataset;
  updateWordLearning(
    details,
    button,
    `${details.dataset.learning}/candidates/${encodeURIComponent(candidate)}`,
    "PATCH",
    {
      state: learningDecision,
      approvalVersion: Number(approvalVersion),
      version: Number(version),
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
