---
name: investigate-failure
description: Use when a test, build, command or running program fails. Reproduces the failure, narrows it to its cause, fixes the cause rather than the symptom, and proves the fix with the same reproduction.
license: Proprietary. Part of Moesis; you may use and adapt it in your own work.
metadata:
  author: Moesis
  version: "1"
---

# Investigate a failure

## Steps

1. Reproduce it. Run the failing command yourself and keep its exact output. If it does not fail for you, say so and
   compare the environments before changing code.
2. Read the whole error, from the first line that went wrong, not only the last line.
3. Narrow it down:
   - find the smallest input or test that still fails;
   - find the last change after which it fails, with the repository history when it helps;
   - check one assumption at a time and write down what each check showed.
4. Name the cause in one sentence that explains every symptom. If it does not explain all of them, keep looking.
5. Fix the cause. Do not hide the failure by catching and ignoring the error, retrying, or widening a timeout, unless
   the cause really is timing and you can show it.
6. Run the original reproduction again, then the checks around the change.
7. Report the cause, the fix, the evidence, and anything still unexplained.

## Rules

- Do not change several things at once while investigating; you will not know which one mattered.
- Keep unrelated clean-ups out of the fix.
- When the cause is outside the code you may change, report it with the evidence instead of working around it silently.
