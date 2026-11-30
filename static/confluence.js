/* Confluence content review is independent of Word reports and files. */
const confluencePanel = $("#confluence-workflow");
let confluencePage = null;

function confluencePath() {
  return `/api/issues/${encodeURIComponent(sideEditor.key)}/confluence`;
}
function resetConfluenceWorkflow() {
  confluencePage = null;
  confluencePanel.open = false;
  const form = $("[data-cf-load]");
  form.reset();
  form.hidden = true;
  for (const part of ["mode", "feedback", "page", "comparison", "review"])
    $(`[data-cf-${part}]`).replaceChildren();
}
confluencePanel.addEventListener("toggle", async () => {
  if (!confluencePanel.open || !sideEditor.key) return;
  const serial = jiraQuickViewSerial;
  const form = $("[data-cf-load]");
  try {
    const data = await draftRequest(confluencePath());
    if (serial !== jiraQuickViewSerial) return;
    $("[data-cf-mode]").textContent = data.reason;
    form.hidden = data.mode === "disabled";
    if (data.samplePage && !form.elements.page.value)
      form.elements.page.value = data.samplePage;
    if (form.hidden) {
      confluencePage = null;
      for (const part of ["page", "comparison", "review"])
        $(`[data-cf-${part}]`).replaceChildren();
    }
  } catch (error) {
    if (serial === jiraQuickViewSerial)
      $("[data-cf-mode]").textContent = error.message;
  }
});

function confluenceAction(message, callback) {
  const serial = jiraQuickViewSerial;
  const root = confluencePath();
  sideAction(async () => {
    const feedback = $("[data-cf-feedback]");
    const isCurrent = () => serial === jiraQuickViewSerial;
    feedback.textContent = message;
    try {
      const status = await callback(root, isCurrent);
      if (isCurrent()) feedback.textContent = status || "";
    } catch (error) {
      if (isCurrent()) feedback.textContent = error.message;
    }
  });
}
function renderConfluencePage(data) {
  confluencePage = data;
  const { page, history, sections, drafts } = data;
  $("[data-cf-page]").innerHTML = `
    <h4>${escapeHtml(page.title)}</h4>
    <p class="panel-hint">Page ${escapeHtml(page.id)} · Version ${page.version}</p>
    <details class="overview-disclosure"><summary>Page outline</summary>
      ${sections
        .filter((section) => section.level || section.preview.length)
        .map(
          (section) => `<article class="context-entry">
        <strong>${escapeHtml(section.title)}</strong>
        ${section.preview.map((text) => `<p>${escapeHtml(text)}</p>`).join("")}
      </article>`,
        )
        .join("")}
    </details>
    ${
      history.some((item) => item.version !== page.version)
        ? `
      <form class="panel-form" data-cf-history>
        <label>Earlier page version<select name="version" class="text-input">
          ${history
            .filter((item) => item.version !== page.version)
            .map(
              (item) =>
                `<option value="${item.version}">Version ${item.version}${item.date ? ` · ${escapeHtml(formatNoteTimestamp(item.date))}` : ""}</option>`,
            )
            .join("")}
        </select></label>
        <button type="submit" class="history-button">Compare with current</button>
      </form>`
        : ""
    }
    <details class="overview-disclosure"><summary>Prepare change</summary>
      <form class="panel-form" data-cf-propose>
        <label>Change <select name="operation" class="text-input">
          <option value="extend">Extend section</option><option value="replace">Replace plain paragraph</option>
          <option value="new_section">Add section</option>
        </select></label>
        <label data-cf-target>Section <select name="section" class="text-input"></select></label>
        <label data-cf-paragraph hidden>Paragraph <select name="paragraph" class="text-input"></select></label>
        <label data-cf-heading hidden>New heading <input name="heading" class="text-input" maxlength="200"></label>
        <label data-cf-level hidden>Heading level<select name="level" class="text-input"><option value="2">Heading 2</option><option value="3">Heading 3</option></select></label>
        <label>Proposed text<textarea name="text" class="text-input" rows="3" maxlength="8000" required></textarea></label>
        <button type="submit" class="history-button">Save Confluence draft</button>
      </form>
    </details>
    ${
      drafts.length
        ? `<h4>Local reviews</h4>${drafts
            .map(
              (draft) => `
      <p><button type="button" class="history-button" data-cf-open="${escapeHtml(draft.id)}">Review draft</button>
      <small> · ${escapeHtml(draft.state)} · from v${draft.baseVersion}
        ${draft.publishedVersion ? ` · published as v${draft.publishedVersion}` : ""}</small></p>`,
            )
            .join("")}`
        : ""
    }`;
  const form = $("[data-cf-propose]");
  const fields = form.elements;
  fields.section.replaceChildren(
    ...sections.map((section) => new Option(section.title, section.id)),
  );
  fields.section.selectedIndex = Math.min(1, sections.length - 1);
  function sync() {
    const section = sections.find(
      (item) => item.id === Number(fields.section.value),
    );
    const sectionChange = fields.operation.value !== "new_section";
    const replacement = fields.operation.value === "replace";
    form.querySelector("[data-cf-target]").hidden = !sectionChange;
    form.querySelector("[data-cf-paragraph]").hidden = !replacement;
    form.querySelector("[data-cf-heading]").hidden = sectionChange;
    form.querySelector("[data-cf-level]").hidden = sectionChange;
    fields.heading.required = !sectionChange;
    fields.paragraph.required = replacement;
    fields.paragraph.replaceChildren(
      ...section.paragraphs.map((item) => new Option(item.text, item.id)),
    );
    if (replacement && !section.paragraphs.length) {
      const empty = new Option("No plain text paragraphs", "");
      fields.paragraph.add(empty);
    }
  }
  fields.section.addEventListener("change", sync);
  fields.operation.addEventListener("change", sync);
  sync();
}
function confluenceDiff(diff) {
  return (
    diff.changes
      .map(
        (item) => `<div class="version-comparison">
    ${item.before.map((line) => `<p><del>${escapeHtml(line)}</del></p>`).join("")}
    ${item.after.map((line) => `<p><ins>${escapeHtml(line)}</ins></p>`).join("")}
    ${item.limited ? '<p class="panel-hint">Excerpt limited.</p>' : ""}</div>`,
      )
      .join("") +
    (!diff.count
      ? `<p class="panel-hint">${diff.storageChanged ? "Storage changed with no visible text difference in this comparison." : "No text differences."}</p>`
      : "") +
    (diff.count > diff.changes.length
      ? '<p class="panel-hint">Only the first 20 differences are shown.</p>'
      : "")
  );
}
function renderConfluenceReview(data) {
  const { draft } = data;
  const actionable =
    data.sourceMatches &&
    (draft.state === "draft" ||
      (draft.state === "approved" && data.canPublish));
  const action = draft.state === "draft" ? "approve" : "publish";
  $("[data-cf-review]").innerHTML =
    `<article class="context-entry"><h4>${escapeHtml(draft.pageTitle)} · Review</h4>
    <p class="panel-hint">Source v${draft.baseVersion} · Current v${data.currentVersion} · ${escapeHtml(draft.state)}</p>
    ${
      draft.publishedVersion
        ? `<p>Published as demo page version ${draft.publishedVersion}.</p>`
        : !data.sourceMatches
          ? "<p>The source changed. Load the current page and prepare a new draft.</p>"
          : ""
    }
    ${confluenceDiff(data.difference)}
    ${
      actionable
        ? `<form class="panel-form" data-cf-decision="${action}" data-draft="${escapeHtml(draft.id)}" data-revision="${draft.revision}">
      <label><input type="checkbox" name="confirm" required>
        ${action === "approve" ? "I approve this exact proposed change." : "Publish this approved change to the demo page."}
      </label><button type="submit" class="history-button">${action === "approve" ? "Approve draft" : "Publish demo change"}</button>
    </form>`
        : ""
    }
    <p class="panel-hint">Review history · ${data.events.map((item) => escapeHtml(item.state)).join(" → ")}</p>
  </article>`;
}
confluencePanel.addEventListener("click", (event) => {
  const button = event.target.closest("[data-cf-open]");
  if (button)
    confluenceAction("Loading draft…", async (root, current) => {
      const result = await draftRequest(
        `${root}/drafts/${encodeURIComponent(button.dataset.cfOpen)}`,
      );
      if (current()) renderConfluenceReview(result);
    });
});
confluencePanel.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  if (form.matches("[data-cf-load]")) {
    confluenceAction("Loading Confluence page…", async (root, current) => {
      const result = await draftRequest(
        `${root}/pages/${encodeURIComponent(data.get("page"))}`,
      );
      if (!current()) return;
      $("[data-cf-review]").replaceChildren();
      $("[data-cf-comparison]").replaceChildren();
      renderConfluencePage(result);
    });
  } else if (confluencePage && form.matches("[data-cf-history]")) {
    const page = encodeURIComponent(confluencePage.page.id);
    confluenceAction("Comparing page versions…", async (root, current) => {
      const result = await draftRequest(
        `${root}/pages/${page}/compare/${encodeURIComponent(data.get("version"))}`,
      );
      if (current())
        $("[data-cf-comparison]").innerHTML =
          `<article class="context-entry"><h4>Version ${result.fromVersion} → ${result.toVersion}</h4>
        ${result.titleChanged ? "<p>Page title changed.</p>" : ""}${confluenceDiff(result.difference)}</article>`;
    });
  } else if (confluencePage && form.matches("[data-cf-propose]")) {
    const page = confluencePage.page;
    const draft = {
      baseVersion: page.version,
      baseHash: page.hash,
      operation: data.get("operation"),
      text: data.get("text"),
      heading: data.get("heading"),
      section: Number(data.get("section")),
      paragraph: Number(data.get("paragraph")),
      level: Number(data.get("level")),
    };
    confluenceAction("Saving draft…", async (root, current) => {
      const { draft: saved } = await draftRequest(
        `${root}/pages/${encodeURIComponent(page.id)}/drafts`,
        "POST",
        draft,
      );
      const [pageData, review] = await Promise.all([
        draftRequest(`${root}/pages/${encodeURIComponent(page.id)}`),
        draftRequest(`${root}/drafts/${encodeURIComponent(saved.id)}`),
      ]);
      if (!current()) return;
      renderConfluencePage(pageData);
      renderConfluenceReview(review);
      return "Draft saved for review.";
    });
  } else if (form.matches("[data-cf-decision]")) {
    const { draft, cfDecision, revision } = form.dataset;
    const draftPath = `/drafts/${encodeURIComponent(draft)}`;
    confluenceAction("Recording decision…", async (root, current) => {
      await draftRequest(`${root}${draftPath}/${cfDecision}`, "POST", {
        confirm: data.has("confirm"),
        revision: Number(revision),
      });
      const review = await draftRequest(`${root}${draftPath}`);
      const page = await draftRequest(
        `${root}/pages/${encodeURIComponent(review.draft.pageId)}`,
      );
      if (!current()) return;
      renderConfluencePage(page);
      renderConfluenceReview(review);
      return cfDecision === "approve"
        ? "Approval recorded."
        : "Published to the demo page.";
    });
  }
});
