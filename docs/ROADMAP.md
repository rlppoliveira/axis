# AXIS roadmap

This roadmap supersedes the initial implementation sequence. [Progress](PROGRESS.md) records existing capabilities and verification. The approved documentation roadmap ends with Phase 5. The former Phase 6 for Confluence improvements was dropped because Confluence will not be adopted.

| Phase | Scope | Dependency |
| ----- | ----- | ---------- |
| 1. Consolidation and regression fixes | Verify Private Notes. Restore batch proposals through the shared AI Router, cache, budgets and telemetry. Reuse Word rendering and verify legacy dependencies before cleanup. Preserve current data and workflows. | Explicit Phase 1 approval. |
| 2. Intelligent Word updates and unified review | Recommend evidenced operations against existing guides, including when no change is warranted. Reuse verified guide versions, allow manual adjustments, detect conflicts and combine multiple tickets or operations in one tracked review. Flag unsupported structural changes for Word editing. Unify approval, upload and version history across Docs and the queue. | Phase 1 service and compatibility checks. |
| 3. Knowledge Engine integration | Retrieve authorized, versioned excerpts from Jira history, existing guides, internal and Broadcom release notes and guides, functional relationships and validated learning. Start with FTS5. Evaluate whether semantic retrieval adds value. Distinguish standard Clarity behavior, customizations and verified production state. | Phase 2 proposal and evidence contracts, plus authorized source access. |
| 4. Continuous Learning and cross-ticket retrieval | Compare relevant structural, formatting and text differences across V1, V2 and V3. Generate scoped candidates with provenance and explicit validation. Retrieve relevant validated learning across tickets and measure its effect against equivalent evidence. | Phase 2 version lineage and Phase 3 retrieval and authorization. |
| 5. Release Documentation and Documentation Audit | Assess visible Jira version members against an existing guide and select a bounded batch for Word. Audit guide structure and selected Jira evidence. Route both through shared proposals, Review Queue and Version History. | Verified Word review, knowledge retrieval and learning from phases 2–4. |

## Phase 1 implementation plan

1. Keep the Private Notes regression test as a gate. Capture the existing ticket and queue behavior, stored draft references and download contracts before changing the batch path.
2. Check the existing Intelligence proposal collection, validation and cache in `intelligence.py` and the batch evidence and validation helpers in `app.py`. Reuse those pieces to replace the missing `documentation_review.py` dependency and route batch AI through `ai_router.py`. Keep any recovered style guidance subject to source authorization. Apply shared model selection, budgets, bounded retries, cache and telemetry to each AI stage and enforce a batch-wide execution budget.
3. Reuse `word_review.py` for native revision creation, Jira comments and DOCX package preservation. Preserve queue responses, per-ticket exceptions, saved drafts and existing revision history, footer and contents behavior where applicable. Phase 2 owns the unified multi-operation review and approval experience.
4. Check callers and coverage for duplicated Word inspection, paragraph matching, revision and comment helpers, the hidden manual preview controls, and the preview and auto-update endpoints. Remove only components whose dependencies and replacements have been verified. Preserve old draft downloads and Word approval records throughout.

### Phase 1 acceptance

- The frontend regression covers Private Notes save, reopen and draft restoration. The ticket Docs flow and existing queue actions remain reachable.
- An eligible batch produces a tracked draft through the shared router without the missing helper. Tests exercise partial exceptions, disabled AI, unavailable models, invalid output and budget exhaustion. Cache tests verify reuse for identical inputs and misses after relevant source, guidance or model changes. Telemetry records outcomes and usage without document or Jira content.
- Existing queue records, draft files, reference versions and Word approvals still load. Representative DOCX tests verify source hashes, unaffected package parts, Jira comments and native insertions and deletions. A Microsoft Word smoke test verifies accept and reject behavior and exercises the applicable revision history, footer and contents behavior.
- Any removal is covered by caller checks and regression tests. Run targeted backend tests, the frontend integration and the broader backend suite before calling the phase complete.
