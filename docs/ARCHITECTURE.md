# AXIS architecture

Flask serves Jinja templates and browser JavaScript. The frontend lazily loads ticket tabs through the JSON API. Session cookies and CSRF checks guard local mutations. Flask initializes SQLite tables through `get_db` and the owning modules. The configured Jira provider supplies issue data; the fictional provider keeps its own state.

The [knowledge index](../knowledge.py) uses SQLite FTS5 for bounded retrieval. It checks Jira access and freshness before returning indexed ticket matches. Local Word and learning evidence remains scoped to the linked ticket. The intelligence briefing uses these sources without model inference.

The [AI router](../ai_router.py) checks the local Ollama catalog and task budget. [Intelligence](../intelligence.py) owns source selection, proposal validation and approval. The cache keys include source and model fingerprints. Proposal review and external write actions are separate.

The [Word workflow](../documentation_intelligence.py) links a document hash and Jira evidence to an impact report. [Word revisions](../word_review.py) produce a separate DOCX. [Learning](../documentation_learning.py) compares original, proposed and explicitly approved versions and serves validated guidance. [Confluence](../confluence_workflow.py) has its own page versions, drafts and approval records.

See [Decisions](DECISIONS.md) for constraints and [Project map](PROJECT_MAP.md) for entry points.
