const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const root = path.resolve(__dirname, "..");
const portable = path.resolve(root, "../.tools/python/python.exe");
const python =
  process.env.TRACKER_TEST_PYTHON ||
  (existsSync(portable) ? portable : "python");
async function until(predicate, message) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test(
  "supplied frontend works with Flask and local demo data",
  { timeout: 30000 },
  async (t) => {
    const child = spawn(python, ["-u", "tests/serve_test_app.py"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    t.after(() => child.kill());
    await until(
      () => stdout.includes("http://"),
      `Flask did not start: ${stderr}`,
    );
    const origin = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    let cookie = "";
    let extraIssues = [];
    const failures = [],
      pending = new Set();
    async function request(url, options = {}) {
      const target = new URL(url, origin);
      assert.equal(
        target.origin,
        origin,
        "Frontend must stay on the local server",
      );
      const response = await fetch(target, {
        ...options,
        headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) },
      });
      const session = response.headers.getSetCookie();
      if (session.length)
        cookie = session.map((value) => value.split(";")[0]).join("; ");
      if (!response.ok)
        failures.push(
          `${options.method || "GET"} ${target.pathname}: ${response.status}`,
        );
      if (
        target.pathname === "/api/issues" &&
        response.ok &&
        extraIssues.length
      ) {
        const data = await response.json();
        return new Response(
          JSON.stringify({ ...data, issues: [...data.issues, ...extraIssues] }),
          {
            status: response.status,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return response;
    }
    const html = await (await request("/")).text();
    const errors = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (error) => errors.push(error.message));
    const dom = new JSDOM(html, {
      url: origin,
      runScripts: "outside-only",
      virtualConsole,
    });
    t.after(() => dom.window.close());
    const w = dom.window;
    const panelRequests = [];
    w.fetch = (url, options) => {
      panelRequests.push(String(url));
      const promise = request(url, options);
      pending.add(promise);
      promise.finally(() => pending.delete(promise));
      return promise;
    };
    w.AbortController = AbortController;
    w.confirm = () => true;
    // jsdom does not implement native modal dialog behavior.
    w.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    w.HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const $ = (selector) => w.document.querySelector(selector);
    for (const asset of w.document.querySelectorAll(
      'script[src], link[rel="stylesheet"], img[src]',
    )) {
      const url = asset.getAttribute("src") || asset.getAttribute("href");
      const response = await request(url);
      assert.equal(response.status, 200, `Missing asset ${url}`);
      await response.arrayBuffer();
    }
    w.eval(
      readFileSync(path.join(root, "static/vendor/purify.min.js"), "utf8"),
    );
    w.eval(
      readFileSync(path.join(root, "static/app.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/ticket-panel.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/jira-core.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/personal-workspace.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/docs-activity.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/confluence.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/related-context.js"), "utf8") +
        "\n" +
        readFileSync(path.join(root, "static/intelligence.js"), "utf8"),
    );
    await until(
      () => !$("#refresh-button").disabled,
      "Initial issue loading did not complete",
    );
    assert.equal(
      $("#error-banner").hidden,
      true,
      $("#error-banner").textContent,
    );
    assert.match($("#connection-label").textContent, /Demo/);
    assert.equal($("#setup-banner").hidden, false);
    assert.equal($("#connect-button").hidden, true);
    assert.deepEqual(
      [...w.document.querySelectorAll(".role-switch [data-role]")].map((node) =>
        node.textContent.trim(),
      ),
      ["All", "BA", "Reporter", "Assigned"],
    );
    assert.equal($("#advanced-filters").hidden, true);
    $("#filters-toggle").click();
    assert.equal($("#advanced-filters").hidden, false);
    assert.equal($("#filters-toggle").getAttribute("aria-expanded"), "true");
    assert.ok($("#advanced-filters").contains($("#status-filter")));
    assert.ok($("#advanced-filters").contains($("#sprint-filter")));
    $("#status-filter").dispatchEvent(
      new w.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal($("#advanced-filters").hidden, true);
    assert.equal(w.document.activeElement, $("#filters-toggle"));
    assert.ok(
      $('[data-open="ORBIT-102"]'),
      "Fictional tickets must render without OAuth",
    );

    const baseline = await (await request("/api/issues")).json();
    const sample = baseline.issues[0];
    w.openJiraQuickView("ORBIT-102");
    await until(
      () => !$("#quick-notes").textContent.includes("Loading"),
      "Side panel notes did not load",
    );
    assert.equal(w.document.querySelectorAll("#jira-quick-status").length, 1);
    await until(
      () => $("#jira-quick-feedback").textContent === "",
      "Ticket details did not load",
    );
    assert.equal(w.document.querySelectorAll("[data-quick-tab]").length, 7);
    assert.ok($(".ticket-persistent-header").contains($("#jira-quick-title")));
    assert.ok($(".ticket-persistent-header").contains($(".quick-tabs")));
    assert.equal($('[name="ai-source"][value="notes"]').checked, false);
    assert.equal(
      panelRequests.some((url) =>
        /ORBIT-102\/(notes|history)|section=comments|ai-proposal/.test(url),
      ),
      false,
    );
    await w.loadSelectedPanel("notes");
    $("#quick-note-body").value = "Autosaved private draft";
    $("#quick-note-body").dispatchEvent(new w.Event("input"));
    await until(
      () =>
        $("#personal-draft-status").textContent.includes("draft saved locally"),
      "Autosave failed",
    );
    const autosaved = await (
      await request("/api/issues/ORBIT-102/note-draft")
    ).json();
    assert.equal(autosaved.draft.body, "Autosaved private draft");
    $("#quick-note-body").value = "";
    $("#quick-note-body").dispatchEvent(new w.Event("input"));
    await until(
      () => $("#personal-draft-status").textContent.includes("draft cleared"),
      "Draft clear failed",
    );

    const noteRequestCount = panelRequests.filter((url) =>
      url.endsWith("/ORBIT-102/notes"),
    ).length;
    await w.loadSelectedPanel("notes");
    assert.equal(
      panelRequests.filter((url) => url.endsWith("/ORBIT-102/notes")).length,
      noteRequestCount,
    );
    $("#ticket-panel-resizer").dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    assert.ok(w.document.body.style.getPropertyValue("--ticket-panel-width"));
    assert.match($("#ticket-header-meta").textContent, /Assignee/);
    assert.match($("#ticket-data-mode").textContent, /Demo/);
    assert.equal($(".quick-more-details"), null);
    assert.equal($("#jira-quick-overview").hidden, true);
    await until(
      () => $("#jira-quick-hierarchy .relationship-row"),
      "Relationships did not load",
    );
    assert.match($("#jira-quick-hierarchy").textContent, /Parent/);
    const relatedLink = $("#jira-quick-hierarchy [data-related-ticket]");
    const relatedKey = relatedLink.dataset.relatedTicket;
    relatedLink.click();
    assert.equal($("#jira-quick-key").textContent, relatedKey);
    assert.equal($("#ticket-back").hidden, false);
    $("#ticket-back").click();
    assert.equal($("#jira-quick-key").textContent, "ORBIT-102");
    await until(
      () =>
        $("#jira-quick-feedback").textContent === "" &&
        $("#jira-quick-hierarchy .relationship-row"),
      "Return to original ticket failed",
    );

    const relation = {
      key: "DEMO-1",
      summary: "<script>test</script>",
      url: "https://jira-demo.invalid/browse/DEMO-1",
    };
    w.renderIssueHierarchy("#jira-quick-hierarchy", {
      parent: relation,
      children: [{ ...relation, key: "DEMO-2" }],
    });
    assert.equal(
      $("#jira-quick-hierarchy-title .relationship-count").textContent,
      "2",
    );
    assert.equal(w.document.querySelectorAll(".relationship-row").length, 2);
    assert.equal($("#jira-quick-hierarchy script"), null);
    assert.match($("#jira-quick-hierarchy").textContent, /Child/);
    w.renderIssueHierarchy("#jira-quick-hierarchy", { children: [] });
    assert.equal(
      $("#jira-quick-hierarchy-title .relationship-count").textContent,
      "0",
    );
    assert.match($("#jira-quick-hierarchy").textContent, /No relationships/);
    assert.equal($(".activity-filters #activity-refresh"), null);
    assert.ok($(".activity-toolbar #activity-refresh"));
    w.renderIssueOverview(
      "#jira-quick-overview",
      { ...sample, dueDate: "2026-12-31" },
      true,
    );
    assert.equal($(".quick-more-details"), null);
    assert.equal($("#jira-quick-overview").hidden, true);
    $('[data-quick-tab="activity"]').click();
    assert.equal($('[data-quick-panel="activity"]').hidden, false);
    $('[data-quick-tab="notes"]').click();
    $("#quick-note-body").value = "Side panel private note";
    $("#quick-note-form").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () => !$("#quick-note-save").disabled,
      "Side panel note did not save",
    );
    assert.match($("#quick-notes").textContent, /Side panel private note/);
    $("#personal-note-search").value = "nonexistent-123";
    $("#personal-note-search").dispatchEvent(new w.Event("input"));
    assert.match($("#quick-notes").textContent, /No matching private notes/);
    $("#personal-note-search").value = "";
    $("#personal-note-search").dispatchEvent(new w.Event("input"));
    $('#quick-notes [data-personal-action="pin"]').click();
    await until(
      () => $("#quick-notes").textContent.includes("Pinned"),
      "Note was not pinned",
    );

    $('#quick-notes [data-note-action="edit"]').click();
    $("#quick-notes textarea").value = "Updated private note";
    $('#quick-notes [data-note-action="save"]').click();
    await until(
      () => $("#quick-notes").textContent.includes("Updated private note"),
      "Note edit did not save",
    );
    $('#quick-notes [data-note-action="remove"]').click();
    await until(
      () => !$("#quick-notes").textContent.includes("Updated private note"),
      "Note was not removed",
    );
    $("#quick-review-date").value = "2026-12-15";
    $("#quick-review-date").dispatchEvent(new w.Event("change"));
    await until(
      () => !$("#quick-review-date").disabled,
      "Review date did not save",
    );
    assert.match($("#quick-action-feedback").textContent, /scheduled locally/);
    $("#quick-expand").click();
    assert.equal($("#quick-expand").getAttribute("aria-pressed"), "true");
    $("#quick-expand").click();
    w.closeJiraQuickView();
    w.openJiraQuickView("ORBIT-103");
    $("#quick-inline-edit").click();
    await until(
      () =>
        $('[data-edit-field="summary"]') && !$("#quick-edit-review").disabled,
      "Editable fields did not load",
    );
    const summaryInput = $('[data-edit-field="summary"]');
    summaryInput.value = "Edited from docked panel";
    summaryInput.dispatchEvent(new w.Event("input", { bubbles: true }));
    $("#quick-edit-form").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () => !$("#quick-edit-preview").hidden,
      "Field review did not appear",
    );
    $("#quick-edit-confirm").checked = true;
    $("#quick-edit-confirm").dispatchEvent(new w.Event("change"));
    $("#quick-edit-save").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Field changes saved"),
      "Field changes did not save",
    );
    assert.equal(
      $("#jira-quick-title").textContent,
      "Edited from docked panel",
    );
    assert.equal(
      $("#quick-transition").parentElement.className,
      "quick-status-inline",
    );
    $("#quick-transition").value = "2";
    $("#quick-transition").dispatchEvent(new w.Event("change"));
    await until(
      () => !$("#quick-transition-preview").hidden,
      "Status review did not appear",
    );
    $("#quick-transition-confirm").checked = true;
    $("#quick-transition-confirm").dispatchEvent(new w.Event("change"));
    $("#quick-transition-save").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Status simulated"),
      "Status transition did not save",
    );
    assert.equal($("#jira-quick-status").textContent, "Groomed");
    $('[data-quick-tab="notes"]').click();
    await w.loadSelectedPanel("comments");
    $("#comment-search").value = "no-matching-comment-987";
    $("#comment-search").dispatchEvent(new w.Event("input"));
    assert.match($("#jira-quick-comments").textContent, /No matching comments/);
    $("#comment-search").value = "";
    $("#comment-search").dispatchEvent(new w.Event("input"));

    w.switchQuickTab("comments");
    $("#quick-comment-body").value = "Comment from docked panel";
    $("#panel-save-comment-draft").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Draft saved locally"),
      "Local comment draft was not saved",
    );
    assert.match(
      $("#panel-comment-drafts").textContent,
      /Comment from docked panel/,
    );

    $("#quick-comment-review").click();
    await until(
      () => !$("#quick-comment-preview").hidden,
      "Comment review did not appear",
    );
    assert.equal($("#quick-comment-publish").disabled, true);
    $("#quick-comment-confirm").checked = true;
    $("#quick-comment-confirm").dispatchEvent(new w.Event("change"));
    $("#quick-comment-publish").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Comment simulated"),
      "Comment did not publish",
    );
    assert.match(
      $("#jira-quick-comments").textContent,
      /Comment from docked panel/,
    );
    const proposedRelation = await w.draftRequest(
      "/api/issues/ORBIT-103/context",
      "POST",
      {
        kind: "Email",
        title: "Shared email for UI",
        url: "https://example.com/mail/ui",
        state: "suggested",
      },
    );
    const proposedId = proposedRelation.items.find(
      (item) => item.title === "Shared email for UI",
    ).id;
    await w.loadSelectedPanel("related");
    assert.match($("#related-list").textContent, /Related Emails/);
    $(
      `[data-context-id="${proposedId}"] [data-relation-decision="confirmed"]`,
    ).click();
    await until(
      () => !$(`[data-context-id="${proposedId}"] [data-relation-decision]`),
      "Relationship was not accepted",
    );
    $("#related-search").value = "unmatched-query-456";
    $("#related-search").dispatchEvent(new w.Event("input"));
    assert.doesNotMatch($("#related-list").textContent, /Shared email for UI/);
    $("#related-search").value = "";
    $("#related-search").dispatchEvent(new w.Event("input"));
    await w.loadContextIntegrations();
    assert.match($("#integration-state-list").textContent, /Unavailable/);
    const blockedRelation = await w.draftRequest(
      "/api/issues/ORBIT-103/context",
      "POST",
      { kind: "Decision", title: "Unconfirmed decision", state: "suggested" },
    );
    const privateReferenceNote = await w.draftRequest(
      "/api/issues/ORBIT-103/notes",
      "POST",
      { body: "Never include this private note automatically" },
    );
    await w.draftRequest("/api/issues/ORBIT-103/context", "POST", {
      noteId: privateReferenceNote.note.id,
    });
    const beforeAI = panelRequests.filter((url) =>
      url.endsWith("/ai-proposal"),
    ).length;
    await w.loadSelectedPanel("ai");
    assert.match(
      $("#ticket-briefing").textContent,
      /Review acceptance criteria/,
    );
    assert.equal($("#ai-advanced").open, false);
    assert.equal(
      panelRequests.filter((url) => url.endsWith("/ai-proposal")).length,
      beforeAI,
    );
    for (const input of w.document.querySelectorAll('[name="ai-source"]'))
      input.checked =
        input.value === "description" || input.value === "related";
    $("#ticket-ai-action").value = "Draft Jira Comment";
    $("#ai-preview").click();
    await until(
      () => !$("#ai-context-preview").hidden,
      "Context preview missing",
    );
    assert.doesNotMatch(
      $("#ai-context-preview").textContent,
      /Never include this private note|Unconfirmed decision/,
    );
    assert.equal(
      panelRequests.filter((url) => url.endsWith("/ai-proposal")).length,
      beforeAI,
    );
    $("#ticket-ai-form").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () =>
        !$("#ticket-ai-result").hidden &&
        $("#quick-action-feedback").textContent.includes("saved for review"),
      "AI generation failed",
    );
    assert.match($("#ai-reason").textContent, /human review/);
    assert.match($("#ai-sources").textContent, /description/);
    assert.equal($("#ai-prepare").disabled, true);
    $("#ai-approval").checked = true;
    $("#ai-approval").dispatchEvent(new w.Event("change"));
    $("#ai-approve").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Proposal approved"),
      "AI approval failed",
    );
    $("#ticket-ai-text").value += " Check acceptance criteria.";
    $("#ticket-ai-text").dispatchEvent(new w.Event("input"));
    assert.equal(
      $("#ai-prepare").disabled,
      true,
      "Editing must invalidate approval",
    );
    $("#ai-save").click();
    await until(
      () => $("#quick-action-feedback").textContent.includes("Proposal draft"),
      "AI edit not saved",
    );
    $("#ai-approval").checked = true;
    $("#ai-approval").dispatchEvent(new w.Event("change"));
    $("#ai-approve").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Proposal approved"),
      "AI edited approval failed",
    );
    $("#ai-prepare").click();
    await until(
      () => !$("#ai-publication-review").hidden,
      "AI final publication review missing",
    );
    assert.equal($("#ai-publish").disabled, true);
    assert.match($("#ai-publication-description").textContent, /ORBIT-103/);
    $("#ai-publish-confirm").checked = true;
    $("#ai-publish-confirm").dispatchEvent(new w.Event("change"));
    $("#ai-publish").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes(
          "Approved comment simulated",
        ),
      "AI approved publication failed",
    );
    assert.match($("#ai-proposal-meta").textContent, /published/);
    assert.equal($("#ai-prepare").disabled, true);
    const publishedAI = await w.draftRequest("/api/issues/ORBIT-103/comments");
    assert.match(JSON.stringify(publishedAI), /Check acceptance criteria/);
    for (const action of ["Improve Description", "Status change"]) {
      $("#ticket-ai-action").value = action;
      $("#ticket-ai-form").dispatchEvent(
        new w.Event("submit", { bubbles: true, cancelable: true }),
      );
      await until(
        () =>
          $("#quick-action-feedback").textContent.includes("saved for review"),
        "Handoff proposal missing",
      );
      $("#ai-approval").checked = true;
      $("#ai-approval").dispatchEvent(new w.Event("change"));
      $("#ai-approve").click();
      await until(
        () =>
          $("#quick-action-feedback").textContent.includes("Proposal approved"),
        "Handoff approval missing",
      );
      $("#ai-prepare").click();
      if (action === "Improve Description") {
        await until(
          () =>
            $("#quick-action-feedback").textContent.includes(
              "Description prepared",
            ),
          "Description handoff failed",
        );
        assert.match(
          $('[data-edit-field="description"]').value,
          /Review the ticket scope/,
        );
        $("#quick-edit-form").dispatchEvent(
          new w.Event("submit", { bubbles: true, cancelable: true }),
        );
        await until(
          () => !$("#quick-edit-preview").hidden,
          "Description review missing",
        );
        $("#quick-edit-confirm").checked = true;
        $("#quick-edit-confirm").dispatchEvent(new w.Event("change"));
        $("#quick-edit-save").click();
        await until(
          () =>
            $("#quick-action-feedback").textContent.includes(
              "Field changes saved",
            ),
          "Description apply failed",
        );
      } else {
        await until(
          () => !$("#quick-transition-preview").hidden,
          "Status handoff review missing",
        );
        assert.equal($("#quick-transition-save").disabled, true);
        $("#quick-transition-confirm").checked = true;
        $("#quick-transition-confirm").dispatchEvent(new w.Event("change"));
        $("#quick-transition-save").click();
        await until(
          () =>
            $("#quick-action-feedback").textContent.includes(
              "Status simulated",
            ),
          "Status apply failed",
        );
      }
    }
    $("#ticket-ai-text").value = "";
    await w.loadSelectedPanel("related");
    $('[data-knowledge-import="next"]').click();
    await until(
      () => $("#knowledge-feedback").textContent.includes("issues checked"),
      "Jira history import did not finish",
    );
    $("#knowledge-search").elements.objective.value = "exportação";
    $("#knowledge-search").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () => $("#knowledge-results").textContent.includes("ORBIT-105"),
      "Discovery did not surface a matching historical Jira",
    );
    await w.draftRequest("/api/issues/ORBIT-103/context", "POST", {
      kind: "Word document",
      title: "UI documentation reference",
      url: "https://example.com/spec",
    });
    await w.loadSelectedPanel("documentation");
    assert.match(
      $("#ticket-documentation-list").textContent,
      /UI documentation reference/,
    );
    const { csrfToken } = await (await request("/api/config")).json();
    const fixture = await (await request("/__test/guide.docx")).blob();
    const upload = new FormData();
    upload.append("document", fixture, "guide.docx");
    const analysis = await request("/api/issues/ORBIT-103/documents/impact", {
      method: "POST",
      headers: { "X-CSRF-Token": csrfToken },
      body: upload,
    });
    assert.equal(analysis.status, 201);
    await w.loadTicketDocuments();
    $("[data-prepare-documentation]").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () => $("[data-doc-review-proposal]"),
      "Prepared documentation proposal missing",
    );
    $("[data-doc-review-proposal]").click();
    assert.ok($("#ticket-doc-review-editor").contains($("#ticket-ai-result")));
    $("#ai-approval").checked = true;
    $("#ai-approval").dispatchEvent(new w.Event("change"));
    $("#ai-approve").click();
    await until(
      () =>
        !$("#ai-prepare").disabled &&
        $("#quick-action-feedback").textContent.includes("Proposal approved"),
      "Documentation approval was not prepared",
    );
    $("#ai-prepare").click();
    await until(
      () =>
        $("[data-word-review-form]")?.elements.text.value ===
        "Review the ticket scope with the team.",
      "Approved proposal did not reach the Word review",
    );
    $("[data-word-review-form]").elements.text.value = "";
    const docForm = $("[data-doc-review]");
    docForm.elements.status.value = "Draft";
    docForm.elements.version.value = "0.1";
    docForm.dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes(
          "Review metadata saved",
        ),
      "Document review did not save",
    );
    $("#confluence-workflow").open = true;
    $("#confluence-workflow").dispatchEvent(new w.Event("toggle"));
    await until(
      () => !$("[data-cf-load]").hidden,
      "Confluence demo did not load",
    );
    const submitConfluence = (selector) =>
      $(selector).dispatchEvent(
        new w.Event("submit", { bubbles: true, cancelable: true }),
      );
    submitConfluence("[data-cf-load]");
    await until(
      () => $("[data-cf-propose]"),
      "Confluence page outline missing",
    );
    $("[data-cf-propose]").elements.text.value =
      "Keep the approval reason with the request.";
    submitConfluence("[data-cf-propose]");
    await until(
      () => $('[data-cf-decision="approve"]'),
      "Confluence approval form missing",
    );
    $('[data-cf-decision="approve"]').elements.confirm.checked = true;
    submitConfluence('[data-cf-decision="approve"]');
    await until(
      () => $('[data-cf-decision="publish"]'),
      "Confluence publish confirmation missing",
    );
    $('[data-cf-decision="publish"]').elements.confirm.checked = true;
    submitConfluence('[data-cf-decision="publish"]');
    await until(
      () =>
        $("[data-cf-review]").textContent.includes(
          "Published as demo page version 2",
        ),
      "Confluence demo draft was not published",
    );
    await w.loadSelectedPanel("activity");
    assert.match(
      $("#ticket-activity-timeline").textContent,
      /Documentation metadata updated/,
    );
    $("#activity-source").value = "Jira";
    $("#activity-source").dispatchEvent(new w.Event("input"));
    assert.doesNotMatch(
      $("#ticket-activity-timeline").textContent,
      /Documentation metadata updated/,
    );
    w.closeJiraQuickView();
    const ideas = $("#workspace-discovery form");
    ideas.elements.project.value = "ORBIT";
    ideas.elements.objective.value = "exportação";
    ideas.dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await until(
      () => $("#workspace-discovery-results").textContent.includes("ORBIT-105"),
      "Workspace discovery should work without an open ticket",
    );
    extraIssues = [
      {
        ...sample,
        key: "FUTURE-1",
        status: 'Awaiting <vendor> "review"',
        statusCategory: "custom",
        isAssignee: true,
      },
      {
        ...sample,
        key: "FUTURE-2",
        status: null,
        statusCategory: "",
        isAssignee: true,
      },
      {
        ...sample,
        key: "FUTURE-3",
        status: "In QA Testing",
        isBA: false,
        baTestingWarning: false,
        isAssignee: true,
      },
      {
        ...sample,
        key: "FUTURE-4",
        status: "In UAT Testing",
        isBA: false,
        baTestingWarning: false,
        isAssignee: true,
      },
      {
        ...sample,
        key: "FUTURE-5",
        status: "Ready for PROD",
        isAssignee: true,
      },
      {
        ...sample,
        key: "FUTURE-6",
        status: "Canceled",
        statusCategory: "done",
        isAssignee: true,
      },
    ];
    await w.loadIssues();
    const allKeys = [...w.document.querySelectorAll("[data-open]")]
      .map((node) => node.dataset.open)
      .sort();
    const quickCovered = [];
    for (const group of ["open", "progress", "testing", "ready", "closed"]) {
      $(`[data-filter="${group}"]`).click();
      const rows = [...w.document.querySelectorAll("[data-open]")];
      assert.equal(
        rows.length,
        Number($(`#${group}-filter-count`).textContent),
      );
      quickCovered.push(...rows.map((node) => node.dataset.open));
      assert.equal(
        $(`[data-filter="${group}"]`).getAttribute("aria-pressed"),
        "true",
      );
    }
    assert.deepEqual(
      quickCovered.sort(),
      allKeys,
      "Quick filters must cover all tickets exactly once",
    );
    $('[data-filter="testing"]').click();
    assert.ok(
      $('[data-open="FUTURE-3"]'),
      "Quick Testing must include tickets without the BA role",
    );
    $('[data-filter="ready"]').click();
    assert.ok($('[data-open="NOVA-201"]'), "Ready must include UAT");
    $('[data-filter="progress"]').click();
    assert.ok(
      $('[data-open="NOVA-202"]'),
      "Blocked tickets must remain covered",
    );
    const statuses = [...$("#status-filter").options].filter(
      (option) => option.value,
    );
    const covered = [];
    for (const option of statuses) {
      $("#status-filter").value = option.value;
      $("#status-filter").dispatchEvent(new w.Event("change"));
      const rows = [...w.document.querySelectorAll("[data-open]")];
      assert.equal(
        rows.length,
        Number(option.textContent.match(/\((\d+)\)$/)[1]),
      );
      covered.push(...rows.map((node) => node.dataset.open));
    }
    assert.deepEqual(
      covered.sort(),
      allKeys,
      "Each loaded ticket must belong to exactly one status filter",
    );
    assert.ok(
      statuses.some(
        (option) => option.value === JSON.stringify("Blocked /On Hold"),
      ),
    );
    assert.ok(
      statuses.some(
        (option) => option.value === JSON.stringify("Ready for UAT"),
      ),
    );
    assert.ok(statuses.some((option) => option.value === JSON.stringify("")));
    assert.equal(
      $("#status-filter").querySelector("vendor"),
      null,
      "Custom names must be escaped",
    );
    $("#status-filter").value = JSON.stringify("In QA Testing");
    $("#status-filter").dispatchEvent(new w.Event("change"));
    assert.ok(
      $('[data-open="FUTURE-3"]'),
      "Testing tickets must not depend on the BA role",
    );
    $("#search-input").value = "does-not-exist";
    $("#search-input").dispatchEvent(new w.Event("input", { bubbles: true }));
    assert.equal($("#status-filter").value, JSON.stringify("In QA Testing"));
    assert.match($("#status-filter").selectedOptions[0].textContent, /\(0\)$/);
    assert.equal(w.document.querySelectorAll("[data-open]").length, 0);
    $("#search-input").value = "";
    $("#search-input").dispatchEvent(new w.Event("input", { bubbles: true }));
    extraIssues = [];
    await w.loadIssues();
    $('[data-filter="all"]').click();
    assert.equal($("#status-filter").value, "");
    assert.equal(
      w.document.querySelectorAll("[data-open]").length,
      baseline.issues.length,
    );
    assert.ok(
      [...$("#sprint-filter").options].some(
        (option) => option.value === "jira:24",
      ),
    );

    $("#search-input").value = "ORBIT-102";
    $("#search-input").dispatchEvent(new w.Event("input", { bubbles: true }));
    assert.equal(w.document.querySelectorAll("[data-open]").length, 1);
    $('[data-open="ORBIT-102"]').click();
    assert.equal($("#jira-quick-view").hidden, false);
    assert.equal($('[data-quick-panel="notes"]').hidden, false);
    assert.equal($("#ticket-dialog").open, false);
    w.closeJiraQuickView();
    // Retain regression coverage of the legacy tracking and draft helpers.
    w.openTicket("ORBIT-102");
    await until(
      () =>
        $("#note-feedback").textContent === "" &&
        !$("#note-journal").textContent.includes("Loading"),
      "Ticket notes did not load",
    );
    $("#next-step-input").value = "Check the local demo";
    await w.saveTracking();
    assert.match($("#save-feedback").textContent, /saved/);
    await w.toggleWatch("ORBIT-102");
    $("#notes-input").value = "Integration test note";
    await w.saveJournalNote();
    await until(
      () => $("#note-journal").textContent.includes("Integration test note"),
      `Saved note not displayed: ${$("#note-feedback").textContent}`,
    );

    w.switchDetailTab("drafts");
    await until(() => !$("#draft-status").disabled, "Statuses did not load");
    $("#draft-body").value = "Fictional integration comment";
    await w.saveCommentDraft();
    const drafts = await (await request("/api/issues/ORBIT-102/drafts")).json();
    w.loadDraftEditor(drafts.drafts[0]);
    await w.reviewCommentDraft();
    assert.match($("#publish-confirmation-label").textContent, /simulating/);
    $("#publish-confirmed").checked = true;
    await w.publishCommentDraft();
    assert.match($("#draft-receipt").textContent, /simulated comment/);
    $("#draft-receipt").click();
    await until(
      () =>
        $("#jira-comments").textContent.includes(
          "Fictional integration comment",
        ),
      "Simulated comment not displayed",
    );
    assert.equal($("#jira-panel").hidden, false);

    w.switchDetailTab("drafts");
    w.loadDraftEditor(null);
    $("#draft-title").value = "Complete demo ticket";
    $("#draft-status").value = "Done";
    $("#draft-status").dispatchEvent(new w.Event("change"));
    await w.saveCommentDraft();
    const statusDrafts = await (
      await request("/api/issues/ORBIT-102/drafts")
    ).json();
    w.loadDraftEditor(
      statusDrafts.drafts.find(
        (draft) => draft.title === "Complete demo ticket",
      ),
    );
    await w.reviewDraftStatus();
    assert.match($("#status-confirmation-label").textContent, /local demo/);
    $("#status-confirmed").checked = true;
    await w.applyDraftStatus();
    assert.match($("#draft-status-feedback").textContent, /simulated locally/);
    assert.equal($("#ticket-status").textContent, "Done");

    await w.openWorkspaceSettings();
    assert.ok(
      $("[data-workspace-row]"),
      "Workspace project settings must load",
    );
    await w.saveWorkspaceSettings();
    const safe = w.jiraRichHtml(
      null,
      '<script>alert(1)</script><p onclick="alert(1)">Safe</p><a href="javascript:alert(1)">bad</a><img src="https://external.invalid/a">',
      "ORBIT-102",
    );
    assert.doesNotMatch(safe, /<script|onclick|javascript:|<img/);
    const image = w.jiraRichHtml(
      null,
      '<img src="/secure/attachment/123/image.png">',
      "ORBIT-102",
      [{ id: "123", mimeType: "image/png", filename: "image.png" }],
    );
    assert.match(image, /\/api\/issues\/ORBIT-102\/images\/123/);
    assert.equal(w.jiraText({ type: "hardBreak" }), "\n");
    assert.match(
      w.hierarchyItem(
        {
          key: "ORBIT-101",
          url: "https://jira-demo.invalid/browse/ORBIT-101",
          status: "Open",
        },
        "Parent",
      ),
      /href="https:\/\/jira-demo.invalid\/browse\/ORBIT-101"/,
    );
    await until(
      () => pending.size === 0 && !$("#refresh-button").disabled,
      "Requests did not settle",
    );
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
  },
);
