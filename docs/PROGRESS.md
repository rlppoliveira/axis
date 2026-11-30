# AXIS progress

Verified on 30 November 2026. Validation used fictional data unless noted.

Repository working rules and selective use of project memory are documented in [AGENTS.md](../AGENTS.md).

| Module                  | Implemented and verified                                                                                                                                        | Blockers or next steps                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Jira workspace          | Demo issue detail, editing, notes, activity, and related context.                                                                                               | A real Jira deployment requires the authorized Atlassian adapter, absent from this checkout. |
| AI and briefing         | Local Ollama routing, deterministic briefing, proposal review, cache, and execution metrics.                                                                    | Expand quality evaluation with authorized fixtures before relying on broader coverage.       |
| Docs and Word           | One Jira and one DOCX per impact analysis. Native tracked insertions, replacements, titles and subtitles were accepted and rejected in Microsoft Word.          | Consolidated release analysis and full guide audits remain unverified.                       |
| Word learning           | Original, proposal and approved versions are kept. Text comparison includes table paragraphs. Validated guidance can be revoked.                                | Layout is outside comparison scope. Ambiguous outcomes require review.                       |
| Knowledge and Discovery | Project Jira history imports in batches. Ticket Word evidence and confirmed references are searchable. Validate idea is available in Related and the workspace. | Coverage depends on sources and imported batches. Retrieval uses term matching.              |
| Confluence              | Independent page review, history and publication conflicts verified in the simulator. Cloud reader tested with mocked responses.                                | Real reads require approved credentials and page IDs. Publication is demo-only.              |

Latest Word quality changes flag missing planned-release wording and distinguish a system result from a manual check. Filtering covers recognized instruction patterns in source text.

Validation: 48 backend tests passed. The frontend integration passed before the final Python-only regex adjustment. With `qwen3:4b`, three synthetic cases passed three fresh generations each and all nine cache replays. See [README](../README.md) for commands and [Roadmap](ROADMAP.md) for phase order.
