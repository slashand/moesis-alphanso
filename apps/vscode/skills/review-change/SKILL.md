---
name: review-change
description: Use when reviewing a change before it is shared or merged. Reads the diff for correctness, security, data safety and missing checks, and reports findings ranked by severity with a concrete failure for each.
license: Proprietary. Part of Moesis; you may use and adapt it in your own work.
metadata:
  author: Moesis
  version: "1"
---

# Review a change

## Steps

1. Read the description of the change, then the whole diff. Open the surrounding code where the diff alone is unclear.
2. For each changed part, ask:
   - **Correctness** — does it do what was asked for every input, including empty, large, concurrent and failing ones?
   - **Security** — is outside input validated? Are permissions checked on every read and write? Could a secret leak
     into logs, errors, URLs or the client?
   - **Data** — could it lose, duplicate or corrupt stored data? Are migrations reversible?
   - **Compatibility** — does it break callers, saved formats or public interfaces?
   - **Checks** — is the new behaviour covered? Did the checks actually run?
3. Confirm each suspected problem by reading the code path end to end. Drop what you cannot support.

## Report

List findings from most to least severe. For each, give the file and line, what is wrong, and a concrete case in which
it fails. Separate real defects from preferences, and say plainly when nothing serious was found.
