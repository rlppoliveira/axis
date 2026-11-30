---
name: code-verification
description: Validate approved code changes, run relevant tests and identify regressions before completion.
---

# code-verification

1. Inspect the current changes and identify affected behavior.
2. Use existing repository test commands.
3. Run targeted tests first.
4. Run broader regression tests for shared or high-risk changes.
5. Limit successful command output to useful summaries.
6. Investigate relevant failures without unrelated refactoring.
7. Report tests passed, failed and not executed.
8. Never claim verification that was not performed.