# Repository instructions

## UTXO Compiler teaching: official sources only

This is an explicit user requirement, effective 15 Dec 2026, and applies to chat explanations, examples, diagrams, learning notes, and reports.

- Base all UTXO Compiler teaching on verified official documentation, examples, source code, or releases. Cite the exact source and distinguish documented behaviour from an observed compiler result or an actual network deployment.
- Plain-language explanations and diagrams must preserve the official example's rules and assumptions. Do not invent business semantics, payment counters, recipient resets, ownership rules, or transaction layouts to fill a gap in the explanation.
- If the official material does not establish an answer, say it is not confirmed. Do not turn a possible extension into an official feature or default TBC/UTXO behaviour.
- Teach the official Counter example from `utxo-compiler/OFFICIAL-COUNTER.md`. `utxo-compiler/COUNTER.md` and `contracts/counter.ct` preserve a historical custom local experiment; they are not the official example and must not substitute for it.
- Preserve historical experiment dates and results without presenting them as verification of official source or production use. Changes to official examples must be identified explicitly and must not silently become the teaching baseline.
- Only develop or teach a custom extension if the user explicitly requests it; keep it separate from official instruction and label its implementation and verification status.

## Living weekly progress report

After completing substantive project-related learning, research, implementation, refactoring, testing, validation, review, or live inspection, use `$weekly-progress-pdf` before handing the result back to the user.

Active reporting period: 14–20 Dec 2026.

Treat the following files as the active living weekly progress report:

- `docs/weekly-progress-report-2026-12-20-standalone.html`
- `docs/weekly-progress-report-2026-12-20-standalone.pdf`

This reporting period was opened early on 12 Dec 2026 at the user's request. Any work performed from 12–13 Dec must be labelled `pre-period preparation` with its actual date and must not be counted as 14–20 Dec completion or verification evidence. Preserve the 7–13 Dec report as the closed prior report.

The skill must:

1. Update the HTML report in the same turn.
2. Put the new information under the correct category: completed work, learning outcome, verification evidence, current limitation, or next step.
3. Clearly distinguish automated tests, manual/live observations, research findings, and unverified plans.
4. Regenerate the PDF from the updated HTML and verify its page count and representative pages.
5. Never include passwords, private keys, session tokens, secret values, or full sensitive wallet data in the report.

On the first substantive task after the active reporting period ends, the skill may create the next consecutive weekly HTML/PDF pair. Preserve prior reports, keep the established Monday–Sunday reporting cadence, and update the active period and file pointers in this section.
