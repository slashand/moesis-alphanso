---
name: scoped-change
description: Use when changing an existing codebase. Keeps the change to what was asked, matches the code and conventions around it, and leaves unrelated code, files and settings alone.
license: Proprietary. Part of Moesis; you may use and adapt it in your own work.
metadata:
  author: Moesis
  version: "1"
---

# Make a scoped change

## Before writing

1. Restate the outcome that was asked for in one sentence.
2. Read the code you will change and the code that calls it. Learn its naming, error handling, formatting and tests.
3. Look for an existing function, component or pattern that already does part of the work. Reuse it.

## While writing

- Change only what the outcome needs. A bug you notice elsewhere is reported, not fixed in passing.
- Match the surrounding style, even where you would prefer another.
- Handle failures the way the surrounding code does. Validate input where it enters from outside.
- Do not add dependencies, configuration or abstractions the change does not need.
- Keep secrets, credentials and personal data out of code, logs and commits.

## After writing

1. Read the whole diff as a reviewer would. Remove leftovers, debugging output and unrelated edits.
2. Run the checks that cover the change.
3. Summarise what changed and why, what was verified, and what was deliberately left out.
