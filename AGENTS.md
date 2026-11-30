# AXIS Working Rules

## Token and Context Management

- Minimize unnecessary AI token consumption and limit command output to relevant information.
- Inspect only files and code relevant to the current task.
- Use targeted searches instead of scanning the entire repository.
- Avoid repeatedly reading unchanged files.
- Reuse existing services and components.
- Apply focused patches instead of rewriting entire files.
- Do not refactor unrelated code.
- Run targeted tests first and broader tests when required.
- Avoid unnecessary subagents and parallel AI tasks.
- Keep explanations and final summaries concise.
- Stop and report blockers instead of repeatedly attempting unsuccessful solutions.

## Repository Exploration Exclusions

Exclude these paths from routine searches, listings, and inspection unless the task requires them:

- `node_modules/`, `.venv/`, `venv/`, `**/__pycache__/`, `.git/`
- `dist/`, `build/`, `logs/`, `backups/`, `uploads/`, `coverage/`
- `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`

Avoid large generated files, binary documents, databases, and lockfiles unless relevant. Never access credentials, environment secrets, or confidential organizational documents unnecessarily. These exclusions allow legitimate Git commands, authorized dependency inspection, and required testing.

## Persistent Project Memory

Read only the documents or sections relevant to the current task:

- [Project map](docs/PROJECT_MAP.md) to locate components.
- [Architecture](docs/ARCHITECTURE.md) to understand dependencies.
- [Progress](docs/PROGRESS.md) to recover verified implementation status.
- [Decisions](docs/DECISIONS.md) to check approved choices.
- [Roadmap](docs/ROADMAP.md) to confirm the approved phase.

Prefer current source code when verifying implementation. Report and correct relevant documentation inconsistencies.

## Session Management

- Work on one defined objective at a time. Resume from the latest verified status and avoid repeating completed phases.
- Update the relevant section of `docs/PROGRESS.md` after meaningful work. Update `docs/DECISIONS.md` only for newly approved decisions and `docs/PROJECT_MAP.md` only when the project structure changes.
- Keep one canonical progress record and avoid duplicate changelogs.

## Implementation and Approval

- Inspect the current implementation before editing and preserve working functionality and security requirements.
- Complete one approved implementation phase at a time. Obtain approval before major architectural changes or expanding the agreed scope.
- Require explicit authorization for external writes.
- Test relevant changes and distinguish completed, untested, and blocked work.

## Skills

Use relevant repository skills from `.agents/skills/`. Load only the skills and supporting references needed for the current task. Prefer deterministic scripts for repeatable work when appropriate.
