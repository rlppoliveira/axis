/* Personal workspace, using the existing private-note repository. */
const personalDrafts = new Map();
const personalDraftTimers = new Map();
function noteTags(note) {
  try {
    return JSON.parse(note.tags || "[]");
  } catch {
    return [];
  }
}
function renderPrivateMarkdown(body, id) {
  return body
    .split("\n")
    .map((line, index) => {
      const check = /^\s*- \[([ xX])\] (.*)$/.exec(line);
      if (check)
        return `<label class="note-check"><input type="checkbox" data-check-note="${id}" data-check-line="${index}" ${check[1].toLowerCase() === "x" ? "checked" : ""}> ${escapeHtml(check[2])}</label>`;
      return `<span>${escapeHtml(line)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>")}</span>`;
    })
    .join("<br>");
}
function renderNoteMetadata(note) {
  const stamp = (value, label) => {
    const date = parseDate(value);
    const compact = date
      ? new Intl.DateTimeFormat("en-GB", {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/Lisbon",
        }).format(date)
      : "Unknown";
    return `<span class="note-date-item"><span>${label}</span><time datetime="${escapeHtml(value || "")}" title="${escapeHtml(formatNoteTimestamp(value))}">${escapeHtml(compact)}</time></span>`;
  };
  return `<div class="note-metadata">${stamp(note.created_at, "Created")}${note.version > 1 ? stamp(note.updated_at, "Updated") : ""}<span class="note-version-badge" title="Version ${note.version}">v${note.version}</span>${note.pinned ? '<span class="note-pinned-label">Pinned</span>' : ""}</div>`;
}
function renderPersonalNotes() {
  const query = $("#personal-note-search").value.trim().toLowerCase();
  const notes = [...(sideEditor.notes || [])]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned))
    .filter((note) =>
      `${note.body} ${noteTags(note).join(" ")}`.toLowerCase().includes(query),
    );
  $("#quick-notes").innerHTML =
    notes
      .map(
        (note) =>
          `<li data-note-id="${note.id}">${renderNoteMetadata(note)}<p>${renderPrivateMarkdown(note.body, note.id)}</p>${
            noteTags(note).length
              ? `<div class="note-tag-chips">${noteTags(note)
                  .map(
                    (tag) =>
                      `<span class="note-tag-chip">${escapeHtml(tag)}</span>`,
                  )
                  .join("")}</div>`
              : ""
          }<div class="note-history-actions"><details class="note-tags-editor"><summary>${noteTags(note).length ? "Edit tags" : "+ Tags"}</summary><label class="note-tag-label">Tags (optional)<input class="text-input" data-note-tags="${note.id}" aria-label="Note tags, comma separated" placeholder="decision, follow-up" value="${escapeHtml(noteTags(note).join(", "))}"></label><small>Separate with commas. Leave empty to remove tags.</small></details><button type="button" data-note-action="edit">Edit</button><button type="button" data-note-action="remove">Remove</button><button type="button" data-personal-action="pin">${note.pinned ? "Unpin" : "Pin"}</button><button type="button" data-personal-action="versions">Versions</button><button type="button" data-side-note="${note.id}">Prepare Jira comment</button></div><div class="note-versions" hidden></div></li>`,
      )
      .join("") || "<li>No matching private notes.</li>";
}
async function loadPersonalDraft(key, serial) {
  flushPersonalDraft(key);
  const pending = personalDrafts.get(key)?.chain;
  if (pending) await pending.catch(() => {});
  const result = await draftRequest(
    `/api/issues/${encodeURIComponent(key)}/note-draft`,
  );
  if (serial !== jiraQuickViewSerial) return;
  personalDrafts.set(key, { ...result.draft, chain: Promise.resolve() });
  if (!$("#quick-note-body").value)
    $("#quick-note-body").value = result.draft.body;
  $("#quick-note-body").disabled = false;
  $("#quick-note-save").disabled = false;
  $("#personal-draft-status").textContent = result.draft.body
    ? "Private draft restored."
    : "Private · autosaves locally as a draft.";
}
function queuePersonalDraft(key, body) {
  const entry = personalDrafts.get(key);
  if (!entry) {
    const error = new Error(
      "Draft storage is not ready. Reopen Notes to retry; your text has not been saved.",
    );
    if (sideEditor.key === key)
      $("#personal-draft-status").textContent = error.message;
    return Promise.reject(error);
  }
  entry.chain = entry.chain
    .catch(() => {})
    .then(async () => {
      if (entry.conflict)
        throw new Error(
          "Draft conflict. Reload this ticket before saving again.",
        );
      try {
        const data = await draftRequest(
          `/api/issues/${encodeURIComponent(key)}/note-draft`,
          "PUT",
          { body, version: entry.version },
        );
        entry.version = data.draft.version;
        entry.body = body;
        if (sideEditor.key === key)
          $("#personal-draft-status").textContent = body
            ? "Private draft saved locally."
            : "Private draft cleared.";
      } catch (error) {
        entry.conflict = true;
        if (sideEditor.key === key)
          $("#personal-draft-status").textContent = error.message;
        throw error;
      }
    });
  return entry.chain;
}
async function clearPersonalDraft(key) {
  clearTimeout(personalDraftTimers.get(key)?.timer);
  personalDraftTimers.delete(key);
  await queuePersonalDraft(key, "");
}
function flushPersonalDraft(key) {
  const draft = personalDraftTimers.get(key);
  if (!draft) return;
  clearTimeout(draft.timer);
  personalDraftTimers.delete(key);
  queuePersonalDraft(key, draft.body).catch(() => {});
}
const noteSearch = document.createElement("input");
noteSearch.id = "personal-note-search";
noteSearch.type = "search";
noteSearch.className = "text-input";
noteSearch.placeholder = "Search notes or tags…";
noteSearch.setAttribute("aria-label", "Search private notes");
$("#quick-notes").before(noteSearch);
noteSearch.oninput = renderPersonalNotes;
const draftStatus = document.createElement("p");
draftStatus.id = "personal-draft-status";
draftStatus.className = "panel-hint";
draftStatus.setAttribute("role", "status");
$("#quick-note-form").after(draftStatus);
$("#quick-note-body").maxLength = 4000;
$("#quick-note-body").addEventListener("input", () => {
  const key = sideEditor.key,
    body = $("#quick-note-body").value;
  clearTimeout(personalDraftTimers.get(key)?.timer);
  $("#personal-draft-status").textContent = "Saving private draft…";
  personalDraftTimers.set(key, {
    body,
    timer: setTimeout(() => flushPersonalDraft(key), 700),
  });
});
$("#quick-notes").addEventListener("change", (event) => {
  const input = event.target;
  const id = input.dataset.noteTags || input.dataset.checkNote;
  if (!id || sideEditor.busy) return;
  const note = sideEditor.notes.find((item) => String(item.id) === id);
  if (!note) return;
  sideAction(async () => {
    if (input.dataset.noteTags)
      await draftRequest(
        `/api/issues/${encodeURIComponent(sideEditor.key)}/notes/${note.id}/metadata`,
        "PATCH",
        {
          version: note.version,
          pinned: Boolean(note.pinned),
          tags: input.value
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
        },
      );
    else {
      const lines = note.body.split("\n"),
        index = Number(input.dataset.checkLine);
      lines[index] = lines[index].replace(
        /\[[ xX]\]/,
        input.checked ? "[x]" : "[ ]",
      );
      await draftRequest(
        `/api/issues/${encodeURIComponent(sideEditor.key)}/notes/${note.id}`,
        "PUT",
        { body: lines.join("\n"), version: note.version },
      );
    }
    await loadQuickNotes(sideEditor.key, jiraQuickViewSerial);
  });
});
$("#quick-notes").addEventListener("click", (event) => {
  const button = event.target.closest(
    "[data-personal-action], [data-restore-note]",
  );
  if (!button || sideEditor.busy) return;
  const row = button.closest("[data-note-id]"),
    note = sideEditor.notes.find(
      (item) => String(item.id) === row.dataset.noteId,
    );
  if (!note) return;
  sideAction(async () => {
    const path = `/api/issues/${encodeURIComponent(sideEditor.key)}/notes/${note.id}`;
    if (button.dataset.personalAction === "pin") {
      await draftRequest(`${path}/metadata`, "PATCH", {
        version: note.version,
        pinned: !note.pinned,
        tags: noteTags(note),
      });
      await loadQuickNotes(sideEditor.key, jiraQuickViewSerial);
    } else if (button.dataset.personalAction === "versions") {
      const data = await draftRequest(`${path}/versions`);
      const area = row.querySelector(".note-versions");
      area.hidden = false;
      area.innerHTML = data.versions
        .map(
          (item) =>
            `<article><small>Version ${item.version} · ${escapeHtml(formatNoteTimestamp(item.saved_at))}</small><pre>${escapeHtml(item.body)}</pre>${item.version !== note.version ? `<button type="button" class="history-button" data-restore-note="${item.version}">Restore text as new version</button>` : ""}</article>`,
        )
        .join("");
    } else {
      const data = await draftRequest(`${path}/versions`),
        previous = data.versions.find(
          (item) => String(item.version) === button.dataset.restoreNote,
        );
      if (!previous) return;
      await draftRequest(path, "PUT", {
        body: previous.body,
        version: note.version,
      });
      await loadQuickNotes(sideEditor.key, jiraQuickViewSerial);
    }
  });
});
createOverviewDisclosure("ticket-health-content", "Ticket Health");
const healthPanel = $("#ticket-health-content").parentElement;
healthPanel.addEventListener("toggle", () => {
  if (healthPanel.open) loadTicketHealth();
});
async function loadTicketHealth() {
  const serial = jiraQuickViewSerial,
    key = sideEditor.key;
  $("#ticket-health-content").textContent = "Checking deterministic rules…";
  try {
    const [health, config] = await Promise.all([
      draftRequest(`/api/issues/${encodeURIComponent(key)}/health`),
      draftRequest("/api/health-rules"),
    ]);
    if (serial !== jiraQuickViewSerial) return;
    $("#ticket-health-content").innerHTML =
      `<strong class="health-state">${escapeHtml(health.status)}</strong><p class="panel-hint">${escapeHtml(health.source)}</p><ul>${health.checks.map((check) => `<li><strong>${escapeHtml(check.name)}</strong>: ${escapeHtml(check.reason)} <small>(${escapeHtml(check.state)})</small></li>`).join("")}</ul><p><strong>Next action:</strong> ${escapeHtml(health.nextAction)}</p><button type="button" class="history-button" id="health-followup">Schedule follow-up</button><details><summary>Workspace rules</summary><form id="health-rule-form" class="panel-form"><label>Stale after days<input id="health-stale" type="number" min="1" max="365" value="${config.rules.staleDays}" required></label><label><input id="health-description" type="checkbox" ${config.rules.description ? "checked" : ""}> Check description</label><label><input id="health-acceptance" type="checkbox" ${config.rules.acceptance ? "checked" : ""}> Check acceptance criteria</label><button type="submit" class="history-button">Save rules</button></form></details>`;
    $("#health-followup").onclick = () => {
      $(".ticket-more-actions").open = true;
      $("#quick-review-menu").open = true;
      $("#quick-review-date").focus();
    };
    $("#health-rule-form").onsubmit = (event) => {
      event.preventDefault();
      sideAction(async () => {
        await draftRequest("/api/health-rules", "PUT", {
          staleDays: Number($("#health-stale").value),
          description: $("#health-description").checked,
          acceptance: $("#health-acceptance").checked,
        });
        await loadTicketHealth();
      });
    };
  } catch (error) {
    if (serial !== jiraQuickViewSerial) return;
    $("#ticket-health-content").textContent = error.message;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.onclick = loadTicketHealth;
    $("#ticket-health-content").append(retry);
  }
}
