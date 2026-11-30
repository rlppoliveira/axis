# AXIS decisions

- Extend the existing Flask and SQLite application with shared modules. Keep the established ticket tabs and use contextual actions within them.
- Default to local processing. Use deterministic processing for extraction and comparison, and Ollama for supported proposal tasks. External AI requires separate authorization.
- Keep source provenance and distinguish Jira workflow status from verified releases. User guidance must be explicitly validated, scoped and revocable. Keep it in application storage independently of the model.
- Keep Word and Confluence independent. Preserve the original Word document, create a separate review copy, and record a final version only after explicit approval. Confluence publication requires a distinct confirmation and a matching source version.
- Treat source text as untrusted data. Check current permissions and versions before external operations. Use fictional data while real access is unavailable.
- Validate one approved implementation phase at a time. Major architectural changes require approval.

See [Architecture](ARCHITECTURE.md) for current behavior and [Progress](PROGRESS.md) for validation and blockers.
