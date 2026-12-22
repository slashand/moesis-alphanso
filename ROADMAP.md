# Moesis and Alphanso roadmap

Moesis is in Early Access on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=slashand.moesis). This roadmap describes the product. The [source edition](README.md#source-edition) has its own version and scope.

## Available

| What you can do in VS Code | Where to start |
| --- | --- |
| Explore a project and follow connections across files and languages | Open the project map and follow **Used by** to a source line. |
| Investigate a change with your own coding agent or provider | Choose an agent or provider profile in Moesis. |
| Review a proposed check and inspect its recorded result | Open **Evidence** and compare the result with the current files. |
| Review what a change reached | Read the change report and follow its references. |
| Find guidance inside VS Code | Run **Moesis: Open the Guide** from the Command Palette. |

Alphanso powers project indexing, relationship analysis and evidence inside Moesis. See the [Moesis guide](https://moesis.dev/docs) and [Alphanso guide](https://alphanso.dev/docs).

## In progress

- Reproducing and correcting problems reported during Early Access.
- Improving the first project walkthrough, troubleshooting instructions and in-editor guide.
- Making it easier to choose between a public report, a community question and private support.

## Under consideration

These ideas have no scheduled release.

- A standalone Alphanso download.
- A desktop application and support for editors beyond VS Code.
- More languages in the project graph and more kinds of verification.
- Integrations with Git hosting services, browsers and other developer tools.

## How a request moves

[Submit a feature request](https://github.com/slashand/moesis-alphanso/issues/new?template=feature-request.yml) with the task you were trying to finish, what got in the way and how you work around it today. If the idea is still taking shape, start a [discussion](https://github.com/slashand/moesis-alphanso/discussions).

For accepted requests, follow the issue labels.

| Label | Meaning |
| --- | --- |
| `status: planned` | The team has accepted the work. No release date is implied. |
| `status: in-progress` | Implementation is underway. |
| `status: awaiting-release` | The change is waiting for a release. |

When a release includes the change, the issue should identify that release. See [how maintainers review reports](docs/community/triage.md) for the full process.
