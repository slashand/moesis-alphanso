---
name: write-handoff
description: Use when stopping work that someone else, or a later session, will continue. Records the goal, what was done and verified, what is open, the decisions made, and exactly how to resume.
license: Proprietary. Part of Moesis; you may use and adapt it in your own work.
metadata:
  author: Moesis
  version: "1"
---

# Write a handoff

Write it for a capable reader who was not there. They should be able to continue without asking you anything.

## Sections

1. **Goal** — the outcome being worked towards, in one or two sentences.
2. **State** — the branch, and whether changes are committed, pushed or only local.
3. **Done** — what was changed, by file or component.
4. **Verified** — each check that ran, with its command and result. Say what was not verified.
5. **Open** — what remains, in the order it should be done, with anything blocking it.
6. **Decisions** — choices made and why, especially ones a reader might otherwise undo.
7. **Resume** — the first command or step to take next.

## Rules

- Facts only. Mark guesses as guesses.
- Name files and commands exactly; no "the usual script".
- Do not include secrets, tokens or personal data.
- Keep it short enough to read in two minutes. Link to longer material instead of pasting it.
