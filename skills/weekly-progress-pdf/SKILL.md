---
name: weekly-progress-pdf
description: Maintain a living weekly project report in HTML and PDF after substantive project-related learning, research, implementation, refactoring, testing, validation, review, or live inspection. Use when completed work must be recorded as both a manager-ready deliverable and reusable learning material, with evidence, risks, next steps, and purposeful diagrams or screenshots when they improve understanding. Do not invoke for casual discussion with no project outcome.
---

# Weekly Progress PDF

Keep the active weekly report accurate, concise, visually clear, and ready to submit. Record outcomes by topic rather than as a day-by-day diary.

## Find the active report

1. Read the repository instructions and existing report files before editing.
2. Prefer the active HTML/PDF paths declared in `AGENTS.md` or equivalent project guidance.
3. Preserve the repository's established reporting cadence and design.
4. If the active reporting period has ended, derive the exact next consecutive seven-day interval from the current boundary. For example, after 25 Nov–1 Dec, create 2–8 Dec and name it `weekly-progress-report-2026-12-08.*`. Preserve the existing week boundary; if none exists, use an ISO Monday-Sunday week.
5. For a rollover, reuse only the visual/layout shell. Reset prior completed work, evidence counts, dates, period metrics, and conclusions. Carry unresolved risks and next steps only when still relevant, marking them as carried forward. Update the title, cover, reporting period, captions, footers, filenames, and repository pointers. Never overwrite the closed report.
6. If no report exists, create `docs/weekly-progress-report-YYYY-MM-DD.html` and the matching PDF, where the date is the reporting-period end.

## Capture evidence before writing

For each completed item, collect only evidence available in the current task or repository:

- outcome and user/project impact;
- changed files, components, or architecture;
- automated test commands, exact results, and execution date;
- manual or live observations, clearly labelled as manual;
- research findings with direct sources and access date when available;
- current limitations, unresolved risks, and practical next step.

Classify every claim as one of these evidence types:

- **Automated verification** — a test, typecheck, build, lint, or deterministic inspection actually run;
- **Manual/live observation** — behaviour observed in a UI, wallet, network, or external service;
- **Research finding** — supported by source material but not proven in this implementation;
- **Inference** — a conclusion drawn from evidence and explicitly described as an inference;
- **Planned/unverified** — future work that must never be presented as completed.

Never invent a result, silently convert an observation into an automated test, or say a test passed when it was not run.

## Write for two audiences

Make each major section useful at two levels:

1. **Manager delivery:** lead with the outcome, value, current status, evidence, risk, and next decision.
2. **Learning review:** explain the key concept in plain language, why the design works, what failed or remained uncertain, and the reusable lesson.

Use a compact pattern when adding a substantial item:

- **What changed**
- **Why it matters**
- **Evidence**
- **What was learned**
- **Boundary / next step**

Update existing summaries, metrics, risk registers, and next steps when new evidence changes them. Avoid duplicating the same fact in several sections.

## Choose visuals deliberately

Add a visual only when it makes an important relationship easier to understand:

- architecture or one source feeding several consumers: flow diagram;
- three or more dependent actions or state changes: sequence or timeline;
- exact mappings, comparisons, or repeated fields: table or matrix;
- status distribution or measurable trend: small chart;
- verified UI behaviour or before/after result: annotated screenshot.

Prefer HTML/CSS-native diagrams, tables, and callouts so the PDF stays sharp and maintainable. Use screenshots only when they are evidence, add a short caption and date/source, crop irrelevant UI, and redact secrets or sensitive account data. Do not add decorative images.

## Edit safely

- Preserve the established visual system, page size, typography, and language.
- Synthesize related work instead of appending a raw chronological log.
- Keep claims proportional to evidence and keep technical detail readable to a non-specialist.
- Use `apply_patch` for report and instruction-file edits.
- Do not expose passwords, private keys, seed phrases, session tokens, API secrets, or full sensitive wallet data.
- Do not modify a closed prior-period report unless the user requests a correction.

## Regenerate and verify the PDF

1. Use the project's established renderer first. If none exists, use a local HTML-to-PDF tool such as headless Chrome.
2. Render to a temporary PDF first. Keep the last valid active PDF untouched until the new file passes verification.
3. Verify that the temporary PDF exists, is non-empty, and opens successfully. Compare its page count with the number of HTML elements whose class list contains the `page` token, including variants such as `<section class="page cover">`; do not compare only with the old PDF or print preview.
4. Inspect at least the cover, every materially changed page, and the final page as rendered images or screenshots. Confirm the visible page-number/footer sequence is complete.
5. Use text extraction when available to confirm that new headings and evidence reached the PDF.
6. Check for clipping, overflow, accidental blank pages, unreadable text, broken diagrams, hidden footers, and stale dates or metrics.
7. Only after all checks pass, atomically replace the active PDF with the verified temporary file. Retain the previous PDF if rendering or verification fails.
8. If rendering or visual verification is unavailable, keep the HTML change, report the exact blocker, and do not claim the PDF was refreshed.

## Finish the task

Do not consider report maintenance complete until the HTML is updated, the PDF is regenerated, representative pages are verified, evidence types are clear, and secrets are absent.

In the final response, lead with the project outcome, then state that the weekly report was updated. Link the active PDF and, when useful, the HTML source. Mention any report verification limitation plainly.
