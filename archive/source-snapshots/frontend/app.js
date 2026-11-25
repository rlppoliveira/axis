const state = { issues: [], documentationItems: [], documentationDrafts: [], filter: 'all', role: 'all', search: '', selectedKey: null, wordPreviewIssueKey: null, wordPreviewSerial: 0, wordChangeMode: 'insert', wordHeadings: [], scope: 'mine', accountId: '', personName: '', loadVersion: 0, jiraStatuses: [], jiraStatusesLoaded: false, csrfToken: '' };
const staleAfterDays = 7;
const recentChangeDays = 4;
const sprintFilterState = { selected: '', selectedName: '' };
const documentationState = { selected: new Set(), view: 'all', selecting: false, busy: false, markTarget: '', markItems: [] };
const wordBatchState = { items: [], changes: new Map(), switching: false, baseDraftId: '' };
const $ = (selector) => document.querySelector(selector);
const workspaceSettingsState = { version: 0, projects: [], availableProjects: [], serial: 0 };
let peopleSearchTimer = null;
let peopleSearchController = null;
let peopleSearchVersion = 0;
let jiraQuickViewSerial = 0;
let jiraQuickViewReturnFocus = null;
let issueLoadController = null;
const detailState = { serial: 0, drafts: [], draftId: null, draftVersion: null, savedTitle: 'Update', savedBody: '', review: null, busy: false, jiraLoaded: false,
notes: [], notesLoaded: false, noteId: null, noteVersion: null, savedNoteBody: '', noteBusy: false, sourceNoteId: null, sourceNoteVersion: null,
trackingBusy: false, trackingQueued: false, transitions: [], transitionsLoaded: false,
targetTransitionId: null, targetStatus: null, savedTargetTransitionId: null, savedTargetStatus: null,
statusReview: null, statusBusy: false, draftHistory: [], historyDraftId: null, localHistory: [] };
function renderWorkspaceSettings() {
$('#workspace-settings-rows').innerHTML = workspaceSettingsState.projects.length ? workspaceSettingsState.projects.map((project, index) => {
const discovered = workspaceSettingsState.availableProjects.find((item) => item.key === project.key);
return `<div class="workspace-project-row" data-workspace-row="${index}" role="listitem">
<div class="workspace-project-identity"><strong>${escapeHtml(project.key)}</strong>${discovered && discovered.name !== project.key ? `<span>${escapeHtml(discovered.name)}</span>` : ''}<input type="hidden" data-project-key value="${escapeHtml(project.key)}"></div>
<select class="text-input workspace-visibility" data-project-mode aria-label="Ticket visibility for ${escapeHtml(project.key)}">${[['mine', 'Only mine'], ['everyone', 'Everyone'], ['excluded', 'Excluded']].map(([value, label]) => `<option value="${value}"${project.mode === value ? ' selected' : ''}>${label}</option>`).join('')}</select>
<button class="icon-button workspace-remove" type="button" data-remove-workspace="${index}" title="Remove ${escapeHtml(project.key)}" aria-label="Remove project ${escapeHtml(project.key)}">×</button>
<div class="workspace-role-options"${project.mode !== 'mine' ? ' hidden' : ''} role="group" aria-label="My roles in ${escapeHtml(project.key)}">${[['assignee', 'Assignee'], ['ba', 'BA'], ['reporter', 'Reporter']].map(([role, label]) => `<label><input type="checkbox" data-project-role="${role}"${project.roles.includes(role) ? ' checked' : ''}${project.mode !== 'mine' ? ' disabled' : ''}>${label}</label>`).join('')}</div>
</div>`;
}).join('') : '<p class="workspace-empty">No projects selected.</p>';
const selected = new Set(workspaceSettingsState.projects.map((project) => project.key));
$('#workspace-project-options').innerHTML = workspaceSettingsState.availableProjects.filter((project) => !selected.has(project.key))
.map((project) => `<option value="${escapeHtml(project.key)}">${escapeHtml(project.name)}</option>`).join('');
}
function collectWorkspaceSettings() {
return [...document.querySelectorAll('[data-workspace-row]')].map((row) => ({
key: row.querySelector('[data-project-key]').value.trim().toUpperCase(),
mode: row.querySelector('[data-project-mode]').value,
roles: [...row.querySelectorAll('[data-project-role]:checked')].map((input) => input.dataset.projectRole),
}));
}
async function openWorkspaceSettings() {
const serial = ++workspaceSettingsState.serial;
$('#workspace-settings-dialog').showModal();
$('#workspace-settings-save').disabled = true;
$('#workspace-settings-add').disabled = true;
$('#workspace-settings-rows').innerHTML = '';
$('#workspace-project-picker').value = '';
$('#workspace-project-options').innerHTML = '';
$('#workspace-discovery-feedback').textContent = 'Discovering accessible projects…';
$('#workspace-settings-feedback').textContent = 'Loading workspace settings…';
try {
const response = await fetch('/api/workspace-settings');
const data = await response.json();
if (serial !== workspaceSettingsState.serial) return;
if (!response.ok) throw new Error(data.error || 'Could not load workspace settings.');
workspaceSettingsState.version = data.version;
workspaceSettingsState.projects = data.projects;
renderWorkspaceSettings();
$('#workspace-settings-feedback').textContent = '';
$('#workspace-settings-save').disabled = false;
$('#workspace-settings-add').disabled = false;
await discoverWorkspaceProjects(serial);
} catch (error) {
if (serial !== workspaceSettingsState.serial) return;
$('#workspace-settings-feedback').textContent = error.message;
$('#workspace-discovery-feedback').textContent = '';
}
}
async function discoverWorkspaceProjects(serial = workspaceSettingsState.serial) {
try {
const response = await fetch('/api/workspace-projects');
const data = await response.json();
if (serial !== workspaceSettingsState.serial) return;
if (!response.ok) throw new Error(data.error || 'Could not discover projects.');
workspaceSettingsState.projects = collectWorkspaceSettings();
workspaceSettingsState.availableProjects = data.projects;
renderWorkspaceSettings();
$('#workspace-discovery-feedback').textContent = `${data.projects.length} accessible projects`;
} catch (error) {
if (serial !== workspaceSettingsState.serial) return;
$('#workspace-discovery-feedback').textContent = `${error.message} Enter a project key instead.`;
}
}
function addWorkspaceProject() {
const key = $('#workspace-project-picker').value.trim().toUpperCase();
const projects = collectWorkspaceSettings();
if (!/^[A-Z][A-Z0-9_]{0,99}$/.test(key)) {
$('#workspace-settings-feedback').textContent = 'Choose a project or enter a valid Jira project key.';
return;
}
if (projects.some((project) => project.key === key)) {
$('#workspace-settings-feedback').textContent = 'This project is already selected.';
return;
}
workspaceSettingsState.projects = [...projects, { key, mode: 'mine', roles: ['assignee', 'ba', 'reporter'] }];
$('#workspace-project-picker').value = '';
$('#workspace-settings-feedback').textContent = '';
renderWorkspaceSettings();
$('#workspace-project-picker').focus();
}
async function saveWorkspaceSettings() {
const projects = collectWorkspaceSettings();
$('#workspace-settings-save').disabled = true;
$('#workspace-settings-feedback').textContent = 'Saving…';
try {
const response = await fetch('/api/workspace-settings', {
method: 'PUT',
headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrfToken },
body: JSON.stringify({ projects, version: workspaceSettingsState.version }),
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not save workspace settings.');
workspaceSettingsState.version = data.version;
workspaceSettingsState.projects = data.projects;
$('#workspace-settings-dialog').close();
await selectPerson('', '');
} catch (error) {
$('#workspace-settings-feedback').textContent = error.message;
} finally {
$('#workspace-settings-save').disabled = false;
}
}
function escapeHtml(value) {
return String(value ?? '').replace(/[&<>"']/g, (character) => ({
'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);
}
function parseDate(value) {
if (!value) return null;
const parsed = new Date(value);
return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function daysSince(value) {
const parsed = parseDate(value);
if (!parsed) return 0;
return Math.max(0, Math.floor((Date.now() - parsed.getTime()) / 86400000));
}
function formatDate(value) {
const parsed = parseDate(value);
if (!parsed) return '—';
return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(parsed);
}
function relativeDate(value) {
if (!parseDate(value)) return 'Unknown';
const days = daysSince(value);
if (days === 0) return 'Today';
if (days === 1) return 'Yesterday';
return `${days} days ago`;
}
function ticketStage(issue) {
if (/^(done|closed|resolved|complete|completed|canceled|cancelled)$/i.test(issue.status.trim())
|| issue.statusCategory === 'done') return 'closed';
if (issue.statusCategory === 'indeterminate') return 'progress';
if (issue.statusCategory === 'new') return 'open';
return /progress|review|testing|development/i.test(issue.status) ? 'progress' : 'open';
}
function isDone(issue) {
return ticketStage(issue) === 'closed';
}
function isInDevelopment(issue) {
return String(issue.status || '').trim().toLowerCase() === 'in development';
}
function isReadyForProd(issue) {
return String(issue.status || '').trim().toLowerCase() === 'ready for prod';
}
function isDocumentationExcluded(issue) {
const status = String(issue.status || '').trim().toLowerCase();
return ['blocked /on hold', 'canceled', 'cancelled'].includes(status) || issue.isSubtask === true
|| /^(sub-task|subtask|sub task)$/i.test(issue.issueType || '');
}
function isDocumentationCandidate(issue) {
return !isDocumentationExcluded(issue) && Array.isArray(issue.labels)
&& issue.labels.some((label) => String(label).trim().toLowerCase() === 'documentation');
}
function statusClass(issue) {
if (/cancelled|canceled/i.test(issue.status)) return 'canceled';
if (/blocked|on hold/i.test(issue.status)) return 'blocked';
if (isDone(issue)) return 'done';
if (ticketStage(issue) === 'progress') return 'progress';
return '';
}
function isDue(issue) {
if (!issue.followUpDate) return false;
return issue.followUpDate <= new Date().toISOString().slice(0, 10);
}
function ticketSprintLabels(issue) {
return Array.isArray(issue.labels) ? issue.labels.filter((label) =>
typeof label === 'string' && /^sprint[\s_-]\d+(?:[\s_-].+)?$/i.test(label.trim())) : [];
}
function ticketSprints(issue) {
return Array.isArray(issue.sprints) ? issue.sprints.filter((sprint) => sprint && /^\d+$/.test(String(sprint.id))) : [];
}
function matchesSprintFilter(issue) {
if (!sprintFilterState.selected) return true;
const sprints = ticketSprints(issue);
if (sprintFilterState.selected.startsWith('jira:')) {
return sprints.some((sprint) => String(sprint.id) === sprintFilterState.selected.slice(5));
}
const labels = ticketSprintLabels(issue);
return sprintFilterState.selected === '__none__' ? (Array.isArray(issue.sprints) ? sprints.length === 0 : labels.length === 0)
: labels.some((label) => label.trim().toLowerCase() === sprintFilterState.selected);
}
function renderSprintOptions() {
const groups = new Map();
const groupFor = (name, issueKey = '') => {
if (/^clarity\b/i.test(name)) return 'Clarity';
if (/^oms\b/i.test(name)) return 'OMS';
const project = issueKey.split('-')[0];
return project === 'PHOENIX' ? 'Clarity' : project || 'Selected sprint';
};
const ensureGroup = (name) => {
if (!groups.has(name)) groups.set(name, { sprints: new Map(), labels: new Map() });
return groups.get(name);
};
for (const issue of state.issues) {
const sprints = ticketSprints(issue);
for (const sprint of sprints) {
const name = sprint.name || `Sprint ${sprint.id}`;
ensureGroup(groupFor(name, issue.key)).sprints.set(`jira:${sprint.id}`, name);
}
if (!sprints.length) {
for (const label of ticketSprintLabels(issue)) {
ensureGroup(groupFor(label, issue.key)).labels.set(label.trim().toLowerCase(), `${label.trim()} (label)`);
}
}
}
if (sprintFilterState.selected && sprintFilterState.selected !== '__none__'
&& ![...groups.values()].some((group) => group.sprints.has(sprintFilterState.selected) || group.labels.has(sprintFilterState.selected))) {
const name = sprintFilterState.selectedName || sprintFilterState.selected;
ensureGroup(groupFor(name)).sprints.set(sprintFilterState.selected, name);
}
const seen = new Set();
const groupedOptions = [...groups.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([name, group]) => {
const entries = group.sprints.size ? group.sprints : group.labels;
if (group.labels.has(sprintFilterState.selected) && !entries.has(sprintFilterState.selected)) {
entries.set(sprintFilterState.selected, group.labels.get(sprintFilterState.selected));
}
const options = [...entries.entries()].sort((first, second) => {
const firstNumber = Number(first[1].match(/sprint[\s_-](\d+)/i)?.[1] || 0);
const secondNumber = Number(second[1].match(/sprint[\s_-](\d+)/i)?.[1] || 0);
return secondNumber - firstNumber || second[1].localeCompare(first[1], undefined, { numeric: true });
}).slice(0, 4);
if (entries.has(sprintFilterState.selected) && !options.some(([value]) => value === sprintFilterState.selected)) {
options.push([sprintFilterState.selected, entries.get(sprintFilterState.selected)]);
}
const unique = options.filter(([value]) => {
if (seen.has(value)) return false;
seen.add(value);
return true;
});
return unique.length ? `<optgroup label="${escapeHtml(name)}">${unique.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('')}</optgroup>` : '';
}).join('');
$('#sprint-filter').innerHTML = '<option value="">All sprints</option><option value="__none__">No sprint</option>'
groupedOptions;
$('#sprint-filter').value = sprintFilterState.selected;
}
function scopedIssues() {
const query = state.search.trim().toLowerCase();
return state.issues.filter((issue) => {
const matchesText = !query || `${issue.key} ${issue.summary} ${issue.nextStep}`.toLowerCase().includes(query);
const matchesRole = state.scope === 'everyone'
|| (state.role === 'all' && (issue.isAssignee || issue.isBA || issue.isReporter))
|| (state.role === 'assignee' && issue.isAssignee)
|| (state.role === 'ba' && issue.isBA)
|| (state.role === 'reporter' && issue.isReporter);
return matchesText && matchesRole && matchesSprintFilter(issue);
});
}
function filteredIssues() {
const issues = state.filter === 'documentation' ? documentationIssues() : scopedIssues();
return issues.filter((issue) => {
const matchesFilter = state.filter === 'all'
|| (state.filter === 'open' && ticketStage(issue) === 'open')
|| (state.filter === 'progress' && isInDevelopment(issue))
|| (state.filter === 'ready' && isReadyForProd(issue))
|| (state.filter === 'done' && isDone(issue))
|| (state.filter === 'documentation' && (issue.documentationQueued || isDocumentationCandidate(issue)))
|| (state.filter === 'watched' && issue.watched)
|| (state.filter === 'notes' && hasPersonalNotes(issue))
|| (state.filter === 'testing-attention' && issue.baTestingWarning);
return matchesFilter;
});
}
function recentlyChangedIssues() {
const now = Date.now();
const cutoff = now - recentChangeDays * 86400000;
return scopedIssues()
.filter((issue) => {
const updated = parseDate(issue.updated);
return updated && updated.getTime() >= cutoff && updated.getTime() <= now;
})
.sort((first, second) => parseDate(second.updated) - parseDate(first.updated));
}
function recentlyUpdatedIssues() {
return recentlyChangedIssues().slice(0, 5);
}
function updateSummary() {
const everyone = state.scope === 'everyone';
$('#everyone-filter').classList.toggle('active', everyone);
$('#everyone-filter').setAttribute('aria-pressed', String(everyone));
document.querySelectorAll('[data-role]').forEach((button) => {
button.disabled = false;
button.setAttribute('aria-pressed', String(!everyone && button.dataset.role === state.role));
});
const issues = scopedIssues();
const open = issues.filter((issue) => ticketStage(issue) === 'open').length;
const progress = issues.filter(isInDevelopment).length;
const followUp = issues.filter((issue) => issue.followUpDate && !isDone(issue)).length;
const stale = issues.filter((issue) => !isDone(issue) && daysSince(issue.updated) >= staleAfterDays).length;
$('#open-count').textContent = open;
$('#progress-count').textContent = progress;
$('#follow-up-count').textContent = followUp;
$('#stale-count').textContent = stale;
$('#all-filter-count').textContent = issues.length;
$('#open-filter-count').textContent = open;
$('#progress-filter-count').textContent = progress;
$('#ready-filter-count').textContent = issues.filter(isReadyForProd).length;
$('#closed-filter-count').textContent = issues.filter(isDone).length;
$('#documentation-filter-count').textContent = documentationIssues().length;
$('#following-filter-count').textContent = issues.filter((issue) => issue.watched).length;
$('#notes-filter-count').textContent = issues.filter(hasPersonalNotes).length;
$('#testing-filter-count').textContent = issues.filter((issue) => issue.baTestingWarning).length;
const changedCount = recentlyChangedIssues().length;
$('#digest-summary').textContent = `${changedCount} updated in the last ${recentChangeDays} days · ${stale} stale`;
const testing = state.issues.filter((issue) => issue.baTestingWarning);
$('#ba-warning').hidden = testing.length === 0;
$('#ba-warning-text').textContent = `${testing.length} of your BA ticket${testing.length === 1 ? '' : 's'} in QA / UAT testing`;
if (!$('#digest-result').hidden) buildDigest();
}
function hasPersonalNotes(issue) {
if (Number.isInteger(issue.notesCount)) return issue.notesCount > 0;
return typeof issue.notes === 'string' && Boolean(issue.notes.trim());
}
function canQueueDocumentation(issue) {
return state.filter === 'done' && String(issue.status || '').trim().toLowerCase() === 'done';
}
function documentationIssues() {
const query = state.search.trim().toLowerCase();
const queued = state.documentationItems.map((item) => {
const current = state.issues.find((issue) => issue.key === item.issue_key);
return current ? { ...current, documentationQueued: true } : {
key: item.issue_key,
summary: item.summary,
status: item.status,
statusCategory: 'done',
priority: '',
updated: item.updated_at,
created: item.created_at || '',
url: item.url,
watched: false,
followUpDate: '',
documentationQueued: true,
isAssignee: false,
isBA: false,
isReporter: false,
};
});
const issues = new Map(queued.map((issue) => [issue.key, issue]));
for (const issue of scopedIssues().filter(isDocumentationCandidate)) {
if (!issues.has(issue.key)) issues.set(issue.key, issue);
}
return [...issues.values()].filter((issue) => (documentationState.view === 'all' || documentationMark(issue.key).state === documentationState.view)
&& !isDocumentationExcluded(issue) && matchesSprintFilter(issue)
&& (!query || `${issue.key} ${issue.summary} ${issue.nextStep || ''}`.toLowerCase().includes(query)))
.sort((first, second) => (parseDate(second.created)?.getTime() || 0) - (parseDate(first.created)?.getTime() || 0));
}
function documentationMark(issueKey) {
const item = state.documentationItems.find((entry) => entry.issue_key === issueKey);
return item ? { ...item, state: item.state || 'queued', version: item.version || 0, document_ref: item.document_ref || '' }
: { state: 'queued', version: 0, document_ref: '' };
}
function documentationGuideVersion(issueKey, mark) {
if (!['drafted', 'documented'].includes(mark.state)) return '';
const batch = (state.documentationDrafts || []).find((entry) => entry.guide_version
&& (entry.items || []).some((item) => item.issue_key === issueKey
&& (mark.state === 'drafted'
? item.state === 'drafted' && entry.draft_filename === mark.document_ref
: item.state === 'published')));
return batch?.guide_version || '';
}
function selectedDocumentationItems() {
return documentationIssues().filter((issue) => documentationState.selected.has(issue.key)
&& documentationMark(issue.key).state === 'queued').map((issue) => ({
key: issue.key, summary: issue.summary, status: issue.status, version: documentationMark(issue.key).version || 0,
}));
}
function renderDocumentationControls(shown) {
const active = state.filter === 'documentation';
$('#documentation-toolbar').hidden = !active;
$('#documentation-select-heading').hidden = !active || !documentationState.selecting;
if (!active) {
documentationState.selected.clear();
documentationState.selecting = false;
}
const eligible = shown.filter((issue) => documentationMark(issue.key).state === 'queued');
const visible = new Set(eligible.map((issue) => issue.key));
for (const key of documentationState.selected) if (!visible.has(key)) documentationState.selected.delete(key);
const count = documentationState.selected.size;
$('#documentation-selection-count').textContent = `${count} Jira${count === 1 ? '' : 's'} selected for documentation`;
$('#documentation-selection-keys').textContent = [...documentationState.selected].join(', ');
const workingDrafts = currentDocumentationDrafts();
$('#documentation-selection-guide').textContent = workingDrafts.length === 1
? `Guide: ${String(workingDrafts[0].source_filename || 'Word guide').replace(/_/g, ' ')}${workingDrafts[0].guide_version ? ` · v${workingDrafts[0].guide_version}` : ''}`
: workingDrafts.length > 1 ? 'Guide: choose a current draft' : 'Guide: choose a DOCX';
$('#documentation-selection-tray').hidden = !active || count === 0;
$('#documentation-selection-error').hidden = count <= 5;
$('#documentation-select-mode').textContent = documentationState.selecting ? 'Exit selection' : 'Select for documentation';
$('#documentation-review').textContent = documentationState.busy ? 'Creating draft…' : `Create draft with ${count} Jira${count === 1 ? '' : 's'}`;
const selectAll = $('#documentation-select-all');
selectAll.checked = count > 0 && count === eligible.length;
selectAll.indeterminate = count > 0 && count < eligible.length;
selectAll.disabled = documentationState.busy || eligible.length === 0;
$('#documentation-select-mode').disabled = documentationState.busy;
$('#documentation-clear-selection').disabled = documentationState.busy;
for (const selector of ['#documentation-exclude', '#documentation-mark', '#documentation-restore']) {
$(selector).disabled = documentationState.busy || count === 0;
}
const selectedStates = [...documentationState.selected].map((key) => documentationMark(key).state);
$('#documentation-mark').textContent = selectedStates.length && selectedStates.every((value) => value === 'drafted')
? 'Mark published' : 'Mark in document';
$('#documentation-review').disabled = documentationState.busy || count === 0
|| count > 5
|| [...documentationState.selected].some((key) => documentationMark(key).state !== 'queued');
}
function openDocumentationMark(target, selectedItems = null) {
const items = selectedItems || selectedDocumentationItems();
if (!items.length) return;
documentationState.markTarget = target;
documentationState.markItems = items;
$('#documentation-mark-title').textContent = target === 'documented'
? items.every((item) => documentationMark(item.key).state === 'drafted') ? 'Mark reviewed draft as published' : 'Mark already in document'
: target === 'excluded' ? 'Exclude from documentation' : 'Restore to pending';
$('#documentation-mark-tickets').textContent = items.map((item) => item.key).join(', ');
$('#documentation-reference').value = '';
$('#documentation-reference-fields').hidden = target !== 'documented';
$('#documentation-mark-confirmed').checked = false;
$('#documentation-mark-feedback').textContent = '';
$('#documentation-mark-save').disabled = target === 'documented';
$('#documentation-mark-dialog').showModal();
}
async function saveDocumentationMark() {
const target = documentationState.markTarget;
const reference = $('#documentation-reference').value.trim();
if (target === 'documented' && (!reference || !$('#documentation-mark-confirmed').checked)) return;
if (documentationState.busy) return;
documentationState.busy = true;
$('#documentation-mark-save').disabled = true;
try {
const response = await fetch('/api/documentation/state', {
method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrfToken },
body: JSON.stringify({ items: documentationState.markItems, state: target, documentRef: reference }),
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not save documentation marks.');
const records = new Map(state.documentationItems.map((item) => [item.issue_key, item]));
for (const item of data.items) records.set(item.issue_key, item);
state.documentationItems = [...records.values()];
await loadDocumentationDrafts();
documentationState.selected.clear();
$('#documentation-mark-dialog').close();
$('#documentation-feedback').textContent = `${data.items.length} ticket marks saved locally.`;
} catch (error) {
$('#documentation-mark-feedback').textContent = error.message;
} finally {
documentationState.busy = false;
$('#documentation-mark-save').disabled = false;
renderIssues();
}
}
function renderIssues() {
renderSprintOptions();
const rows = $('#ticket-rows');
const shown = filteredIssues();
renderDocumentationControls(shown);
renderDocumentationDrafts();
$('#empty-state').hidden = shown.length > 0;
$('#empty-title').textContent = 'No matching tickets';
$('#empty-description').hidden = false;
rows.innerHTML = shown.map((issue) => {
const stale = !isDone(issue) && daysSince(issue.updated) >= staleAfterDays;
const priorityHigh = /high|urgent|blocker/i.test(issue.priority);
const due = !isDone(issue) && isDue(issue);
const followUpClass = due ? 'follow-up-cell due' : 'follow-up-cell';
const documentationAction = canQueueDocumentation(issue)
? `<button class="row-action${issue.documentationQueued ? ' documentation-queued' : ''}" data-documentation="${escapeHtml(issue.key)}" type="button" title="${issue.documentationQueued ? 'Already in documentation queue' : 'Add to documentation'}" aria-label="${issue.documentationQueued ? 'Already in documentation queue' : 'Add to documentation'} for ${escapeHtml(issue.key)}"${issue.documentationQueued ? ' disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${issue.documentationQueued ? '<path d="m5 12 4 4L19 6"></path>' : '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path><path d="M12 18v-6"></path><path d="M9 15h6"></path>'}</svg></button>`
: '';
const mark = documentationMark(issue.key);
const guideVersion = documentationGuideVersion(issue.key, mark);
const guideLabel = guideVersion ? ` · Guide v${escapeHtml(guideVersion)}` : '';
const latestBatch = (state.documentationDrafts || []).find((batch) => (batch.items || []).some((item) => item.issue_key === issue.key));
const latestResult = latestBatch?.items.find((item) => item.issue_key === issue.key);
const currentResult = latestBatch?.draft_filename === mark.document_ref ? latestResult : null;
const section = currentResult?.proposal?.heading || '';
const documentTooltip = [mark.document_ref, section ? `Changed section: ${section}` : ''].filter(Boolean).join(' · ');
const needsReview = mark.state === 'queued' && latestResult?.state === 'exception';
const markBadge = mark.state === 'documented' ? `<span class="badge documentation-recorded" title="${escapeHtml(documentTooltip)}">Already in document${guideLabel}</span>`
: mark.state === 'excluded' ? '<span class="badge documentation-excluded">Excluded</span>'
: mark.state === 'drafted' ? `<span class="badge documentation-drafted" title="${escapeHtml(documentTooltip)}">In draft${guideLabel}</span>`
: needsReview ? `<span class="badge documentation-excluded" title="${escapeHtml(documentationExceptionMessage(latestResult.reason))}">Needs review</span>` : '';
return `<tr class="ticket-row">
${state.filter === 'documentation' && documentationState.selecting ? `<td class="documentation-checkbox-cell"><input type="checkbox" data-select-documentation="${escapeHtml(issue.key)}" aria-label="Select ${escapeHtml(issue.key)}"${documentationState.selected.has(issue.key) ? ' checked' : ''}${documentationState.busy || mark.state !== 'queued' ? ' disabled' : ''}></td>` : ''}
<td class="ticket-main"><a class="ticket-title" href="${escapeHtml(issue.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(issue.summary)}</a><span class="ticket-key">${escapeHtml(issue.key)}${issue.isBA ? ' · <span class="badge">BA</span>' : ''}${issue.isAssignee ? ' · <span class="badge">Assignee</span>' : ''}${issue.baTestingWarning ? ' · <span class="badge ba-testing">Testing</span>' : ''}${stale ? ' · <span class="badge stale">Stale</span>' : ''}${markBadge ? ` · ${markBadge}` : ''}</span></td>
<td><span class="badge ${statusClass(issue)}">${escapeHtml(issue.status)}</span></td>
<td class="${priorityHigh ? 'priority-high' : ''}">${escapeHtml(issue.priority)}</td>
<td class="updated-cell" title="${escapeHtml(issue.updated || 'No update date available')}">${escapeHtml(relativeDate(issue.updated))}</td>
<td class="${followUpClass}">${issue.followUpDate ? escapeHtml(formatDate(`${issue.followUpDate}T12:00:00`)) : '—'}</td>
<td class="row-actions"><button class="row-action" data-jira-view="${escapeHtml(issue.key)}" aria-controls="jira-quick-view" aria-expanded="false" type="button" title="View Jira details in this app" aria-label="View Jira details for ${escapeHtml(issue.key)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"></path><circle cx="12" cy="12" r="2.5"></circle></svg></button><button class="row-action ${issue.watched ? 'following' : ''}" data-watch="${escapeHtml(issue.key)}" type="button" title="${issue.watched ? 'Stop following' : 'Follow ticket'}" aria-label="${issue.watched ? 'Stop following' : 'Follow ticket'}">${issue.watched ? '◆' : '◇'}</button><button class="row-action${hasPersonalNotes(issue) ? ' has-notes' : ''}" data-open="${escapeHtml(issue.key)}" type="button" title="${hasPersonalNotes(issue) ? 'Private notes saved locally' : 'Edit personal tracking'}" aria-label="${hasPersonalNotes(issue) ? `View private notes for ${escapeHtml(issue.key)}` : 'Edit personal tracking'}">···</button>${documentationAction}</td>
</tr>`;
}).join('');
updateSummary();
}
async function loadIssues() {
issueLoadController?.abort();
issueLoadController = new AbortController();
const signal = issueLoadController.signal;
const loadVersion = ++state.loadVersion;
const accountId = state.accountId;
const scope = state.scope;
const refresh = $('#refresh-button');
const errorBanner = $('#error-banner');
let hasPartialResults = false;
refresh.disabled = true;
errorBanner.hidden = true;
$('#updated-label').textContent = 'Refreshing your Jira tickets…';
try {
const configResponse = await fetch('/api/config', { signal });
const config = await configResponse.json();
state.csrfToken = config.csrfToken;
if (loadVersion !== state.loadVersion) return;
if (!configResponse.ok) throw new Error(config.error || 'Could not check the Atlassian connection.');
const documentationResponse = await fetch('/api/documentation', { signal });
const documentationData = await documentationResponse.json();
if (loadVersion !== state.loadVersion) return;
if (!documentationResponse.ok) throw new Error(documentationData.error || 'Could not load the documentation queue.');
state.documentationItems = documentationData.items;
await loadDocumentationDrafts(signal);
if (config.loginError || config.error) {
errorBanner.textContent = config.loginError || config.error;
errorBanner.hidden = false;
}
if (!config.configured) {
$('#setup-title').textContent = 'Configure Atlassian OAuth';
$('#setup-description').textContent = 'Add your OAuth client ID, client secret, Jira site URL, and callback URL to the local .env file.';
$('#connect-button').hidden = true;
$('#disconnect-button').hidden = true;
$('#setup-banner').hidden = false;
$('#connection-dot').className = 'connection-dot disconnected';
$('#connection-label').textContent = 'Setup required';
$('#updated-label').textContent = 'Configure OAuth to load tickets';
state.issues = [];
renderIssues();
return;
}
if (!config.connected) {
$('#setup-title').textContent = 'Connect Atlassian';
$('#setup-description').textContent = `Authorize this app to read tickets from ${config.siteUrl}.`;
$('#connect-button').hidden = false;
$('#disconnect-button').hidden = true;
$('#setup-banner').hidden = false;
$('#connection-dot').className = 'connection-dot disconnected';
$('#connection-label').textContent = 'Not connected';
$('#updated-label').textContent = 'Connect Atlassian to load tickets';
state.issues = [];
renderIssues();
return;
}
$('#setup-banner').hidden = true;
$('#disconnect-button').hidden = false;
const query = scope === 'everyone' ? 'scope=everyone&paged=1'
: accountId ? `accountId=${encodeURIComponent(accountId)}&paged=1` : 'paged=1';
const queuedKeys = new Set(state.documentationItems.map((item) => item.issue_key));
const collected = new Map();
const seenTokens = new Set();
let nextToken = '';
do {
const response = await fetch(`/api/issues?${query}${nextToken ? `&pageToken=${encodeURIComponent(nextToken)}` : ''}`, { signal });
const data = await response.json();
if (loadVersion !== state.loadVersion) return;
if (!response.ok) throw new Error(data.error || 'Could not load Jira tickets.');
for (const issue of data.issues) {
collected.set(issue.key, { ...issue, documentationQueued: queuedKeys.has(issue.key) });
}
state.issues = [...collected.values()];
hasPartialResults = true;
renderIssues();
nextToken = data.nextPageToken || '';
if (nextToken && seenTokens.has(nextToken)) throw new Error('Jira repeated a page token. Refresh to reload the complete list.');
if (nextToken) seenTokens.add(nextToken);
$('#updated-label').textContent = `${state.issues.length} tickets loaded${nextToken ? ' · loading more…' : ''}`;
$('#connection-dot').className = 'connection-dot connected';
$('#connection-label').textContent = 'Atlassian connected';
} while (nextToken);
$('#updated-label').textContent = `Updated ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date())}`;
$('#connection-dot').className = 'connection-dot connected';
$('#connection-label').textContent = 'Atlassian connected';
} catch (error) {
if (loadVersion !== state.loadVersion || error.name === 'AbortError') return;
errorBanner.textContent = error.message;
errorBanner.hidden = false;
$('#updated-label').textContent = hasPartialResults ? `${state.issues.length} tickets loaded · incomplete list; refresh to retry` : 'Could not refresh tickets';
if (!hasPartialResults) {
$('#connection-dot').className = 'connection-dot disconnected';
$('#connection-label').textContent = 'Not connected';
state.issues = [];
}
renderIssues();
} finally {
if (loadVersion === state.loadVersion) refresh.disabled = false;
}
}
async function queueIssueForDocumentation(issueKey) {
const issue = state.issues.find((item) => item.key === issueKey);
if (!issue || !canQueueDocumentation(issue) || issue.documentationQueued) return false;
const response = await fetch(`/api/issues/${encodeURIComponent(issue.key)}/documentation`, {
method: 'POST',
headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrfToken },
body: JSON.stringify({ summary: issue.summary, status: issue.status }),
});
const data = await response.json();
if (!response.ok) {
$('#error-banner').textContent = data.error || 'Could not add this ticket to documentation.';
$('#error-banner').hidden = false;
return false;
}
issue.documentationQueued = true;
const queuedItem = data.item;
if (!state.documentationItems.some((item) => item.issue_key === queuedItem.issue_key)) {
state.documentationItems.unshift(queuedItem);
}
renderIssues();
return true;
}
function openWordPreview(issueKey, batchItems = []) {
const issue = documentationIssues().find((item) => item.key === issueKey);
if (!issue) return;
wordBatchState.items = batchItems;
wordBatchState.changes = new Map();
$('#word-batch-fields').hidden = batchItems.length === 0;
$('#word-batch-ticket').innerHTML = batchItems.map((item) => `<option value="${escapeHtml(item.key)}">${escapeHtml(item.key)} · ${escapeHtml(item.summary)}</option>`).join('');
$('#word-preview-download').textContent = batchItems.length ? 'Download tracked batch' : 'Download tracked review copy';
state.wordPreviewIssueKey = issueKey;
const serial = ++state.wordPreviewSerial;
state.wordChangeMode = 'insert';
state.wordHeadings = [];
$('#word-preview-key').textContent = issueKey;
$('#word-jira-summary').textContent = issue.summary;
$('#word-jira-description').textContent = 'Loading Jira description…';
$('#word-source-feedback').textContent = '';
$('#word-document-file').value = '';
$('#word-section-heading').innerHTML = '<option value="">Choose a document first</option>';
$('#word-section-heading').disabled = true;
$('#word-mode-insert').checked = true;
$('#word-mode-update').checked = false;
$('#word-mode-update').disabled = true;
$('#word-target-label').hidden = true;
$('#word-target-paragraph').innerHTML = '';
$('#word-target-paragraph').hidden = true;
$('#word-target-paragraph').disabled = true;
$('#word-paragraph-label').textContent = 'Paragraph to add';
$('#word-paragraph').value = '';
$('#word-paragraph').disabled = true;
$('#word-inspect').disabled = true;
$('#word-preview-download').disabled = true;
$('#word-preview-feedback').textContent = '';
$('#word-preview-dialog').showModal();
return loadWordIssueContext(issueKey, serial);
}
async function loadWordIssueContext(issueKey, serial) {
try {
const response = await fetch(`/api/issues/${encodeURIComponent(issueKey)}/jira`);
const data = await response.json();
if (serial !== state.wordPreviewSerial) return;
if (!response.ok) throw new Error(data.error || 'Could not load Jira description.');
renderJiraRichText('#word-jira-description', data.description, data.descriptionHtml, issueKey, data.attachments);
} catch (error) {
if (serial === state.wordPreviewSerial) $('#word-source-feedback').textContent = error.message;
}
}
function updateWordPreviewAvailability() {
const hasFile = Boolean(($('#word-document-file').files || [])[0]);
const hasHeading = Boolean($('#word-section-heading').value);
const hasTarget = Boolean($('#word-target-paragraph').value);
const hasBody = Boolean($('#word-paragraph').value.trim());
$('#word-inspect').disabled = !hasFile;
$('#word-preview-download').disabled = !hasFile || !hasHeading || !hasBody
|| (state.wordChangeMode === 'update' && !hasTarget);
if (wordBatchState.items.length) {
captureWordBatchChange();
const reviewed = wordBatchState.items.filter((item) => validWordBatchChange(wordBatchState.changes.get(item.key))).length;
$('#word-batch-progress').textContent = `${reviewed} of ${wordBatchState.items.length} changes prepared`;
$('#word-preview-download').disabled = !hasFile || reviewed !== wordBatchState.items.length;
}
}
function validWordBatchChange(change) {
return Boolean(change && change.body?.trim() && change.paragraphIndex !== ''
&& (change.mode !== 'update' || change.targetParagraphIndex !== ''));
}
function captureWordBatchChange() {
if (!wordBatchState.items.length || wordBatchState.switching || $('#word-paragraph').disabled) return;
wordBatchState.changes.set(state.wordPreviewIssueKey, {
paragraphIndex: $('#word-section-heading').value,
mode: state.wordChangeMode,
targetParagraphIndex: state.wordChangeMode === 'update' ? $('#word-target-paragraph').value : '',
afterParagraphIndex: state.wordChangeMode === 'insert' ? $('#word-target-paragraph').value : '',
body: $('#word-paragraph').value,
});
}
function currentDocumentationDrafts() {
return (state.documentationDrafts || []).filter((batch) => (batch.items || []).some((item) => {
const mark = documentationMark(item.issue_key);
return item.state === 'drafted' && mark.state === 'drafted' && mark.document_ref === batch.draft_filename;
}));
}
function updateLocalDraftSource() {
const value = $('#word-draft-base').value;
wordBatchState.baseDraftId = currentDocumentationDrafts().some((batch) => batch.id === value) ? value : '';
$('#word-upload-source').hidden = value !== '';
$('#word-create-local-draft').disabled = documentationState.busy
|| (!wordBatchState.baseDraftId && (value !== '' || !$('#word-document-file').files?.[0]));
}
function openSelectedWordBatch() {
const items = selectedDocumentationItems();
if (!items.length || items.length > 5 || items.some((item) => documentationMark(item.key).state !== 'queued')) {
$('#documentation-feedback').textContent = 'Select up to 5 Pending tickets for a local draft.';
return;
}
wordBatchState.items = items;
wordBatchState.changes.clear();
$('#word-preview-title').textContent = 'Create local documentation draft';
$('#word-preview-key').textContent = `${items.length} Jira${items.length === 1 ? '' : 's'} selected`;
$('#word-draft-selected').textContent = items.map((item) => item.key).join(', ');
$('#word-document-file').value = '';
const current = currentDocumentationDrafts();
$('#word-draft-base').innerHTML = `${current.length > 1 ? '<option value="__choose__" disabled>Choose a current draft</option>' : ''}${current.map((batch) => `<option value="${escapeHtml(batch.id)}">${escapeHtml(String(batch.source_filename || 'Word guide').replace(/_/g, ' '))}${batch.guide_version ? ` · v${escapeHtml(batch.guide_version)}` : ''}</option>`).join('')}<option value="">${current.length ? 'Upload another guide' : 'Upload a guide'}</option>`;
$('#word-draft-base').value = current.length === 1 ? current[0].id : current.length > 1 ? '__choose__' : '';
updateLocalDraftSource();
$('#word-preview-feedback').textContent = '';
$('#word-preview-dialog').showModal();
}
async function updateSelectedWordAutomatically() {
const file = $('#word-document-file').files?.[0];
const baseId = wordBatchState.baseDraftId;
if ((!baseId && !file) || !wordBatchState.items.length || documentationState.busy) return;
documentationState.busy = true;
$('#word-preview-feedback').textContent = 'Drafting locally with Qwen3. This may take a few minutes…';
renderIssues();
$('#word-create-local-draft').disabled = true;
$('#word-preview-close').disabled = true;
$('#word-draft-base').disabled = true;
$('#word-document-file').disabled = true;
const form = new FormData();
if (baseId) form.append('baseDraftId', baseId);
else form.append('document', file);
form.append('items', JSON.stringify(wordBatchState.items.map(({key, version}) => ({key, version}))));
try {
const response = await fetch('/api/documentation/drafts', {
method: 'POST', headers: {'X-CSRF-Token': state.csrfToken}, body: form,
});
if (!response.ok) {
const data = await response.json();
throw new Error(data.error || 'Could not create the local documentation draft.');
}
const draft = await response.json();
const queueItems = new Map(state.documentationItems.map((item) => [item.issue_key, item]));
for (const item of [...draft.items, ...(draft.carriedItems || [])]) queueItems.set(item.key, {
...(queueItems.get(item.key) || {}), issue_key: item.key, summary: item.summary, status: item.status,
state: item.queueState, version: item.version, document_ref: item.documentRef || '',
});
state.documentationItems = [...queueItems.values()];
documentationState.selected.clear();
await loadDocumentationDrafts();
const draftedCount = draft.items.filter((item) => item.state === 'drafted').length;
const exceptionItems = draft.items.filter((item) => item.state === 'exception');
const exceptionText = exceptionItems.map((item) => `${item.key} (${documentationExceptionMessage(item.reason)})`);
const resultMessage = `Local draft saved: ${draftedCount} included; ${exceptionItems.length} need review.${exceptionText.length ? ` ${exceptionText.join('; ')}.` : ''}`;
$('#word-preview-feedback').textContent = resultMessage;
$('#documentation-feedback').textContent = resultMessage;
renderIssues();
wordBatchState.items = [];
const downloadResponse = await fetch(draft.downloadUrl);
if (!downloadResponse.ok) throw new Error('Draft was saved locally, but its download failed. Use Download draft to retry.');
const url = URL.createObjectURL(await downloadResponse.blob());
const link = document.createElement('a');
link.href = url;
link.download = draft.draftFilename;
link.click();
URL.revokeObjectURL(url);
} catch (error) {
$('#word-preview-feedback').textContent = error.message;
$('#documentation-feedback').textContent = error.message;
} finally {
documentationState.busy = false;
$('#word-preview-close').disabled = false;
$('#word-draft-base').disabled = false;
$('#word-document-file').disabled = false;
$('#word-create-local-draft').disabled = wordBatchState.items.length === 0;
renderIssues();
}
}
function documentationExceptionMessage(reason) {
return ({
agent_skipped: 'the local agent could not justify a safe change',
low_model_confidence: 'local model confidence was too low',
invalid_model_response: 'local model response was invalid',
invalid_summary_response: 'local summary response was invalid',
summary_evidence_missing: 'summary did not cite Jira source text',
summary_evidence_mismatch: 'summary could not be matched to Jira source text',
no_confirmed_requirements: 'no confirmed user-facing requirements were extracted',
summary_incomplete_source: 'summary omitted an explicit Jira requirement or condition',
unsafe_summary: 'summary included unresolved or internal text',
source_too_large: 'Jira description exceeds the local summary limit',
missing_source_evidence: 'no source evidence was supplied',
source_evidence_mismatch: 'source evidence did not match the Jira description',
invalid_section_target: 'the suggested section was not in the document',
unsafe_update_target: 'no safe Jira-specific paragraph could be updated',
invalid_insert_target: 'the insertion location was not in the section',
no_candidate_sections: 'no relevant section could be identified',
local_model_unavailable: 'local model did not respond; no changes were proposed',
ticket_reference_requires_update: 'an existing Jira reference requires an update, not an insert',
duplicate_generated_content: 'the same text was proposed for another Jira',
no_confident_section_match: 'no clear matching section',
internal_or_uncertain_content: 'draft proposal includes internal or unresolved text',
jira_reference_in_content: 'draft prose contains a Jira key',
duplicate_ticket_reference: 'ticket appears more than once',
ticket_reference_in_prose: 'ticket key appears in ordinary prose',
protected_ticket_paragraph: 'existing paragraph contains protected Word content',
no_section_for_existing_ticket: 'existing ticket entry has no section heading',
unsafe_update: 'existing entry cannot be updated safely',
section_not_insertable: 'matching section cannot be inserted into safely',
content_too_long: 'generated paragraph is too long',
missing_summary: 'Jira has no summary',
missing_description: 'Jira has no description text',
conflicting_update: 'another selected ticket targets the same paragraph',
})[reason] || 'requires manual review';
}
async function loadDocumentationDrafts(signal) {
try {
const response = await fetch('/api/documentation/drafts', {signal});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not load local documentation drafts.');
state.documentationDrafts = data.batches || [];
renderDocumentationDrafts();
} catch (error) {
if (error.name !== 'AbortError') $('#documentation-feedback').textContent = error.message;
}
}
function renderDocumentationDrafts() {
const batches = state.documentationDrafts || [];
const seenIssues = new Set();
const currentBatches = batches.filter((batch) => {
let current = false;
for (const item of batch.items || []) {
if (item.state === 'superseded' || seenIssues.has(item.issue_key)) continue;
seenIssues.add(item.issue_key);
current = true;
}
return current;
});
$('#documentation-drafts-panel').hidden = state.filter !== 'documentation' || currentBatches.length === 0;
$('#documentation-drafts-list').innerHTML = currentBatches.map((batch) => {
const publishable = (batch.items || []).some((item) => item.state === 'drafted'
&& item.current_state === 'drafted' && item.current_document_ref === batch.draft_filename);
const name = String(batch.source_filename || 'Word guide').replace(/.docx$/i, '').replace(/_/g, ' ');
const tooltip = `${batch.draft_filename}${batch.guide_version ? ` · Guide v${batch.guide_version}` : ''} · Contents ${batch.toc_updated ? 'updated' : 'not refreshed'}`;
return `<li class="documentation-document-bar"><span class="documentation-document-name" title="${escapeHtml(tooltip)}">${escapeHtml(name)}</span><span class="documentation-document-actions"><button class="history-button" type="button" title="Download ${escapeHtml(batch.draft_filename)}" data-download-documentation-draft="${escapeHtml(batch.id)}">Download draft</button>${publishable ? `<button class="history-button" type="button" data-publish-documentation-draft="${escapeHtml(batch.id)}">Publish</button>` : ''}</span></li>`;
}).join('');
}
async function downloadDocumentationDraft(batchId) {
const batch = state.documentationDrafts.find((item) => item.id === batchId);
if (!batch) return;
try {
const response = await fetch(batch.downloadUrl);
if (!response.ok) throw new Error('Could not download this local draft.');
const url = URL.createObjectURL(await response.blob());
const link = document.createElement('a');
link.href = url;
link.download = batch.draft_filename;
link.click();
URL.revokeObjectURL(url);
} catch (error) {
$('#documentation-feedback').textContent = error.message;
}
}
function openDraftPublication(batchId) {
const batch = state.documentationDrafts.find((item) => item.id === batchId);
if (!batch) return;
const items = batch.items.filter((item) => item.state === 'drafted'
&& documentationMark(item.issue_key).state === 'drafted'
&& documentationMark(item.issue_key).document_ref === batch.draft_filename).map((item) => ({
key: item.issue_key, summary: item.summary, status: item.status,
version: documentationMark(item.issue_key).version || item.version,
}));
openDocumentationMark('documented', items);
}
async function switchWordBatchTicket(issueKey) {
captureWordBatchChange();
const item = wordBatchState.items.find((entry) => entry.key === issueKey);
if (!item) return;
wordBatchState.switching = true;
state.wordPreviewIssueKey = issueKey;
const serial = ++state.wordPreviewSerial;
$('#word-preview-key').textContent = issueKey;
$('#word-jira-summary').textContent = item.summary;
$('#word-jira-description').textContent = 'Loading Jira description…';
const change = wordBatchState.changes.get(issueKey);
state.wordChangeMode = change?.mode || 'insert';
$('#word-mode-insert').checked = state.wordChangeMode === 'insert';
$('#word-mode-update').checked = state.wordChangeMode === 'update';
$('#word-section-heading').value = change?.paragraphIndex ?? String(state.wordHeadings[0]?.paragraphIndex ?? '');
updateWordTargetOptions();
if (change) {
$('#word-target-paragraph').value = change.mode === 'update' ? change.targetParagraphIndex : change.afterParagraphIndex;
$('#word-paragraph').value = change.body;
} else {
$('#word-paragraph').value = '';
}
wordBatchState.switching = false;
updateWordPreviewAvailability();
return loadWordIssueContext(issueKey, serial);
}
function updateWordTargetOptions() {
const headingIndex = $('#word-section-heading').value;
const heading = state.wordHeadings.find((item) => String(item.paragraphIndex) === headingIndex);
const paragraphs = heading?.paragraphs || [];
const replaceableParagraphs = paragraphs.filter((paragraph) => paragraph.replaceable);
const target = $('#word-target-paragraph');
$('#word-mode-update').disabled = replaceableParagraphs.length === 0;
let isUpdate = state.wordChangeMode === 'update';
if (state.wordChangeMode === 'update' && replaceableParagraphs.length === 0) {
state.wordChangeMode = 'insert';
isUpdate = false;
$('#word-mode-insert').checked = true;
$('#word-mode-update').checked = false;
$('#word-preview-feedback').textContent = 'This section has no plain text paragraph that can be replaced safely. Insert remains available.';
}
target.innerHTML = isUpdate
? replaceableParagraphs.map((paragraph) => `<option value="${paragraph.paragraphIndex}">${escapeHtml(paragraph.text)} · ${escapeHtml(paragraph.style)}</option>`).join('')
: `<option value="">After section heading</option>${paragraphs.map((paragraph) => `<option value="${paragraph.paragraphIndex}">After: ${escapeHtml(paragraph.text)} · ${escapeHtml(paragraph.style)}</option>`).join('')}`;
$('#word-target-label').hidden = !heading;
target.hidden = !heading;
target.disabled = !heading || (isUpdate && replaceableParagraphs.length === 0);
$('#word-target-label').textContent = isUpdate ? 'Paragraph to update' : 'Insert position';
$('#word-paragraph-label').textContent = isUpdate ? 'Replacement paragraph' : 'Paragraph to add';
$('#word-paragraph').disabled = !heading;
if (isUpdate && replaceableParagraphs.length) {
target.value = String(replaceableParagraphs[0].paragraphIndex);
$('#word-paragraph').value = replaceableParagraphs[0].text;
} else if (!isUpdate) {
target.value = '';
$('#word-paragraph').value = '';
}
updateWordPreviewAvailability();
}
function updateWordTargetText() {
if (state.wordChangeMode !== 'update') {
updateWordPreviewAvailability();
return;
}
const heading = state.wordHeadings.find((item) => String(item.paragraphIndex) === $('#word-section-heading').value);
const paragraph = heading?.paragraphs.find((item) => String(item.paragraphIndex) === $('#word-target-paragraph').value);
if (paragraph) $('#word-paragraph').value = paragraph.text;
updateWordPreviewAvailability();
}
async function inspectWordDocument() {
const file = $('#word-document-file').files[0];
if (!file) return;
const form = new FormData();
form.append('document', file);
$('#word-preview-feedback').textContent = 'Reading document structure…';
try {
const response = await fetch('/api/documentation/docx/inspect', {
method: 'POST',
headers: { 'X-CSRF-Token': state.csrfToken },
body: form,
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not read this Word document.');
state.wordHeadings = data.headings;
const select = $('#word-section-heading');
select.innerHTML = data.headings.map((heading) => `<option value="${heading.paragraphIndex}">${escapeHtml(heading.text)} · ${escapeHtml(heading.style)}</option>`).join('');
select.disabled = data.headings.length === 0;
$('#word-preview-feedback').textContent = data.headings.length
? `${data.headings.length} headings and ${data.tableCount} tables found. The source file will not be changed.`
: 'No Word headings were found.';
updateWordTargetOptions();
} catch (error) {
$('#word-preview-feedback').textContent = error.message;
}
}
async function downloadWordPreview() {
const file = $('#word-document-file').files[0];
if (!file || !state.wordPreviewIssueKey) return;
const form = new FormData();
form.append('document', file);
form.append('paragraphIndex', $('#word-section-heading').value);
form.append('mode', state.wordChangeMode);
if (state.wordChangeMode === 'update') {
form.append('targetParagraphIndex', $('#word-target-paragraph').value);
} else if ($('#word-target-paragraph').value) {
form.append('afterParagraphIndex', $('#word-target-paragraph').value);
}
form.append('body', $('#word-paragraph').value);
const batch = wordBatchState.items.length > 0;
if (batch) {
captureWordBatchChange();
if (!wordBatchState.items.every((item) => validWordBatchChange(wordBatchState.changes.get(item.key)))) return;
form.append('changes', JSON.stringify(wordBatchState.items.map((item) => ({
key: item.key, version: item.version, ...wordBatchState.changes.get(item.key),
}))));
}
$('#word-preview-download').disabled = true;
$('#word-preview-feedback').textContent = 'Preparing Word review copy…';
try {
const response = await fetch(batch ? '/api/documentation/batch-preview' : `/api/issues/${encodeURIComponent(state.wordPreviewIssueKey)}/documentation/preview`, {
method: 'POST',
headers: { 'X-CSRF-Token': state.csrfToken },
body: form,
});
if (!response.ok) {
const data = await response.json();
throw new Error(data.error || 'Could not prepare the Word review copy.');
}
const url = URL.createObjectURL(await response.blob());
const link = document.createElement('a');
link.href = url;
link.download = batch ? 'documentation_batch_tracked_review.docx' : `${state.wordPreviewIssueKey}_tracked_word_review.docx`;
link.click();
URL.revokeObjectURL(url);
$('#word-preview-feedback').textContent = 'Tracked review copy downloaded. Review the changes in Word; refresh the table of contents if needed.';
} catch (error) {
$('#word-preview-feedback').textContent = error.message;
} finally {
updateWordPreviewAvailability();
}
}
function renderPeopleResults(people) {
$('#person-results').innerHTML = people.map((person) => `<li><button type="button" data-person-id="${escapeHtml(person.accountId)}" data-person-name="${escapeHtml(person.displayName)}"><strong>${escapeHtml(person.displayName)}</strong><small>Account …${escapeHtml(person.accountId.slice(-8))}</small></button></li>`).join('');
}
async function searchPeople(query, version) {
peopleSearchController = new AbortController();
$('#person-search-status').textContent = 'Searching…';
try {
const response = await fetch(`/api/people?q=${encodeURIComponent(query)}`, { signal: peopleSearchController.signal });
const data = await response.json();
if (version !== peopleSearchVersion) return;
if (!response.ok) throw new Error(data.error || 'Could not search Jira people.');
renderPeopleResults(data.people);
$('#person-projects').textContent = data.projects?.length ? data.projects.join(' · ') : '';
$('#person-search-status').textContent = data.people.length
? `${data.people.length} matching people`
: 'No matching teammates in your spaces. Jira permissions may limit results.';
positionPeoplePanel();
} catch (error) {
if (error.name === 'AbortError' || version !== peopleSearchVersion) return;
renderPeopleResults([]);
$('#person-search-status').textContent = error.message;
}
}
function queuePeopleSearch() {
clearTimeout(peopleSearchTimer);
peopleSearchController?.abort();
const version = ++peopleSearchVersion;
const query = $('#person-search').value.trim();
renderPeopleResults([]);
if (query.length < 2) {
$('#person-search-status').textContent = query ? 'Use at least two characters.' : '';
return;
}
peopleSearchTimer = setTimeout(() => searchPeople(query, version), 250);
}
function positionPeoplePanel() {
const panel = $('#person-panel');
if (panel.hidden) return;
const anchor = $('#person-picker').getBoundingClientRect();
const container = $('#people-dropdown').getBoundingClientRect();
const viewportWidth = document.documentElement.clientWidth;
const availableBelow = window.innerHeight - anchor.bottom - 18;
const availableAbove = anchor.top - 18;
const openAbove = availableBelow < 180 && availableAbove > availableBelow;
const left = Math.max(12, Math.min(anchor.left, viewportWidth - panel.offsetWidth - 12));
panel.style.left = `${left - container.left}px`;
panel.style.maxHeight = `${Math.max(80, Math.min(420, openAbove ? availableAbove : availableBelow))}px`;
panel.style.top = openAbove ? 'auto' : `${anchor.bottom - container.top + 6}px`;
panel.style.bottom = openAbove ? `${container.bottom - anchor.top + 6}px` : 'auto';
}
function setPeoplePanelOpen(open) {
$('#person-panel').hidden = !open;
$('#person-picker').setAttribute('aria-expanded', String(open));
if (open) positionPeoplePanel();
}
function togglePeoplePanel() {
const open = $('#person-panel').hidden;
setPeoplePanelOpen(open);
if (open) $('#person-search').focus();
}
function handlePeopleOutsideClick(event) {
if (!$('#people-dropdown').contains(event.target)) setPeoplePanelOpen(false);
}
function handlePeopleKeydown(event) {
if (event.key === 'Escape') {
event.preventDefault();
setPeoplePanelOpen(false);
$('#person-picker').focus();
return;
}
if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
const buttons = [...document.querySelectorAll('#person-results button')];
if (!$('#person-self').hidden) buttons.unshift($('#person-self'));
if (!buttons.length) return;
event.preventDefault();
const current = buttons.indexOf(event.target);
const next = event.key === 'ArrowDown' ? (current + 1) % buttons.length
: current <= 0 ? buttons.length - 1 : current - 1;
buttons[next].focus();
}
function setEveryoneScope(enabled, role = 'all') {
clearTimeout(peopleSearchTimer);
peopleSearchController?.abort();
++peopleSearchVersion;
state.scope = enabled ? 'everyone' : 'mine';
state.accountId = '';
state.personName = '';
state.selectedKey = null;
state.role = role;
state.issues = [];
$('#person-label').textContent = enabled ? 'Everyone' : 'People';
$('#person-self').hidden = !enabled;
setPeoplePanelOpen(false);
document.querySelectorAll('[data-role]').forEach((button) => {
button.setAttribute('aria-pressed', String(!enabled && button.dataset.role === role));
});
renderIssues();
return loadIssues();
}
function selectTicketRole(role) {
if (state.scope !== 'mine') return setEveryoneScope(false, role);
state.role = role;
renderIssues();
}
function selectPerson(accountId, displayName) {
clearTimeout(peopleSearchTimer);
peopleSearchController?.abort();
++peopleSearchVersion;
state.accountId = accountId;
state.personName = displayName;
state.scope = accountId ? 'team' : 'mine';
state.selectedKey = null;
state.issues = [];
state.filter = 'all';
state.role = 'all';
state.search = '';
$('#person-label').textContent = accountId ? `People: ${displayName}` : 'People';
$('#person-self').hidden = !accountId;
setPeoplePanelOpen(false);
$('#person-picker').focus();
$('#person-search').value = '';
$('#person-search-status').textContent = '';
$('#person-projects').textContent = '';
$('#search-input').value = '';
renderPeopleResults([]);
document.querySelectorAll('[data-role]').forEach((button) => {
button.setAttribute('aria-pressed', String(button.dataset.role === 'all'));
});
document.querySelectorAll('[data-filter]').forEach((button) => {
const active = button.dataset.filter === 'all';
button.classList.toggle('active', active);
button.setAttribute('aria-pressed', String(active));
});
renderIssues();
return loadIssues();
}
function renderTicketStatus(issue, data = {}) {
const status = data.currentStatus || issue.status || 'Unknown';
const outcome = /cancelled|canceled/i.test(status) ? 'canceled'
: /blocked|on hold/i.test(status) ? 'blocked' : '';
$('#ticket-status').textContent = status;
$('#ticket-status').className = `ticket-status-badge ${outcome}`;
}
function renderIssueOverview(selector, issue, includeStatus = false) {
const properties = [
['Assignee', issue.assignee || 'Unassigned'],
['BA', issue.ba || 'Not set'],
['Priority', issue.priority || 'Unprioritized'],
['Updated', parseDate(issue.updated) ? formatNoteTimestamp(issue.updated) : 'Unknown'],
['Type', issue.issueType || 'Issue'],
];
const status = includeStatus ? `<div class="overview-field"><dt>Status</dt><dd><span id="jira-quick-status" class="badge ${statusClass(issue)}">${escapeHtml(issue.status || 'Unknown')}</span></dd></div>` : '';
$(selector).innerHTML = status + properties.map(([label, value]) => `<div class="overview-field"><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
}
function hierarchyItem(issue, label, selected = false) {
const title = `${escapeHtml(issue.key)} <span class="hierarchy-summary">${escapeHtml(issue.summary || '')}</span>`;
const url = typeof issue.url === 'string' && /^https:///i.test(issue.url) ? issue.url : '';
return `<li class="hierarchy-item${selected ? ' hierarchy-current' : ''}"><div class="hierarchy-item-main"><small>${escapeHtml(label)}</small>${url && !selected ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${title}</a>` : `<span class="hierarchy-selected-title">${title}</span>`}<small>${escapeHtml(issue.issueType || 'Issue')}</small></div>${selected ? '' : `<span class="badge ${statusClass(issue)}">${escapeHtml(issue.status || 'Unknown')}</span>`}</li>`;
}
function renderIssueHierarchy(selector, data) {
const children = data.children || [];
const completed = children.filter(isDone).length;
$(selector).innerHTML = `<ul class="hierarchy-list hierarchy-path">${data.parent ? hierarchyItem(data.parent, 'Parent') : '<li class="hierarchy-empty">No parent linked.</li>'}${hierarchyItem(data.issue, 'Selected ticket', true)}</ul><div class="hierarchy-children-group"><div class="hierarchy-children-heading"><strong>Children (${children.length})</strong><span>${completed} completed</span></div>${children.length ? `<ul class="hierarchy-list hierarchy-children" tabindex="0" aria-label="Child tickets">${children.map((child) => hierarchyItem(child, 'Child')).join('')}</ul>` : '<p class="hierarchy-empty">No child tickets.</p>'}</div>`;
}
async function loadIssueHierarchy(issueKey, selector, serial, quickView = false) {
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(issueKey)}/hierarchy`);
const current = quickView ? serial === jiraQuickViewSerial && !$('#jira-quick-view').hidden
: serial === detailState.serial && issueKey === state.selectedKey;
if (!current) return;
renderIssueHierarchy(selector, data);
renderIssueOverview(quickView ? '#jira-quick-overview' : '#ticket-overview', data.issue, quickView);
} catch (error) {
const current = quickView ? serial === jiraQuickViewSerial && !$('#jira-quick-view').hidden
: serial === detailState.serial && issueKey === state.selectedKey;
if (current) $(selector).innerHTML = `<p class="hierarchy-warning">${escapeHtml(error.message)}</p><button class="history-button" type="button" data-retry-hierarchy="${quickView ? 'quick' : 'ticket'}">Retry</button>`;
}
}
function openTicket(issueKey) {
const issue = state.issues.find((item) => item.key === issueKey);
if (!issue) return;
state.selectedKey = issueKey;
detailState.serial += 1;
detailState.drafts = [];
detailState.jiraLoaded = false;
detailState.busy = false;
detailState.trackingBusy = false;
detailState.trackingQueued = false;
detailState.transitions = [];
detailState.transitionsLoaded = false;
detailState.statusBusy = false;
detailState.draftHistory = [];
detailState.historyDraftId = null;
detailState.notes = [];
detailState.localHistory = [];
detailState.notesLoaded = false;
detailState.noteBusy = false;
$('#dialog-key').textContent = issue.key;
$('#dialog-title').textContent = issue.summary;
renderTicketStatus(issue);
renderIssueOverview('#ticket-overview', issue);
$('#ticket-hierarchy').innerHTML = '<p class="hierarchy-empty">Loading hierarchy…</p>';
$('#watch-input').checked = issue.watched;
$('#next-step-input').value = issue.nextStep;
$('#follow-up-input').value = issue.followUpDate;
$('#save-feedback').textContent = '';
$('#note-feedback').textContent = '';
$('#note-journal').innerHTML = '<li class="note-empty">Loading history…</li>';
$('#journal-count').textContent = '';
setNoteEditor(null);
$('#draft-feedback').textContent = '';
$('#jira-feedback').textContent = '';
loadDraftEditor(null);
switchDetailTab('notes');
$('#prepare-draft-button').disabled = true;
$('#history-section').hidden = true;
$('#ticket-dialog').showModal();
loadIssueHierarchy(issueKey, '#ticket-hierarchy', detailState.serial);
loadDrafts();
loadNoteJournal();
loadLocalHistory();
}
function closeJiraQuickView() {
jiraQuickViewSerial += 1;
$('#jira-quick-view').hidden = true;
jiraQuickViewReturnFocus?.setAttribute('aria-expanded', 'false');
jiraQuickViewReturnFocus?.focus();
jiraQuickViewReturnFocus = null;
}
function openJiraQuickView(issueKey, trigger) {
const issue = state.issues.find((item) => item.key === issueKey) || documentationIssues().find((item) => item.key === issueKey);
if (!issue) return;
const serial = ++jiraQuickViewSerial;
jiraQuickViewReturnFocus?.setAttribute('aria-expanded', 'false');
jiraQuickViewReturnFocus = trigger || document.activeElement;
jiraQuickViewReturnFocus?.setAttribute('aria-expanded', 'true');
$('#jira-quick-view').hidden = false;
$('#jira-quick-key').textContent = issue.key;
$('#jira-quick-title').textContent = issue.summary;
renderIssueOverview('#jira-quick-overview', issue, true);
$('#jira-quick-hierarchy').innerHTML = '<p class="hierarchy-empty">Loading hierarchy…</p>';
$('#jira-quick-status').textContent = issue.status;
$('#jira-quick-feedback').textContent = 'Loading Jira details…';
$('#jira-quick-description').textContent = '';
$('#jira-quick-comments').innerHTML = '';
$('#jira-quick-comment-count').textContent = '';
$('#jira-quick-history').innerHTML = '<li>Loading status history…</li>';
$('#jira-quick-close').focus();
loadJiraQuickDetails(issueKey, serial);
loadJiraQuickHistory(issueKey, serial);
loadIssueHierarchy(issueKey, '#jira-quick-hierarchy', serial, true);
}
async function loadJiraQuickDetails(issueKey, serial) {
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(issueKey)}/jira`);
if (serial !== jiraQuickViewSerial || $('#jira-quick-view').hidden) return;
if (data.issue) renderIssueOverview('#jira-quick-overview', data.issue, true);
renderJiraRichText('#jira-quick-description', data.description, data.descriptionHtml, issueKey, data.attachments);
$('#jira-quick-comments').innerHTML = data.comments.length
? data.comments.map((comment) => `<li><strong>${escapeHtml(comment.author)}</strong> <small>${escapeHtml(formatDate(comment.created))}</small><div class="jira-comment-content">${jiraRichHtml(comment.body, comment.bodyHtml, issueKey, data.attachments)}</div></li>`).join('')
: '<li>No comments.</li>';
$('#jira-quick-comment-count').textContent = data.total > data.comments.length
? `Showing ${data.comments.length} of ${data.total}` : `${data.total}`;
$('#jira-quick-feedback').textContent = '';
} catch (error) {
if (serial === jiraQuickViewSerial && !$('#jira-quick-view').hidden) $('#jira-quick-feedback').textContent = error.message;
}
}
async function loadJiraQuickHistory(issueKey, serial) {
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(issueKey)}/history`);
if (serial !== jiraQuickViewSerial || $('#jira-quick-view').hidden) return;
$('#jira-quick-status').textContent = data.currentStatus || state.issues.find((item) => item.key === issueKey)?.status || 'Unknown';
$('#jira-quick-history').innerHTML = data.history.length
? data.history.map((change) => `<li><strong>${escapeHtml(change.from)} → ${escapeHtml(change.to)}</strong><br>${escapeHtml(formatDate(change.date))}</li>`).join('')
: '<li>No status changes were returned by Jira.</li>';
} catch (error) {
if (serial === jiraQuickViewSerial && !$('#jira-quick-view').hidden) {
$('#jira-quick-history').innerHTML = `<li>${escapeHtml(error.message)}</li>`;
}
}
}
function noteIsDirty() {
return $('#notes-input').value !== detailState.savedNoteBody;
}
function formatNoteTimestamp(value) {
const parsed = parseDate(value);
return parsed ? new Intl.DateTimeFormat(undefined, {
year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(parsed) : 'Date unavailable';
}
function renderNoteControls() {
const disabled = detailState.noteBusy || detailState.busy || !detailState.notesLoaded;
$('#notes-input').readOnly = disabled;
$('#note-save').disabled = disabled;
$('#note-new').disabled = disabled;
}
function setNoteEditor(note) {
detailState.noteId = note?.id ?? null;
detailState.noteVersion = note?.version ?? null;
detailState.savedNoteBody = note?.body ?? '';
$('#notes-input').value = detailState.savedNoteBody;
$('#note-editor-label').textContent = note ? 'Edit private note' : 'New private note';
$('#note-save').textContent = note ? 'Save note' : 'Add note';
$('#note-new').hidden = !note;
$('#prepare-draft-button').disabled = true;
renderNoteControls();
}
function renderNoteJournal() {
$('#journal-count').textContent = detailState.notes.length;
const issue = state.issues.find((item) => item.key === state.selectedKey);
if (issue) issue.notesCount = detailState.notes.length;
const entries = [...detailState.localHistory]
.sort((first, second) => (parseDate(second.event_at)?.getTime() || 0) - (parseDate(first.event_at)?.getTime() || 0));
$('#journal-count').textContent = entries.length;
$('#note-journal').innerHTML = entries.length ? entries.map((entry) => {
if (entry.entry_type === 'note') {
const pending = (entry.publications || []).some((publication) => publication.state !== 'published');
const receipts = (entry.publications || []).map((publication) => {
const label = publication.state !== 'published' ? 'Publication needs verification'
: publication.source_note_version === entry.version ? 'Comment published' : 'Comment from earlier version';
return `<a class="note-publication" href="${escapeHtml(publication.comment_url || issue?.url || '#')}" target="_blank" rel="noopener noreferrer">${label}${publication.published_at ? ` · ${escapeHtml(formatNoteTimestamp(publication.published_at))}` : ''}</a>`;
}).join('');
return `<li class="journal-entry"><div class="history-entry-kind">Note</div><div class="note-date">${entry.imported ? 'Imported existing note · ' : ''}${escapeHtml(formatNoteTimestamp(entry.event_at))}${entry.version > 1 ? `<small>Edited ${escapeHtml(formatNoteTimestamp(entry.updated_at))}</small>` : ''}</div>${entry.jira_status ? `<div class="note-status">Jira status · ${escapeHtml(entry.jira_status)}</div>` : ''}<p class="note-body">${escapeHtml(entry.body)}</p>${receipts}<div class="note-actions"><button type="button" class="history-button" data-edit-note="${entry.id}">Edit</button><button type="button" class="history-button" data-prepare-note="${entry.id}" ${pending ? 'disabled' : ''}>Prepare Draft</button><button type="button" class="history-button" data-remove-note="${entry.id}" ${pending ? 'disabled title="Verify the Jira action before removing this note."' : ''}>Remove</button></div></li>`;
}
const draftId = entry.draft_id || entry.id;
const stateLabel = entry.state === 'published' ? 'Comment published'
: entry.state === 'unknown' ? 'Result unknown · verify Jira'
: entry.state === 'posting' ? 'Publishing · verify Jira' : `Draft v${entry.version} · ${entry.state || 'saved'}`;
const action = entry.state === 'published' ? 'Open draft' : 'Edit draft';
const canManageDraft = entry.is_current && entry.state === 'draft' && entry.status_state === 'pending';
const savedDraft = detailState.drafts.find((item) => item.id === draftId);
const canRemoveDraft = savedDraft && ['draft', 'published'].includes(savedDraft.state)
&& !['applying', 'unknown'].includes(savedDraft.status_state);
const jiraPreparation = canManageDraft && (entry.body?.trim() || entry.target_status)
? `<button type="button" class="history-button" data-prepare-jira="${draftId}">Prepare Jira</button>` : '';
const versionAttribute = entry.is_current ? '' : `data-remove-version="${entry.version}"`;
const removeAction = `<button type="button" class="history-button" data-remove-draft="${draftId}" ${versionAttribute} ${canRemoveDraft ? '' : 'disabled title="Verify the Jira action before removing this draft."'}>Remove</button>`;
return `<li class="journal-entry draft-history-entry"><div class="history-entry-kind">Draft</div><div class="note-date">${escapeHtml(formatNoteTimestamp(entry.event_at))}</div><strong class="history-draft-title">${escapeHtml(entry.title)}</strong><div class="draft-history-state">${escapeHtml(stateLabel)}${entry.target_status ? ` · Jira status: ${escapeHtml(entry.target_status)}` : ''}</div>${entry.body ? `<p class="note-body">${escapeHtml(entry.body)}</p>` : ''}${entry.comment_url ? `<a class="note-publication" href="${escapeHtml(entry.comment_url)}" target="_blank" rel="noopener noreferrer">Open published comment</a>` : ''}<div class="note-actions"><button type="button" class="history-button" data-open-draft="${draftId}">${action}</button>${jiraPreparation}${removeAction}</div></li>`;
}).join('') : '<li class="note-empty">No notes or drafts in this period.</li>';
renderNoteControls();
renderIssues();
}
async function loadLocalHistory() {
const key = state.selectedKey;
const serial = detailState.serial;
if (!key) return;
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/local-history`);
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.localHistory = data.entries || [];
renderNoteJournal();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#note-feedback').textContent = error.message;
}
}
async function loadNoteJournal() {
const key = state.selectedKey;
const serial = detailState.serial;
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/notes`);
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.notes = data.notes;
detailState.notesLoaded = true;
renderNoteJournal();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#note-feedback').textContent = error.message;
}
}
function editJournalNote(noteId) {
if (detailState.noteBusy || detailState.busy || !detailState.notesLoaded) return;
const note = detailState.notes.find((item) => item.id === noteId);
if (!note || (noteIsDirty() && !window.confirm('Discard the unsaved note text?'))) return;
setNoteEditor(note);
$('#note-feedback').textContent = '';
$('#notes-input').focus();
}
function newJournalNote() {
if (detailState.noteBusy || detailState.busy) return;
if (noteIsDirty() && !window.confirm('Discard the unsaved note text?')) return;
setNoteEditor(null);
$('#note-feedback').textContent = '';
$('#notes-input').focus();
}
async function saveJournalNote() {
if (detailState.noteBusy || detailState.busy || !detailState.notesLoaded) return;
const key = state.selectedKey;
const serial = detailState.serial;
const noteId = detailState.noteId;
const body = $('#notes-input').value;
const issue = state.issues.find((item) => item.key === key);
detailState.noteBusy = true;
renderNoteControls();
$('#note-feedback').textContent = 'Saving note locally…';
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/notes${noteId ? `/${noteId}` : ''}`, noteId ? 'PUT' : 'POST', {
body, version: detailState.noteVersion, ...(!noteId ? { jiraStatus: issue?.status || '' } : {}),
});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.notes = [data.note, ...detailState.notes.filter((note) => note.id !== data.note.id)]
.sort((first, second) => (parseDate(second.created_at) - parseDate(first.created_at)) || second.id - first.id);
setNoteEditor(null);
renderNoteJournal();
loadLocalHistory();
$('#note-feedback').textContent = noteId ? 'Note updated locally.' : 'Note added locally.';
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#note-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.noteBusy = false;
renderNoteControls();
}
}
}
async function removeJournalNote(noteId) {
if (detailState.noteBusy || detailState.busy) return;
const note = detailState.notes.find((item) => item.id === noteId);
if (!note) return;
const editingNote = detailState.noteId === noteId && noteIsDirty();
const prompt = editingNote ? 'Remove this note and discard its unsaved edits?' : 'Remove this note from the local history?';
if (!window.confirm(prompt)) return;
const key = state.selectedKey;
const serial = detailState.serial;
detailState.noteBusy = true;
renderNoteControls();
try {
await draftRequest(`/api/issues/${encodeURIComponent(key)}/notes/${noteId}`, 'DELETE', {version: note.version});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.notes = detailState.notes.filter((item) => item.id !== noteId);
if (detailState.noteId === noteId) setNoteEditor(null);
renderNoteJournal();
$('#note-feedback').textContent = 'Note removed locally.';
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#note-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.noteBusy = false;
renderNoteControls();
}
}
}
function prepareDraftFromNote(noteId) {
if (detailState.busy || detailState.noteBusy || detailState.statusBusy) return;
const note = detailState.notes.find((item) => item.id === noteId);
if (!note || (note.publications || []).some((publication) => publication.state !== 'published')) return;
if (note.publications?.length && !window.confirm('A comment already exists from this note. Prepare another draft?')) return;
if (draftIsDirty() && !window.confirm('Replace the unsaved comment draft?')) return;
loadDraftEditor(null);
detailState.sourceNoteId = note.id;
detailState.sourceNoteVersion = note.version;
$('#draft-body').value = note.body;
$('#draft-feedback').textContent = 'Prepared locally from this note.';
switchDetailTab('drafts');
$('#draft-body').focus();
}
async function openDraftFromHistory(draftId) {
if (detailState.busy || detailState.statusBusy) return;
if (draftIsDirty() && !window.confirm('Discard unsaved draft changes?')) return;
let draft = detailState.drafts.find((item) => item.id === draftId);
if (!draft) {
const key = state.selectedKey;
const serial = detailState.serial;
await loadDrafts();
if (key !== state.selectedKey || serial !== detailState.serial) return;
draft = detailState.drafts.find((item) => item.id === draftId);
}
if (!draft) return;
loadDraftEditor(draft);
switchDetailTab('drafts');
loadDraftHistory(draftId);
$('#draft-feedback').textContent = '';
}
async function removeDraftFromHistory(draftId, historyVersion = null) {
if (detailState.busy || detailState.statusBusy) return;
const draft = detailState.drafts.find((item) => item.id === draftId);
if (!draft || !['draft', 'published'].includes(draft.state) || ['applying', 'unknown'].includes(draft.status_state)) return;
if (historyVersion === null && draftIsDirty() && detailState.draftId === draftId
&& !window.confirm('Remove this draft and discard its unsaved edits?')) return;
const prompt = historyVersion === null
? 'Remove this draft and its saved versions from this computer? Any Jira comment or status change will remain in Jira.'
: `Remove only saved version ${historyVersion} from this draft's local history?`;
if (!window.confirm(prompt)) return;
const key = state.selectedKey;
const serial = detailState.serial;
detailState.busy = true;
renderDraftControls();
try {
await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${draftId}`, 'DELETE', {
version: draft.version, ...(historyVersion === null ? {} : {historyVersion}),
});
if (key !== state.selectedKey || serial !== detailState.serial) return;
if (historyVersion === null) {
detailState.drafts = detailState.drafts.filter((item) => item.id !== draftId);
if (detailState.draftId === draftId) loadDraftEditor(null);
$('#draft-feedback').textContent = 'Draft and its local versions removed.';
} else {
$('#draft-feedback').textContent = `Version ${historyVersion} removed from local history.`;
}
await loadDrafts();
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.busy = false;
renderDraftControls();
}
}
}
async function prepareDraftForJira(draftId) {
if (detailState.busy || detailState.statusBusy) return;
const draft = detailState.drafts.find((item) => item.id === draftId);
if (!draft || draft.state !== 'draft' || draft.status_state !== 'pending') return;
if (draftIsDirty() && !window.confirm('Discard unsaved draft changes and prepare this saved version?')) return;
loadDraftEditor(draft);
switchDetailTab('drafts');
await loadDraftHistory(draftId);
if (draft.body.trim()) await reviewCommentDraft();
if (draft.target_status) await reviewDraftStatus();
if (!draft.body.trim() && !draft.target_status) $('#draft-feedback').textContent = 'Add a comment or Jira status before preparing this draft.';
}
function switchDetailTab(name) {
document.querySelectorAll('[data-detail-tab]').forEach((button) => {
const active = button.dataset.detailTab === name;
button.setAttribute('aria-selected', String(active));
button.tabIndex = active ? 0 : -1;
});
for (const panel of ['notes', 'drafts', 'jira']) $(`#${panel}-panel`).hidden = panel !== name;
if (name === 'drafts' && !detailState.transitionsLoaded) loadDraftTransitions();
$('#local-history').hidden = name === 'jira';
if (name === 'drafts' && !state.jiraStatusesLoaded) loadJiraStatuses();
if (name === 'drafts' && !detailState.transitionsLoaded) loadDraftTransitions();
if (name === 'drafts' && detailState.draftId && !detailState.draftHistory.length) loadDraftHistory(detailState.draftId);
if (name === 'jira' && !detailState.jiraLoaded) loadJiraContent();
}
function draftIsDirty() {
return $('#draft-title').value !== detailState.savedTitle || $('#draft-body').value !== detailState.savedBody
|| detailState.targetTransitionId !== detailState.savedTargetTransitionId
|| detailState.targetStatus !== detailState.savedTargetStatus;
}
function clearCommentReview() {
detailState.review = null;
$('#comment-review').hidden = true;
$('#publish-confirmed').checked = false;
$('#publish-comment').disabled = true;
}
function clearStatusReview() {
detailState.statusReview = null;
$('#status-review').hidden = true;
$('#status-confirmed').checked = false;
$('#apply-status').disabled = true;
}
function renderDraftControls() {
const draft = detailState.drafts.find((item) => item.id === detailState.draftId);
const editable = !draft || draft.state === 'draft';
const statusEditable = editable && !detailState.busy && !detailState.statusBusy
&& !['applying', 'unknown'].includes(draft?.status_state);
const transitions = detailState.transitions || [];
const jiraStatuses = state.jiraStatuses || [];
const targetIsAvailable = transitions.some((transition) => transition.toStatus === detailState.targetStatus);
const statusOptions = ['<option value="">No status change</option>', ...jiraStatuses.map((status) => (
`<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`
))];
if (detailState.targetStatus && !jiraStatuses.includes(detailState.targetStatus)) {
statusOptions.push(`<option value="${escapeHtml(detailState.targetStatus)}">${escapeHtml(detailState.targetStatus)} · not in current Jira list</option>`);
}
$('#draft-status').innerHTML = statusOptions.join('');
$('#draft-status').value = detailState.targetStatus || '';
$('#draft-status').disabled = !statusEditable || !state.jiraStatusesLoaded;
$('#draft-title').readOnly = !editable || detailState.busy;
$('#draft-body').readOnly = !editable || detailState.busy;
$('#draft-save').disabled = !editable || detailState.busy || detailState.statusBusy || !$('#draft-title').value.trim()
|| (!$('#draft-body').value.trim() && !detailState.targetStatus);
$('#draft-review').disabled = !editable || !detailState.draftId || !$('#draft-body').value.trim() || draftIsDirty() || detailState.busy || detailState.statusBusy;
$('#draft-review-status').disabled = !detailState.draftId || !detailState.targetStatus || !targetIsAvailable
|| draftIsDirty() || detailState.busy || detailState.statusBusy || draft?.status_state !== 'pending';
$('#draft-history-restore').disabled = !$('#draft-history-select').value || !editable || detailState.busy || detailState.statusBusy;
$('#verify-status').hidden = !['applying', 'unknown'].includes(draft?.status_state);
$('#draft-status-feedback').textContent = draft?.status_state === 'applied'
? `Status changed in Jira · ${formatNoteTimestamp(draft.status_applied_at)}`
: draft?.status_state === 'unknown' ? 'Status result unknown. Verify Jira before continuing.'
: draft?.status_state === 'applying' ? 'Status transition in progress. Do not retry.'
: detailState.targetStatus && !targetIsAvailable ? 'This status is saved as a plan but is not currently available for this ticket.'
: detailState.targetStatus ? 'Status change saved locally; Jira has not been changed.' : '';
$('#publish-comment').disabled = detailState.busy || !detailState.review?.canPublish || !$('#publish-confirmed').checked;
$('#apply-status').disabled = detailState.busy || detailState.statusBusy
|| !detailState.statusReview?.canApply || !$('#status-confirmed').checked;
$('#draft-receipt').hidden = !draft || draft.state === 'draft';
if (draft && draft.state !== 'draft') {
$('#draft-receipt').href = draft.comment_url || state.issues.find((issue) => issue.key === state.selectedKey)?.url || '#';
$('#draft-receipt').textContent = draft.state === 'published' ? `Open published comment · ${formatDate(draft.published_at)}` : 'Open Jira to verify publication';
}
renderNoteControls();
}
function loadDraftEditor(draft) {
detailState.draftId = draft?.id ?? null;
detailState.draftVersion = draft?.version ?? null;
detailState.savedTitle = draft?.title ?? 'Update';
detailState.savedBody = draft?.body ?? '';
detailState.targetTransitionId = draft?.target_transition_id ?? null;
detailState.targetStatus = draft?.target_status ?? null;
detailState.savedTargetTransitionId = detailState.targetTransitionId;
detailState.savedTargetStatus = detailState.targetStatus;
detailState.historyDraftId = null;
detailState.draftHistory = [];
detailState.sourceNoteId = draft?.source_note_id ?? null;
detailState.sourceNoteVersion = draft?.source_note_version ?? null;
$('#draft-title').value = detailState.savedTitle;
$('#draft-body').value = detailState.savedBody;
$('#draft-history-select').innerHTML = '';
$('#draft-history-controls').hidden = true;
clearStatusReview();
clearCommentReview();
renderDraftControls();
}
async function draftRequest(path, method = 'GET', body) {
const response = await fetch(path, {
method,
headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrfToken || '' },
...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'The draft request failed.');
return data;
}
async function loadDrafts() {
const key = state.selectedKey;
const serial = detailState.serial;
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts`);
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.drafts = data.drafts;
renderDraftControls();
if (detailState.draftId) await loadDraftHistory(detailState.draftId);
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
}
}
async function loadDraftTransitions() {
const key = state.selectedKey;
const serial = detailState.serial;
if (!key) return;
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/transitions`);
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.transitions = data.transitions;
detailState.transitionsLoaded = true;
renderDraftControls();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-status-feedback').textContent = error.message;
}
}
async function loadJiraStatuses() {
if (!state.selectedKey) return;
const serial = detailState.serial;
try {
const data = await draftRequest('/api/jira/statuses');
if (serial !== detailState.serial) return;
state.jiraStatuses = data.statuses;
state.jiraStatusesLoaded = true;
renderDraftControls();
} catch (error) {
if (serial === detailState.serial) $('#draft-status-feedback').textContent = error.message;
}
}
async function loadDraftHistory(draftId) {
if (!draftId) {
detailState.draftHistory = [];
detailState.historyDraftId = null;
$('#draft-history-controls').hidden = true;
return;
}
if (detailState.historyDraftId === draftId) return;
const key = state.selectedKey;
const serial = detailState.serial;
detailState.historyDraftId = draftId;
detailState.draftHistory = [];
$('#draft-history-controls').hidden = true;
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${draftId}/history`);
if (key !== state.selectedKey || serial !== detailState.serial || draftId !== detailState.draftId) return;
detailState.draftHistory = data.versions;
$('#draft-history-select').innerHTML = '<option value="">Choose a saved version</option>'
data.versions.map((version) => `<option value="${version.version}">Version ${version.version} · ${escapeHtml(formatNoteTimestamp(version.saved_at))}</option>`).join('');
$('#draft-history-select').value = '';
$('#draft-history-controls').hidden = !data.versions.length;
renderDraftControls();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
}
}
function restoreDraftHistory() {
const version = detailState.draftHistory.find((item) => String(item.version) === $('#draft-history-select').value);
if (!version || (draftIsDirty() && !window.confirm('Replace the unsaved draft with this saved version?'))) return;
clearCommentReview();
clearStatusReview();
$('#draft-title').value = version.title;
$('#draft-body').value = version.body;
detailState.sourceNoteId = version.source_note_id;
detailState.sourceNoteVersion = version.source_note_version;
detailState.targetTransitionId = version.target_transition_id;
detailState.targetStatus = version.target_status;
renderDraftControls();
$('#draft-feedback').textContent = `Version ${version.version} restored locally. Save draft locally to keep it.`;
}
function prepareDraftFromSelection() {
if (detailState.busy || detailState.noteBusy || detailState.statusBusy) return;
const notes = $('#notes-input');
const selected = notes.value.slice(notes.selectionStart, notes.selectionEnd).trim();
if (!selected) return;
if (draftIsDirty() && !window.confirm('Replace the unsaved comment draft?')) return;
loadDraftEditor(null);
if (detailState.noteId && !noteIsDirty()) {
detailState.sourceNoteId = detailState.noteId;
detailState.sourceNoteVersion = detailState.noteVersion;
}
$('#draft-body').value = selected;
$('#draft-feedback').textContent = '';
switchDetailTab('drafts');
$('#draft-body').focus();
}
async function saveCommentDraft() {
if (detailState.busy || detailState.statusBusy) return;
const key = state.selectedKey;
const serial = detailState.serial;
const id = detailState.draftId;
detailState.busy = true;
clearCommentReview();
renderDraftControls();
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', {
title: $('#draft-title').value, body: $('#draft-body').value, version: detailState.draftVersion,
sourceNoteId: detailState.sourceNoteId, sourceNoteVersion: detailState.sourceNoteVersion,
targetTransitionId: detailState.targetTransitionId, targetStatus: detailState.targetStatus,
});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.drafts = [data.draft, ...detailState.drafts.filter((draft) => draft.id !== data.draft.id)];
loadDraftEditor(null);
$('#draft-feedback').textContent = 'Draft saved locally. Nothing was posted to Jira.';
await loadDrafts();
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.busy = false;
renderDraftControls();
}
}
}
async function reviewCommentDraft() {
if (detailState.busy || detailState.statusBusy || draftIsDirty() || !detailState.draftId) return;
const key = state.selectedKey;
const serial = detailState.serial;
detailState.busy = true;
renderDraftControls();
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${detailState.draftId}/review`, 'POST', {});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.review = data;
$('#review-ticket').textContent = `${data.issueKey} · ${data.summary}`;
$('#review-body').textContent = data.body;
$('#publish-confirmation-label').textContent = `I confirm posting this exact comment to ${data.issueKey}.`;
$('#publish-confirmed').checked = false;
$('#authorize-comments').hidden = data.canPublish;
$('#comment-review').hidden = false;
$('#draft-feedback').textContent = data.canPublish ? '' : 'Jira comment publishing is not yet authorized.';
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.busy = false;
renderDraftControls();
}
}
}
async function reviewDraftStatus() {
if (detailState.busy || detailState.statusBusy || draftIsDirty() || !detailState.draftId || !detailState.targetStatus) return;
const key = state.selectedKey;
const serial = detailState.serial;
detailState.statusBusy = true;
clearStatusReview();
renderDraftControls();
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${detailState.draftId}/review-status`, 'POST', {});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.statusReview = data;
$('#status-review-ticket').textContent = `${data.issueKey} · ${data.summary}`;
$('#status-review-diff').textContent = `${data.currentStatus} → ${data.targetStatus}`;
$('#status-confirmation-label').textContent = `I confirm changing ${data.issueKey} from ${data.currentStatus} to ${data.targetStatus} in Jira.`;
$('#status-confirmed').checked = false;
$('#authorize-jira-changes').hidden = data.canApply;
$('#status-review').hidden = false;
$('#draft-feedback').textContent = data.canApply ? '' : 'Authorize Jira changes before applying this transition.';
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.statusBusy = false;
renderDraftControls();
}
}
}
async function applyDraftStatus() {
if (detailState.busy || detailState.statusBusy || !detailState.statusReview?.canApply
|| !$('#status-confirmed').checked || draftIsDirty()) return;
const key = state.selectedKey;
const serial = detailState.serial;
const draftId = detailState.draftId;
const review = detailState.statusReview;
detailState.statusBusy = true;
renderDraftControls();
$('#draft-feedback').textContent = 'Applying Jira status transition…';
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${draftId}/apply-status`, 'POST', {
reviewToken: review.reviewToken, confirmed: true,
});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.drafts = [data.draft, ...detailState.drafts.filter((draft) => draft.id !== draftId)];
loadDraftEditor(data.draft);
$('#draft-feedback').textContent = data.alreadyApplied ? 'This status transition was already applied.' : 'Jira status changed.';
await loadDrafts();
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) {
clearStatusReview();
$('#draft-feedback').textContent = error.message;
await loadDrafts();
await loadLocalHistory();
}
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.statusBusy = false;
renderDraftControls();
}
}
}
async function verifyDraftStatus() {
if (detailState.statusBusy || !detailState.draftId) return;
const key = state.selectedKey;
const serial = detailState.serial;
const draftId = detailState.draftId;
detailState.statusBusy = true;
renderDraftControls();
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${draftId}/verify-status`, 'POST', {});
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.drafts = [data.draft, ...detailState.drafts.filter((draft) => draft.id !== draftId)];
loadDraftEditor(data.draft);
$('#draft-feedback').textContent = data.draft.status_state === 'applied'
? 'Jira confirms the status change was applied.'
: data.draft.status_state === 'pending'
? 'Jira still shows the prior status. Review the transition again before applying.'
: `Jira currently shows ${data.currentStatus}; check the ticket before continuing.`;
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#draft-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.statusBusy = false;
renderDraftControls();
}
}
}
async function publishCommentDraft() {
if (detailState.busy || detailState.statusBusy || !detailState.review?.canPublish || !$('#publish-confirmed').checked || draftIsDirty()) return;
const key = state.selectedKey;
const serial = detailState.serial;
const draftId = detailState.draftId;
const review = detailState.review;
detailState.busy = true;
renderDraftControls();
$('#draft-feedback').textContent = 'Publishing to Jira…';
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/drafts/${draftId}/publish`, 'POST', { reviewToken: review.reviewToken, confirmed: true });
if (key !== state.selectedKey || serial !== detailState.serial) return;
detailState.drafts = [data.draft, ...detailState.drafts.filter((draft) => draft.id !== draftId)];
loadDraftEditor(data.draft);
detailState.jiraLoaded = false;
$('#draft-feedback').textContent = 'Comment published to Jira.';
await loadDrafts();
if (detailState.sourceNoteId) await loadNoteJournal();
await loadLocalHistory();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) {
clearCommentReview();
$('#draft-feedback').textContent = error.message;
await loadDrafts();
if (detailState.sourceNoteId) await loadNoteJournal();
await loadLocalHistory();
}
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.busy = false;
renderDraftControls();
}
}
}
function jiraRichHtml(adf, html, issueKey, attachments = []) {
if (!html || !window.DOMPurify) return escapeHtml(jiraText(adf).trim());
const fragment = window.DOMPurify.sanitize(html, {
RETURN_DOM_FRAGMENT: true,
ALLOWED_TAGS: ['p', 'div', 'span', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'sub', 'sup',
'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr',
'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'a', 'img'],
ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'start'],
ALLOW_DATA_ATTR: false,
ALLOW_ARIA_ATTR: false,
});
const issue = state.issues.find((item) => item.key === issueKey)
|| state.documentationItems.find((item) => item.issue_key === issueKey);
const baseUrl = issue?.url || window.location.href;
const supported = (attachments || []).filter((item) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(item.mimeType));
const imagePath = (source, filename = '') => {
let id = '';
try {
const path = new URL(source || '', baseUrl).pathname;
const match = path.match(//(?:rest/api/(?:2|3)/attachment/(?:content|thumbnail)/|secure/attachment/)(\d+)(?:/|$)/);
if (match) id = match[1];
} catch { id = ''; }
const attachment = supported.find((item) => String(item.id) === id)
|| (filename ? supported.find((item) => item.filename === filename) : null);
return attachment && /^\d+$/.test(String(attachment.id))
? `/api/issues/${encodeURIComponent(issueKey)}/images/${attachment.id}` : '';
};
for (const link of fragment.querySelectorAll('a')) {
const href = link.getAttribute('href') || '';
const localImage = imagePath(href);
try {
const url = new URL(href, baseUrl);
if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Unsupported link');
link.setAttribute('href', localImage || url.href);
link.setAttribute('target', '_blank');
link.setAttribute('rel', 'noopener noreferrer');
} catch { link.removeAttribute('href'); }
}
for (const image of fragment.querySelectorAll('img')) {
const path = imagePath(image.getAttribute('src'), image.getAttribute('alt'));
if (path) {
image.setAttribute('src', path);
image.setAttribute('loading', 'lazy');
image.setAttribute('decoding', 'async');
image.setAttribute('referrerpolicy', 'no-referrer');
} else {
const unavailable = document.createElement('span');
unavailable.textContent = image.getAttribute('alt') ? `[Image unavailable: ${image.getAttribute('alt')}]` : '[Image unavailable]';
image.replaceWith(unavailable);
}
}
for (const table of fragment.querySelectorAll('table')) {
const wrapper = document.createElement('div');
wrapper.className = 'jira-table-scroll';
wrapper.setAttribute('tabindex', '0');
wrapper.setAttribute('role', 'region');
wrapper.setAttribute('aria-label', 'Jira table');
table.replaceWith(wrapper);
wrapper.appendChild(table);
}
const container = document.createElement('div');
container.className = 'jira-rich-content';
container.appendChild(fragment);
return container.outerHTML;
}
function renderJiraRichText(selector, adf, html, issueKey, attachments) {
if (html && window.DOMPurify) {
$(selector).innerHTML = jiraRichHtml(adf, html, issueKey, attachments);
} else {
$(selector).textContent = jiraText(adf).trim() || 'No description.';
}
}
function jiraText(document) {
if (typeof document === 'string') return document;
if (!document || typeof document !== 'object') return '';
if (document.type === 'text') return document.text || '';
if (document.type === 'hardBreak') return '
';
if (document.type === 'mention') return document.attrs?.text || '';
if (document.type === 'emoji') return document.attrs?.text || document.attrs?.shortName || '';
if (document.type === 'inlineCard') return document.attrs?.url || '';
const text = (document.content || []).map(jiraText).join('');
return ['paragraph', 'heading', 'codeBlock', 'listItem'].includes(document.type) ? `${text}
` : text;
}
async function loadJiraContent() {
const key = state.selectedKey;
const serial = detailState.serial;
$('#jira-feedback').textContent = 'Loading Jira details…';
$('#jira-description').textContent = '';
$('#jira-comments').innerHTML = '';
try {
const data = await draftRequest(`/api/issues/${encodeURIComponent(key)}/jira`);
if (key !== state.selectedKey || serial !== detailState.serial) return;
renderJiraRichText('#jira-description', data.description, data.descriptionHtml, key, data.attachments);
$('#jira-comments').innerHTML = data.comments.length ? data.comments.map((comment) => `<li><strong>${escapeHtml(comment.author)}</strong> <small>${escapeHtml(formatDate(comment.created))}</small><div class="jira-comment-content">${jiraRichHtml(comment.body, comment.bodyHtml, key, data.attachments)}</div></li>`).join('') : '<li>No comments.</li>';
$('#jira-feedback').textContent = data.total > data.comments.length ? `Showing the latest ${data.comments.length} of ${data.total} comments.` : '';
detailState.jiraLoaded = true;
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#jira-feedback').textContent = error.message;
}
}
function hasUnsavedTicketEdits() {
const issue = state.issues.find((item) => item.key === state.selectedKey);
return draftIsDirty() || noteIsDirty() || Boolean(issue && (
$('#next-step-input').value !== issue.nextStep
|| $('#follow-up-input').value !== issue.followUpDate || $('#watch-input').checked !== issue.watched
));
}
async function saveTracking() {
if (detailState.trackingBusy) {
detailState.trackingQueued = true;
return;
}
const key = state.selectedKey;
const serial = detailState.serial;
if (!key) return;
const tracking = {
nextStep: $('#next-step-input').value,
followUpDate: $('#follow-up-input').value,
watched: $('#watch-input').checked,
};
detailState.trackingBusy = true;
$('#save-feedback').textContent = 'Saving changes locally…';
try {
const response = await fetch(`/api/issues/${encodeURIComponent(key)}/tracking`, {
method: 'PUT',
headers: { 'Content-Type': 'application/json' },
body: JSON.stringify(tracking)
});
const data = await response.json();
if (key !== state.selectedKey || serial !== detailState.serial) return;
if (!response.ok) throw new Error(data.error || 'Could not save tracking.');
const issue = state.issues.find((item) => item.key === key);
Object.assign(issue, tracking);
$('#save-feedback').textContent = 'Tracking saved automatically.';
renderIssues();
} catch (error) {
if (key === state.selectedKey && serial === detailState.serial) $('#save-feedback').textContent = error.message;
} finally {
if (key === state.selectedKey && serial === detailState.serial) {
detailState.trackingBusy = false;
const saveQueued = detailState.trackingQueued;
detailState.trackingQueued = false;
if (saveQueued) saveTracking();
}
}
}
async function toggleWatch(issueKey) {
const issue = state.issues.find((item) => item.key === issueKey);
if (!issue) return;
try {
const response = await fetch(`/api/issues/${encodeURIComponent(issue.key)}/tracking`, {
method: 'PUT',
headers: { 'Content-Type': 'application/json' },
body: JSON.stringify({ nextStep: issue.nextStep, followUpDate: issue.followUpDate, watched: !issue.watched })
});
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not update follow status.');
issue.watched = !issue.watched;
renderIssues();
} catch (error) {
$('#error-banner').textContent = error.message;
$('#error-banner').hidden = false;
}
}
async function loadHistory(showHistory = true) {
const issueKey = state.selectedKey;
const issue = state.issues.find((item) => item.key === issueKey);
if (!issue) return;
const historySection = $('#history-section');
const list = $('#history-list');
if (showHistory) historySection.hidden = false;
list.innerHTML = '<li>Loading status history…</li>';
try {
const response = await fetch(`/api/issues/${encodeURIComponent(issueKey)}/history`);
const data = await response.json();
if (state.selectedKey !== issueKey) return;
if (!response.ok) throw new Error(data.error || 'Could not load status history.');
renderTicketStatus(issue, data);
list.innerHTML = data.history.length
? data.history.map((change) => `<li><strong>${escapeHtml(change.from)} → ${escapeHtml(change.to)}</strong><br>${escapeHtml(formatDate(change.date))}</li>`).join('')
: '<li>No status changes were returned by Jira.</li>';
} catch (error) {
if (state.selectedKey !== issueKey) return;
$('#jira-feedback').textContent = error.message;
list.innerHTML = `<li>${escapeHtml(error.message)}</li>`;
}
}
function buildDigest() {
const active = scopedIssues().filter((issue) => !isDone(issue));
const stale = active.filter((issue) => daysSince(issue.updated) >= staleAfterDays);
const due = active.filter(isDue);
const watched = active.filter((issue) => issue.watched);
const items = [];
const testing = active.filter((issue) => issue.baTestingWarning);
if (testing.length) items.push(`<li><strong>${testing.length}</strong> BA ticket${testing.length === 1 ? '' : 's'} in UAT / QA testing: ${testing.map((issue) => escapeHtml(issue.key)).join(', ')}.</li>`);
if (due.length) items.push(`<li><strong>${due.length}</strong> follow-up${due.length === 1 ? '' : 's'} due: ${due.map((issue) => escapeHtml(issue.key)).join(', ')}.</li>`);
if (stale.length) items.push(`<li><strong>${stale.length}</strong> ticket${stale.length === 1 ? '' : 's'} have not changed in 7+ days: ${stale.map((issue) => escapeHtml(issue.key)).join(', ')}.</li>`);
if (watched.length) items.push(`<li>You are following <strong>${watched.length}</strong> active ticket${watched.length === 1 ? '' : 's'}.</li>`);
const changed = recentlyChangedIssues();
items.push(`<li><strong>${changed.length}</strong> ticket${changed.length === 1 ? '' : 's'} changed in the last ${recentChangeDays} days${changed.length ? `: ${changed.map((issue) => escapeHtml(issue.key)).join(', ')}` : ''}.</li>`);
const recent = recentlyUpdatedIssues();
const recentHtml = recent.length
? `<ul class="recent-updates">${recent.map((issue) => `<li><div><a href="${escapeHtml(issue.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(issue.key)}</a> <span>${escapeHtml(issue.summary)}</span></div><small>${escapeHtml(issue.status)} · ${escapeHtml(formatDate(issue.updated))} ${escapeHtml(new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(parseDate(issue.updated)))}</small></li>`).join('')}</ul>`
: `<p>No tickets changed in the last ${recentChangeDays} days.</p>`;
const result = $('#digest-result');
result.innerHTML = `<div class="digest-focus"><h3 class="brief-section-heading">Follow-ups & activity</h3><ul>${items.join('')}</ul></div><div class="digest-recent"><h3 class="recent-heading">Recently updated · Last ${recentChangeDays} days</h3>${recentHtml}</div>`;
result.hidden = false;
$('#digest-panel').classList.add('expanded');
$('#digest-button').textContent = 'Hide brief';
}
$('#refresh-button').addEventListener('click', loadIssues);
$('#documentation-select-all').addEventListener('change', (event) => {
if (documentationState.busy) return;
documentationState.selected = event.target.checked ? new Set(filteredIssues()
.filter((issue) => documentationMark(issue.key).state === 'queued').map((issue) => issue.key)) : new Set();
renderIssues();
});
$('#documentation-select-mode').addEventListener('click', () => {
if (documentationState.busy) return;
documentationState.selecting = !documentationState.selecting;
documentationState.view = 'all';
documentationState.selected.clear();
$('#documentation-feedback').textContent = '';
renderIssues();
});
$('#documentation-clear-selection').addEventListener('click', () => {
if (documentationState.busy) return;
documentationState.selected.clear();
renderIssues();
});
$('#ticket-rows').addEventListener('change', (event) => {
const checkbox = event.target.closest('[data-select-documentation]');
if (!checkbox || documentationState.busy) return;
if (documentationMark(checkbox.dataset.selectDocumentation).state !== 'queued') return;
if (checkbox.checked) documentationState.selected.add(checkbox.dataset.selectDocumentation);
else documentationState.selected.delete(checkbox.dataset.selectDocumentation);
renderIssues();
});
$('#documentation-exclude').addEventListener('click', () => openDocumentationMark('excluded'));
$('#documentation-review').addEventListener('click', openSelectedWordBatch);
$('#documentation-mark').addEventListener('click', () => openDocumentationMark('documented'));
$('#documentation-restore').addEventListener('click', () => openDocumentationMark('queued'));
$('#documentation-mark-save').addEventListener('click', saveDocumentationMark);
$('#documentation-drafts-list').addEventListener('click', (event) => {
const download = event.target.closest('[data-download-documentation-draft]');
const publish = event.target.closest('[data-publish-documentation-draft]');
if (download) downloadDocumentationDraft(download.dataset.downloadDocumentationDraft);
if (publish) openDraftPublication(publish.dataset.publishDocumentationDraft);
});
['#documentation-reference', '#documentation-mark-confirmed'].forEach((selector) => {
$(selector).addEventListener('input', () => {
$('#documentation-mark-save').disabled = documentationState.busy
|| (documentationState.markTarget === 'documented' && (!$('#documentation-reference').value.trim() || !$('#documentation-mark-confirmed').checked));
});
});
$('#everyone-filter').addEventListener('click', () => setEveryoneScope(state.scope !== 'everyone'));
$('#workspace-settings-button').addEventListener('click', openWorkspaceSettings);
$('#workspace-settings-cancel').addEventListener('click', () => $('#workspace-settings-dialog').close());
$('#workspace-settings-add').addEventListener('click', addWorkspaceProject);
$('#workspace-project-picker').addEventListener('keydown', (event) => {
if (event.key === 'Enter') { event.preventDefault(); addWorkspaceProject(); }
});
$('#workspace-settings-rows').addEventListener('change', (event) => {
if (!event.target.matches('[data-project-mode]')) return;
const row = event.target.closest('[data-workspace-row]');
row.querySelector('.workspace-role-options').hidden = event.target.value !== 'mine';
row.querySelectorAll('[data-project-role]').forEach((input) => { input.disabled = event.target.value !== 'mine'; });
});
$('#workspace-settings-rows').addEventListener('click', (event) => {
const remove = event.target.closest('[data-remove-workspace]');
if (!remove) return;
workspaceSettingsState.projects = collectWorkspaceSettings();
workspaceSettingsState.projects.splice(Number(remove.dataset.removeWorkspace), 1);
renderWorkspaceSettings();
});
$('#workspace-settings-save').addEventListener('click', saveWorkspaceSettings);
$('#person-picker').addEventListener('click', togglePeoplePanel);
$('#person-self').addEventListener('click', () => selectPerson('', ''));
$('#person-search').addEventListener('input', queuePeopleSearch);
$('#person-results').addEventListener('click', (event) => {
const button = event.target.closest('[data-person-id]');
if (button) selectPerson(button.dataset.personId, button.dataset.personName);
});
$('#person-panel').addEventListener('keydown', handlePeopleKeydown);
document.addEventListener('pointerdown', handlePeopleOutsideClick);
document.addEventListener('scroll', positionPeoplePanel, true);
window.addEventListener('resize', positionPeoplePanel);
$('.role-switch').addEventListener('click', (event) => {
const button = event.target.closest('[data-role]');
if (!button) return;
selectTicketRole(button.dataset.role);
});
$('#show-ba-testing').addEventListener('click', async () => {
if (state.scope !== 'mine') await selectPerson('', '');
state.filter = 'testing-attention';
state.role = 'ba';
state.search = '';
document.querySelectorAll('[data-role]').forEach((button) => {
button.setAttribute('aria-pressed', String(button.dataset.role === 'ba'));
});
$('#search-input').value = '';
document.querySelectorAll('.filter-button').forEach((button) => {
button.classList.toggle('active', button.dataset.filter === 'testing-attention');
button.setAttribute('aria-pressed', String(button.dataset.filter === 'testing-attention'));
});
renderIssues();
});
$('#search-input').addEventListener('input', (event) => { state.search = event.target.value; renderIssues(); });
$('#sprint-filter').addEventListener('change', (event) => {
sprintFilterState.selected = event.target.value;
sprintFilterState.selectedName = event.target.selectedOptions[0]?.textContent || '';
renderIssues();
});
$('.filters').addEventListener('click', (event) => {
const button = event.target.closest('[data-filter]');
if (!button) return;
state.filter = button.dataset.filter;
document.querySelectorAll('.filter-button').forEach((item) => {
item.classList.toggle('active', item === button);
item.setAttribute('aria-pressed', String(item === button));
});
renderIssues();
});
$('#ticket-rows').addEventListener('click', (event) => {
const watch = event.target.closest('[data-watch]');
const open = event.target.closest('[data-open]');
const jiraView = event.target.closest('[data-jira-view]');
const documentation = event.target.closest('[data-documentation]');
if (watch) toggleWatch(watch.dataset.watch);
if (open) openTicket(open.dataset.open);
if (jiraView) openJiraQuickView(jiraView.dataset.jiraView, jiraView);
if (documentation) queueIssueForDocumentation(documentation.dataset.documentation);
});
$('#word-preview-close').addEventListener('click', () => $('#word-preview-dialog').close());
$('#word-document-file').addEventListener('change', updateLocalDraftSource);
$('#word-draft-base').addEventListener('change', updateLocalDraftSource);
$('#word-create-local-draft').addEventListener('click', updateSelectedWordAutomatically);
$('#word-preview-dialog').addEventListener('cancel', (event) => {
if (documentationState.busy) event.preventDefault();
});
$('#word-batch-ticket').addEventListener('change', (event) => switchWordBatchTicket(event.target.value));
$('#word-section-heading').addEventListener('change', updateWordTargetOptions);
$('#word-target-paragraph').addEventListener('change', updateWordTargetText);
$('#word-mode-insert').addEventListener('change', () => {
state.wordChangeMode = 'insert';
updateWordTargetOptions();
});
$('#word-mode-update').addEventListener('change', () => {
state.wordChangeMode = 'update';
updateWordTargetOptions();
});
$('#word-paragraph').addEventListener('input', updateWordPreviewAvailability);
$('#word-inspect').addEventListener('click', inspectWordDocument);
$('#word-preview-download').addEventListener('click', downloadWordPreview);
$('#jira-quick-close').addEventListener('click', closeJiraQuickView);
$('#jira-quick-hierarchy').addEventListener('click', (event) => {
if (!event.target.closest('[data-retry-hierarchy]')) return;
const key = $('#jira-quick-key').textContent;
$('#jira-quick-hierarchy').innerHTML = '<p class="hierarchy-empty">Loading hierarchy…</p>';
loadIssueHierarchy(key, '#jira-quick-hierarchy', jiraQuickViewSerial, true);
});
$('#ticket-hierarchy').addEventListener('click', (event) => {
if (!event.target.closest('[data-retry-hierarchy]') || !state.selectedKey) return;
$('#ticket-hierarchy').innerHTML = '<p class="hierarchy-empty">Loading hierarchy…</p>';
loadIssueHierarchy(state.selectedKey, '#ticket-hierarchy', detailState.serial);
});
$('#jira-quick-view').addEventListener('keydown', (event) => {
if (event.key === 'Escape') {
event.preventDefault();
closeJiraQuickView();
}
});
['#watch-input', '#next-step-input', '#follow-up-input'].forEach((selector) => {
$(selector).addEventListener('change', saveTracking);
});
$('#note-save').addEventListener('click', saveJournalNote);
$('#note-new').addEventListener('click', newJournalNote);
$('#note-journal').addEventListener('click', (event) => {
const edit = event.target.closest('[data-edit-note]');
const prepare = event.target.closest('[data-prepare-note]');
const removeNote = event.target.closest('[data-remove-note]');
const openDraft = event.target.closest('[data-open-draft]');
const prepareJira = event.target.closest('[data-prepare-jira]');
const removeDraft = event.target.closest('[data-remove-draft]');
if (edit) editJournalNote(Number(edit.dataset.editNote));
if (prepare) prepareDraftFromNote(Number(prepare.dataset.prepareNote));
if (removeNote) removeJournalNote(Number(removeNote.dataset.removeNote));
if (openDraft) openDraftFromHistory(Number(openDraft.dataset.openDraft));
if (prepareJira) prepareDraftForJira(Number(prepareJira.dataset.prepareJira));
if (removeDraft) removeDraftFromHistory(Number(removeDraft.dataset.removeDraft),
removeDraft.dataset.removeVersion === undefined ? null : Number(removeDraft.dataset.removeVersion));
});
$('.detail-tabs').addEventListener('click', (event) => {
const button = event.target.closest('[data-detail-tab]');
if (button) switchDetailTab(button.dataset.detailTab);
});
$('.detail-tabs').addEventListener('keydown', (event) => {
if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
const buttons = [...document.querySelectorAll('[data-detail-tab]')];
const index = buttons.indexOf(event.target);
if (index < 0) return;
event.preventDefault();
const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
: (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
switchDetailTab(buttons[next].dataset.detailTab);
buttons[next].focus();
});
for (const event of ['select', 'keyup', 'mouseup', 'input']) $('#notes-input').addEventListener(event, () => {
const notes = $('#notes-input');
$('#prepare-draft-button').disabled = !notes.value.slice(notes.selectionStart, notes.selectionEnd).trim();
});
$('#prepare-draft-button').addEventListener('click', prepareDraftFromSelection);
for (const selector of ['#draft-title', '#draft-body']) $(selector).addEventListener('input', () => {
clearCommentReview();
clearStatusReview();
renderDraftControls();
});
$('#draft-status').addEventListener('change', () => {
detailState.targetStatus = $('#draft-status').value || null;
detailState.targetTransitionId = null;
clearCommentReview();
clearStatusReview();
renderDraftControls();
});
$('#draft-history-select').addEventListener('change', renderDraftControls);
$('#draft-history-restore').addEventListener('click', restoreDraftHistory);
$('#draft-save').addEventListener('click', saveCommentDraft);
$('#draft-review').addEventListener('click', reviewCommentDraft);
$('#draft-review-status').addEventListener('click', reviewDraftStatus);
$('#cancel-comment-review').addEventListener('click', clearCommentReview);
$('#cancel-status-review').addEventListener('click', clearStatusReview);
$('#publish-confirmed').addEventListener('change', renderDraftControls);
$('#status-confirmed').addEventListener('change', renderDraftControls);
$('#publish-comment').addEventListener('click', publishCommentDraft);
$('#apply-status').addEventListener('click', applyDraftStatus);
$('#verify-status').addEventListener('click', verifyDraftStatus);
$('#ticket-dialog').addEventListener('cancel', (event) => {
if (detailState.busy || detailState.noteBusy || detailState.statusBusy || (hasUnsavedTicketEdits() && !window.confirm('Close without saving your changes?'))) event.preventDefault();
});
$('#ticket-dialog form').addEventListener('submit', (event) => {
if (detailState.busy || detailState.noteBusy || detailState.statusBusy || (hasUnsavedTicketEdits() && !window.confirm('Close without saving your changes?'))) event.preventDefault();
});
window.addEventListener('beforeunload', (event) => {
if ($('#ticket-dialog').open && (detailState.busy || detailState.noteBusy || detailState.statusBusy || hasUnsavedTicketEdits())) {
event.preventDefault();
event.returnValue = '';
}
});
$('#history-button').addEventListener('click', () => loadHistory(true));
$('#disconnect-button').addEventListener('click', async () => {
const button = $('#disconnect-button');
button.disabled = true;
try {
const response = await fetch('/auth/disconnect', { method: 'POST' });
const data = await response.json();
if (!response.ok) throw new Error(data.error || 'Could not disconnect Atlassian.');
await loadIssues();
} catch (error) {
$('#error-banner').textContent = error.message;
$('#error-banner').hidden = false;
} finally {
button.disabled = false;
}
});
$('#digest-button').addEventListener('click', () => {
if ($('#digest-result').hidden) buildDigest();
else {
$('#digest-result').hidden = true;
$('#digest-panel').classList.remove('expanded');
$('#digest-button').innerHTML = 'Build brief <span aria-hidden="true">→</span>';
}
});
LoadIssues();