---
name: verify-changes
description: Use before saying that a change is done. Finds the checks that cover the changed files, runs them, and reports the exact commands and results, including what was not checked.
license: Proprietary. Part of Moesis; you may use and adapt it in your own work.
metadata:
  author: Moesis
  version: "1"
---

# Verify changes

A change is done when its checks have run and passed, not when the code looks right.

## Steps

1. List the files you changed. Include generated files, configuration and documentation.
2. For each changed file, find the checks that cover it:
   - tests next to it or that import it;
   - the package's build or type check;
   - linters or formatters the project already runs in CI.
   Read the project's scripts and CI configuration to learn the commands. Do not invent commands.
3. Run the narrowest checks first, then the package's build. Do not run every suite of a large repository when a
   targeted run covers the change.
4. When a check fails, stop and fix the cause. Run the same check again. Never weaken, skip or delete a check to make
   it pass.
5. Report:
   - each command exactly as run, with its result;
   - what was changed but has no check, said plainly;
   - anything you could not run, and why.

## Rules

- Never say "tests pass" for tests you did not run.
- Never describe a planned check as done.
- A flaky result is reported as flaky, with how often it failed.
