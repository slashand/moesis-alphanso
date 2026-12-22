# How issues and discussions are handled

For maintainers and for anyone who wants to know what happens to a report. [Back to the documentation map](../README.md)

## Where things go

| Kind | Place |
| --- | --- |
| A defect, a wrong result, a slow operation, a concrete request | An issue, through one of the forms |
| A question, an open idea, a workflow, feedback on Early Access | A discussion |
| A vulnerability | A private report, as [SECURITY.md](../../SECURITY.md) says. A public report of one is hidden and moved |
| Account, plan, invoices, private data | Private support, as [SUPPORT.md](../../SUPPORT.md) says |

A discussion that turns into concrete work gets an issue that links back to it. Private details are not copied into the issue.

## Labels

Every label has a prefix and one space, for example `type: bug`.

| Prefix | Meaning | Who sets it |
| --- | --- | --- |
| `product:` | moesis, alphanso or shared | Maintainer |
| `type:` | bug, feature, documentation, performance, integration, accessibility, question, regression | The form, corrected by a maintainer |
| `area:` | The part concerned, such as vscode, code-graph, verification, agents or account | The form where it is clear, else a maintainer |
| `status:` | Where the report stands | Maintainer |
| `priority:` | critical, high, normal or low | Maintainer only |
| `community:` | feedback, proposal or approved-contribution | Maintainer. `approved-contribution` only after the contribution terms are agreed |

## From report to release

1. **`status: needs-triage`** is set by the form. A maintainer reads the report, sets product and area and checks that nothing private or security-related is in it.
2. **`status: needs-information`** when the report cannot be followed. The maintainer asks one clear question. Reports are not closed automatically for being incomplete.
3. **`status: confirmed`** when the maintainer reproduced a defect or accepts a request as valid. Confirmed is not yet planned.
4. **`status: investigating`** while the cause is being looked for.
5. **`status: planned`** when it is decided to do the work, and **`status: in-progress`** while it is being done.
6. **`status: awaiting-release`** when the change is merged. The issue stays open.
7. **`status: resolved`** and closed when a public release contains the change. The closing comment names the version.

A request that will not be done is closed with the reason. A feature request is no commitment to build it.

## Priority

- **critical**: data loss, a security effect, or the product cannot be installed or started. Security details stay in the private advisory, never in the issue.
- **high**: a main function fails without a way around it.
- **normal**: a defect with a way around it, or an accepted request.
- **low**: cosmetic or rare.

## What is not automated

There is no bot that closes, answers or labels by itself beyond the labels of the forms. A person of Slashand reads and answers.
