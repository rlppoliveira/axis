/* Ticket-panel foundation: shared loading, persistent header and resizing. */
const panelResources = new Map();
function resetPanelResources() {
  resetJiraCore();
  resetDocsActivity();
  resetRelatedWorkspace();
  resetIntelligence();
  panelResources.clear();
  document
    .querySelectorAll(".panel-load-status")
    .forEach((node) => node.remove());
}
async function loadSelectedPanel(name) {
  const key = sideEditor.key,
    serial = jiraQuickViewSerial;
  const resource = name;
  if (
    ![
      "comments",
      "notes",
      "activity",
      "related",
      "documentation",
      "ai",
    ].includes(resource) ||
    !key
  )
    return;
  if (panelResources.has(resource)) return panelResources.get(resource);
  const panel = document.querySelector(`[data-quick-panel="${name}"]`);
  const status = document.createElement("p");
  status.className = "panel-load-status panel-hint";
  status.setAttribute("role", "status");
  status.textContent = "Loading…";
  panel.prepend(status);
  const task = (async () => {
    try {
      if (resource === "comments") {
        await loadTicketComments(false);
        await loadPanelCommentDrafts();
      } else if (resource === "notes") {
        await loadQuickNotes(key, serial);
        await loadPersonalDraft(key, serial);
      } else if (resource === "activity") await loadTicketActivity();
      else if (resource === "documentation") await loadTicketDocuments();
      else if (resource === "ai") await loadIntelligence();
      else await loadTicketContext();
      if (serial === jiraQuickViewSerial) status.remove();
    } catch (error) {
      if (serial !== jiraQuickViewSerial) return;
      panelResources.delete(resource);
      status.textContent = `${error.message} `;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "history-button";
      retry.textContent = "Retry";
      retry.onclick = () => {
        status.remove();
        loadSelectedPanel(name);
      };
      status.append(retry);
      throw error;
    }
  })();
  panelResources.set(resource, task);
  // UI navigation has no caller awaiting errors; retain the retry state.
  task.catch(() => {});
  return task;
}
function updatePersistentTicketHeader(issue) {
  const source = state.issues.find((item) => item.key === issue.key) || issue;
  const roles = [
    source.isBA && "BA",
    source.isAssignee && "Assignee",
    source.isReporter && "Reporter",
  ].filter(Boolean);
  $("#ticket-header-meta").innerHTML = [
    ["Priority", issue.priority],
    ["Type", issue.issueType || issue.type],
    ["Assignee", issue.assignee],
    ["BA", issue.ba],
    ["My role", roles.join(", ") || "Viewer"],
    ["Updated", issue.updated ? formatNoteTimestamp(issue.updated) : "Unknown"],
  ]
    .map(
      ([label, value]) =>
        `<div><dt>${label}</dt><dd>${escapeHtml(value || "Not set")}</dd></div>`,
    )
    .join("");
  const url = source.url;
  $("#ticket-open-jira").href = /^https?:\/\//i.test(url || "") ? url : "#";
  $("#ticket-open-jira").setAttribute("aria-disabled", String(!url));
  $("#ticket-data-mode").textContent = state.demoMode
    ? "Demo · fictional Jira data"
    : "Jira";
}
const panelHeader = document.createElement("div");
panelHeader.className = "ticket-persistent-header";
const ticketAside = $("#jira-quick-view");
ticketAside.prepend(panelHeader);
panelHeader.append($(".quick-view-header"), $(".quick-title-row"));
const headerMeta = document.createElement("dl");
headerMeta.id = "ticket-header-meta";
panelHeader.append(headerMeta);
const mode = document.createElement("small");
mode.id = "ticket-data-mode";
panelHeader.append(mode);
panelHeader.append($(".quick-tabs"));
const openLink = document.createElement("a");
openLink.id = "ticket-open-jira";
openLink.textContent = "↗";
openLink.title = "Open in Jira";
openLink.setAttribute("aria-label", "Open in Jira");
openLink.target = "_blank";
openLink.rel = "noopener noreferrer";
const copy = document.createElement("button");
copy.type = "button";
copy.id = "ticket-copy-link";
copy.textContent = "⧉";
copy.title = "Copy ticket link";
copy.setAttribute("aria-label", "Copy ticket link");
copy.onclick = async () => {
  const url = openLink.getAttribute("href");
  if (!url || url === "#") return;
  try {
    await navigator.clipboard.writeText(url);
    $("#quick-action-feedback").textContent = "Ticket link copied.";
  } catch {
    $("#quick-action-feedback").textContent =
      "Clipboard unavailable. Use Open in Jira to copy the link.";
  }
};
$(".quick-actions").prepend(openLink, copy);
const more = document.createElement("details");
more.className = "ticket-more-actions";
more.innerHTML =
  '<summary aria-label="More actions" title="More actions">⋯</summary><div></div>';
$(".quick-actions").append(more);
more.querySelector("div").append($("#quick-review-menu"));
$("#quick-follow-label").classList.add("sr-only");
$("#quick-follow").title = "Follow / unfollow ticket";
const resize = document.createElement("div");
resize.id = "ticket-panel-resizer";
resize.tabIndex = 0;
resize.setAttribute("role", "separator");
resize.setAttribute("aria-orientation", "vertical");
resize.setAttribute("aria-label", "Resize ticket panel");
ticketAside.prepend(resize);
function setPanelWidth(width) {
  const maximum = Math.max(320, window.innerWidth - 340);
  const value = Math.round(Math.max(320, Math.min(maximum, width)));
  document.body.style.setProperty("--ticket-panel-width", `${value}px`);
  resize.setAttribute("aria-valuemin", "320");
  resize.setAttribute("aria-valuemax", String(maximum));
  resize.setAttribute("aria-valuenow", String(value));
  try {
    localStorage.setItem("axis.ticketPanelWidth", String(value));
  } catch {}
}
try {
  const saved = Number(localStorage.getItem("axis.ticketPanelWidth"));
  if (saved > 0) setPanelWidth(saved);
} catch {}
resize.addEventListener("pointerdown", (event) => {
  resize.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-ticket");
});
resize.addEventListener("pointermove", (event) => {
  if (resize.hasPointerCapture(event.pointerId))
    setPanelWidth(window.innerWidth - event.clientX);
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
  resize.addEventListener(type, () =>
    document.body.classList.remove("resizing-ticket"),
  );
resize.addEventListener("keydown", (event) => {
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const current = ticketAside.getBoundingClientRect().width;
    setPanelWidth(
      event.key === "Home"
        ? 320
        : event.key === "End"
          ? window.innerWidth - 340
          : current + (event.key === "ArrowLeft" ? 20 : -20),
    );
  }
});
