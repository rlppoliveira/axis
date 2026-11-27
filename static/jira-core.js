/* Core Jira sections. Data stays owned by Jira; the panel only caches its view. */
const jiraCore = {
  comments: [],
  total: 0,
  offset: 0,
  loading: false,
  order: "newest",
  attachments: [],
  relations: new Map(),
  trail: [],
  request: 0,
};
function resetJiraCore() {
  $("#personal-note-search").value = "";
  $("#personal-draft-status").textContent = "Private notes";
  $("#ticket-health-content").parentElement.open = false;
  $("#ticket-health-content").textContent = "";
  jiraCore.draft = null;
  $("#panel-comment-drafts").textContent = "";
  jiraCore.request++;
  jiraCore.comments = [];
  jiraCore.total = 0;
  jiraCore.offset = 0;
  jiraCore.loading = false;
  jiraCore.attachments = [];
  jiraCore.relations.clear();
  $("#comment-search").value = "";
  $("#comment-load-more").hidden = true;
  $("#ticket-attachments-content").textContent = "Loading attachments…";
  $("#ticket-dependencies-content").textContent = "Loading Jira relationships…";
  $("#ticket-back").hidden = !jiraCore.trail.length;
}
async function loadTicketComments(more = false) {
  if (jiraCore.loading) return;
  const serial = jiraQuickViewSerial,
    request = ++jiraCore.request,
    key = sideEditor.key;
  const order = $("#comment-sort").value;
  jiraCore.loading = true;
  $("#comment-load-more").disabled = true;
  $("#comment-status").textContent = "Loading comments…";
  try {
    const offset = more ? jiraCore.offset : 0;
    const data = await draftRequest(
      `/api/issues/${encodeURIComponent(key)}/comments?startAt=${offset}&order=${order}`,
    );
    if (serial !== jiraQuickViewSerial || request !== jiraCore.request) return;
    const combined = more
      ? [...jiraCore.comments, ...data.comments]
      : data.comments;
    jiraCore.comments = [
      ...new Map(combined.map((item) => [item.id, item])).values(),
    ];
    jiraCore.offset = offset + data.comments.length;
    jiraCore.total = data.total;
    jiraCore.order = order;
    $("#comment-load-more").hidden =
      jiraCore.offset >= data.total || !data.comments.length;
    $("#comment-status").textContent =
      `${jiraCore.comments.length} of ${data.total} published comments loaded`;
    filterTicketComments();
  } catch (error) {
    if (serial === jiraQuickViewSerial)
      $("#comment-status").textContent = error.message;
    throw error;
  } finally {
    if (serial === jiraQuickViewSerial && request === jiraCore.request) {
      jiraCore.loading = false;
      $("#comment-load-more").disabled = false;
    }
  }
}
function filterTicketComments() {
  const query = $("#comment-search").value.trim().toLowerCase();
  const matches = jiraCore.comments.filter((item) =>
    `${item.author} ${jiraRichHtml(item.body, item.bodyHtml, sideEditor.key, jiraCore.attachments).replace(/<[^>]*>/g, " ")}`
      .toLowerCase()
      .includes(query),
  );
  $("#jira-quick-comments").innerHTML =
    matches
      .map(
        (item) =>
          `<li><span class="comment-avatar" aria-hidden="true">${escapeHtml(item.author.trim().slice(0, 1))}</span><strong>${escapeHtml(item.author)}</strong><div class="comment-dates"><time>${escapeHtml(formatNoteTimestamp(item.created))}</time>${item.updated !== item.created ? ` · Updated ${escapeHtml(formatNoteTimestamp(item.updated))}` : ""}</div><div class="jira-comment-content">${jiraRichHtml(item.body, item.bodyHtml, sideEditor.key, jiraCore.attachments)}</div></li>`,
      )
      .join("") || "<li>No matching comments.</li>";
  $("#jira-quick-comment-count").textContent = String(jiraCore.total);
}
function renderTicketAttachments(items) {
  jiraCore.attachments = items;
  $("#ticket-attachments-content").innerHTML =
    items
      .map(
        (item) =>
          `<article class="context-entry"><strong>${escapeHtml(item.filename)}</strong><p>${escapeHtml(item.mimeType || "Unknown type")} · ${escapeHtml(item.author || "Unknown uploader")} · ${escapeHtml(item.created ? formatNoteTimestamp(item.created) : "Date unavailable")}</p>${/^https?:\/\//i.test(item.url || "") ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open / download</a>` : "<small>Download unavailable through the current integration.</small>"}</article>`,
      )
      .join("") || '<p class="panel-hint">No attachments returned by Jira.</p>';
}
function renderJiraRelations(data) {
  updateRelatedJira(data);
  for (const item of [
    data.parent,
    ...(data.children || []),
    ...(data.links || []).map((link) => link.issue),
  ].filter(Boolean))
    jiraCore.relations.set(item.key, item);
  for (const anchor of $("#jira-quick-hierarchy").querySelectorAll(
    ".relationship-link",
  )) {
    const key = anchor.querySelector("strong")?.textContent,
      item = jiraCore.relations.get(key);
    if (!item) continue;
    anchor.dataset.relatedTicket = key;
    anchor.setAttribute("aria-label", `View ${key} in this panel`);
    const meta = document.createElement("small");
    meta.className = "relationship-metadata";
    meta.textContent = `${item.issueType || "Issue"} · ${item.status || "Unknown"}`;
    anchor.append(meta);
  }
  const subtasks = (data.children || []).filter((item) =>
    /sub.?task/i.test(item.issueType || ""),
  );
  if (subtasks.length) {
    const progress = document.createElement("p");
    progress.className = "panel-hint";
    progress.textContent = `Subtasks: ${subtasks.filter(isDone).length} of ${subtasks.length} completed`;
    $("#jira-quick-hierarchy").append(progress);
  }
  $("#ticket-dependencies-content").innerHTML =
    (data.links || [])
      .map(
        (link) =>
          `<div class="context-entry"><small>Jira · ${escapeHtml(link.relationship)}</small><button type="button" class="history-button" data-related-ticket="${escapeHtml(link.issue.key)}">${escapeHtml(link.issue.key)} · ${escapeHtml(link.issue.summary)}</button><p>${escapeHtml(link.issue.status || "Unknown")}</p></div>`,
      )
      .join("") ||
    '<p class="panel-hint">No linked dependencies returned by Jira.</p>';
}
function createOverviewDisclosure(id, title) {
  const details = document.createElement("details");
  details.className = "overview-disclosure";
  details.open = false;
  details.innerHTML = `<summary>${title}</summary><div id="${id}"></div>`;
  $('[data-quick-panel="overview"]').append(details);
}
createOverviewDisclosure("ticket-attachments-content", "Attachments");
createOverviewDisclosure(
  "ticket-dependencies-content",
  "Dependencies & linked issues",
);
const descriptionSection = $("#jira-quick-description").closest("section");
const descriptionDisclosure = document.createElement("details");
descriptionDisclosure.className = "overview-disclosure";
descriptionDisclosure.open = true;
const descriptionSummary = document.createElement("summary");
descriptionSummary.textContent = "Description";
descriptionDisclosure.append(descriptionSummary);
descriptionSection.before(descriptionDisclosure);
descriptionDisclosure.append(descriptionSection);
$("#jira-quick-description-heading").classList.add("sr-only");
const commentsTools = document.createElement("div");
commentsTools.className = "comment-tools";
commentsTools.innerHTML =
  '<input id="comment-search" type="search" class="text-input" placeholder="Search loaded comments…" aria-label="Search loaded comments"><select id="comment-sort" class="text-input" aria-label="Sort comments"><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select><p id="comment-status" class="panel-hint" role="status"></p>';
$("#jira-quick-comments").before(commentsTools);
const loadMore = document.createElement("button");
loadMore.id = "comment-load-more";
loadMore.type = "button";
loadMore.className = "history-button";
loadMore.textContent = "Load more comments";
loadMore.hidden = true;
$("#jira-quick-comments").after(loadMore);
$("#comment-search").addEventListener("input", filterTicketComments);
$("#comment-sort").addEventListener("change", () => {
  if (jiraCore.loading) {
    $("#comment-sort").value = jiraCore.order;
    return;
  }
  loadTicketComments().catch(() => {});
});
loadMore.onclick = () => loadTicketComments(true).catch(() => {});
const capabilities = document.createElement("p");
capabilities.className = "panel-hint";
capabilities.textContent =
  "Comment editing, mentions and uploads are not available through the current integration.";
$("#quick-comment-composer").after(capabilities);
const back = document.createElement("button");
back.id = "ticket-back";
back.type = "button";
back.className = "history-button";
back.textContent = "← Back";
back.hidden = true;
$(".quick-view-header").prepend(back);
$("#jira-quick-view").addEventListener("click", (event) => {
  const link = event.target.closest("[data-related-ticket]");
  if (!link) return;
  event.preventDefault();
  const target = jiraCore.relations.get(link.dataset.relatedTicket);
  if (!target) return;
  const previous = {
    key: sideEditor.key,
    issue: state.issues.find((item) => item.key === sideEditor.key) || {
      key: sideEditor.key,
      summary: $("#jira-quick-title").textContent,
    },
    tab:
      document.querySelector('[data-quick-tab][aria-pressed="true"]')?.dataset
        .quickTab || "overview",
  };
  openJiraQuickView(target.key, link, target);
  if (sideEditor.key === target.key && previous.key !== target.key) {
    jiraCore.trail.push(previous);
    back.hidden = false;
  }
});
back.onclick = () => {
  const previous = jiraCore.trail.at(-1);
  if (!previous) return;
  openJiraQuickView(previous.key, back, previous.issue);
  if (sideEditor.key === previous.key) {
    jiraCore.trail.pop();
    back.hidden = !jiraCore.trail.length;
    switchQuickTab(previous.tab);
  }
};
$("#ticket-rows").addEventListener(
  "click",
  (event) => {
    if (event.target.closest("[data-jira-view], [data-open]")) {
      jiraCore.trail = [];
      back.hidden = true;
    }
  },
  true,
);
const localDraftArea = document.createElement("details");
localDraftArea.className = "overview-disclosure";
localDraftArea.innerHTML =
  '<summary>Local comment drafts</summary><div id="panel-comment-drafts"></div>';
$("#quick-comment-composer").after(localDraftArea);
const saveDraftButton = document.createElement("button");
saveDraftButton.type = "button";
saveDraftButton.id = "panel-save-comment-draft";
saveDraftButton.className = "history-button";
saveDraftButton.textContent = "Save local draft";
$("#quick-comment-composer").after(saveDraftButton);
async function savePanelCommentDraft(body) {
  const key = encodeURIComponent(sideEditor.key),
    existing = jiraCore.draft;
  const saved = await draftRequest(
    `/api/issues/${key}/drafts${existing ? `/${existing.id}` : ""}`,
    existing ? "PUT" : "POST",
    {
      title: existing?.title || "Ticket comment",
      body,
      ...(existing ? { version: existing.version } : {}),
      ...(sideEditor.sourceNote
        ? {
            sourceNoteId: sideEditor.sourceNote.id,
            sourceNoteVersion: sideEditor.sourceNote.version,
          }
        : {}),
    },
  );
  jiraCore.draft = saved.draft;
  return saved;
}
async function loadPanelCommentDrafts() {
  const serial = jiraQuickViewSerial;
  const data = await draftRequest(
    `/api/issues/${encodeURIComponent(sideEditor.key)}/drafts`,
  );
  if (serial !== jiraQuickViewSerial) return;
  jiraCore.drafts = data.drafts.filter((item) => !item.target_transition_id);
  $("#panel-comment-drafts").innerHTML =
    jiraCore.drafts
      .map(
        (item) =>
          `<article class="context-entry"><strong>${escapeHtml(item.title)}</strong><small> · ${escapeHtml(item.state === "unknown" ? "Publication outcome unknown — verify before retrying" : item.state)}</small><p>${escapeHtml(item.body)}</p>${item.state === "draft" ? `<button type="button" class="history-button" data-resume-comment="${item.id}">Continue editing</button>` : ""}</article>`,
      )
      .join("") || '<p class="panel-hint">No local drafts.</p>';
}
saveDraftButton.onclick = () =>
  sideAction(async () => {
    const body = $("#quick-comment-body").value.trim();
    if (!body) return;
    await savePanelCommentDraft(body);
    await loadPanelCommentDrafts();
    $("#quick-action-feedback").textContent =
      "Draft saved locally. Nothing published.";
  });
$("#panel-comment-drafts").addEventListener("click", (event) => {
  const button = event.target.closest("[data-resume-comment]");
  if (!button || sideEditor.busy) return;
  const draft = jiraCore.drafts.find(
    (item) => String(item.id) === button.dataset.resumeComment,
  );
  if (!draft) return;
  if (
    $("#quick-comment-body").value.trim() &&
    !window.confirm("Replace the current comment text with this saved draft?")
  )
    return;
  jiraCore.draft = draft;
  $("#quick-comment-body").value = draft.body;
  $("#quick-comment-body").dispatchEvent(new Event("input"));
  $("#quick-comment-body").focus();
});
