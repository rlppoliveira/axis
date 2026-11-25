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
    w.fetch = (url, options) => {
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
    w.eval(readFileSync(path.join(root, "static/app.js"), "utf8"));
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
    const detailsText = $("#jira-quick-overview").textContent;
    await until(
      () => $("#jira-quick-hierarchy .relationship-row"),
      "Relationships did not load",
    );
    assert.match($("#jira-quick-hierarchy").textContent, /Parent/);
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
    for (const label of [
      "Reporter",
      "Project",
      "Issue type",
      "Sprint",
      "Labels",
      "Created",
      "Updated",
    ])
      assert.ok(detailsText.includes(label));
    assert.match(detailsText, /ORBIT/);
    assert.match(detailsText, /Sprint Demo 24/);
    assert.match(detailsText, /Due dateNot set/);
    assert.match(detailsText, /ResolutionUnresolved/);
    w.renderIssueOverview(
      "#jira-quick-overview",
      { ...sample, dueDate: "2026-12-31" },
      true,
    );
    assert.match($("#jira-quick-overview").textContent, /Due date2026-12-31/);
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
    $("#quick-comment-body").value = "Comment from docked panel";
    $("#quick-comment-review").click();
    await until(
      () =>
        $("#quick-action-feedback").textContent.includes("Comment simulated"),
      "Comment did not publish",
    );
    assert.match(
      $("#jira-quick-comments").textContent,
      /Comment from docked panel/,
    );
    w.closeJiraQuickView();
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
