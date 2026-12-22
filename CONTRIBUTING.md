# Contributing to Moesis and Alphanso

A useful contribution can be as small as two files that show a missing caller or a short sequence of edits that leaves an old test result marked current. You can report either without building Moesis.

Slashand LLC develops Moesis and Alphanso commercially. **External code contributions are by invitation only.** Please [propose the change](#proposing-a-code-change) and wait for written terms before you start a patch.

## Feedback that helps most

Search [existing issues](https://github.com/slashand/moesis-alphanso/issues) first. If someone has reported the same problem, add any new reproduction steps, affected versions or observations to that issue.

| What you noticed | Where to start |
| --- | --- |
| Something broke or became slower | [Bug](https://github.com/slashand/moesis-alphanso/issues/new?template=bug-report.yml) or [performance](https://github.com/slashand/moesis-alphanso/issues/new?template=performance.yml) |
| A caller is missing or a check looks wrong | [Code graph](https://github.com/slashand/moesis-alphanso/issues/new?template=code-graph.yml) or [verification](https://github.com/slashand/moesis-alphanso/issues/new?template=verification.yml) |
| A tool fails to connect or a control is hard to use | [Integration](https://github.com/slashand/moesis-alphanso/issues/new?template=integration.yml) or [accessibility](https://github.com/slashand/moesis-alphanso/issues/new?template=accessibility.yml) |
| A guide is unclear or a workflow is missing | [Documentation](https://github.com/slashand/moesis-alphanso/issues/new?template=documentation.yml) or [feature request](https://github.com/slashand/moesis-alphanso/issues/new?template=feature-request.yml) |
| You have a question or want to compare approaches | [Discussions](https://github.com/slashand/moesis-alphanso/discussions) |

Use [private support](SUPPORT.md#private-routes) for accounts, billing and problems involving confidential material. Follow [SECURITY.md](SECURITY.md) for suspected vulnerabilities. Never publish a secret, private source file, full log, conversation export or diagnostic archive.

## What makes a report reproducible

- Identify the edition. For Marketplace installations, include the version under **Extensions → Moesis**. For an authorized source build, give the source revision and any relevant local changes. [The two editions differ](README.md#source-edition).
- Include your operating system and VS Code version. If the behavior depends on a coding agent, include its name and version. For a provider, name the provider and model only if safe to share.
- Give the steps in order. Say what you expected, what happened and whether you can repeat it. For a regression, include the last version that worked if you know it.
- For a check, distinguish the command you approved, the result you saw and any edits made afterward. A short redacted excerpt is usually enough.

### Examples of useful reports

These examples illustrate the level of detail that helps us investigate.

**Missing caller**

> In a two-file TypeScript project, `cart.ts` imports `total` from `price.ts`. After indexing finishes, I select `price.ts`. I expect to see `cart.ts` under **Used by**, but the list is empty.

**Unexpected verification result**

> I ran the cart test and it passed. I changed the price calculation, saved the file and opened **Evidence** again. The earlier result still appeared current even though the test had not run again.

**Feature request**

> During review I open each caller to find the ones with no recorded check. I would like to see those callers together so I can choose what to test next.

Read [how maintainers review reports](docs/community/triage.md) and the [roadmap](ROADMAP.md) to follow a request.

## Proposing a code change

1. Open or join an issue or discussion. Describe the behavior you would change, how you would test it and that you would like to implement it yourself.
2. Wait for a maintainer to confirm the scope and review process. You and Slashand must agree in writing on contribution terms before you write code. The terms cover your right to submit the work and Slashand's right to modify, sell and distribute accepted work.
3. Begin only once you have the written agreement and the issue carries the label `community: approved-contribution`. Link the invitation in the pull request. Keep the agreement itself private.

Maintainers close pull requests submitted without the required agreement and direct the author here. Sharing an idea or a report does not transfer ownership of your work to Slashand or oblige Slashand to use it.

## What an invited change must meet

- Keep a task branch and its pull request focused on one agreed outcome. Explain the behavior before and after the change.
- Use the [build and test guide](docs/build.md). Include checks for the changed behavior, the exact commands run, the results and anything left untested.
- Obtain prior agreement for a new or updated dependency. Include its purpose and license. Alphanso must remain independent of Moesis and VS Code and have no third-party runtime dependencies.
- Update the user-facing instructions and document the contract of each changed public symbol.
- Exclude credentials, confidential data and customer material from code, tests, logs and commit messages.
- Submit only work you have the right to contribute. Identify third-party material and its license.
- Leave review and merging to a Slashand maintainer. See [CODEOWNERS](.github/CODEOWNERS) for review responsibilities.

## Conduct

The [Code of Conduct](CODE_OF_CONDUCT.md) applies to everyone in issues, discussions, pull requests, reviews and other project spaces.
