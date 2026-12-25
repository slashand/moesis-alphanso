<p align="center">
  <img src="docs/images/readme-header.png" width="100%" alt="Moesis, powered by Alphanso. Your coding agent finished. Did it accomplish what you asked?">
</p>

# Moesis & Alphanso

**See what changed, follow the callers and find out which checks still apply.**

Moesis is a VS Code extension for reviewing work by developers and coding agents. Alphanso maps relationships in your project and connects a change to the source lines and recorded checks you can inspect in Moesis.

[Install Moesis for VS Code](https://marketplace.visualstudio.com/items?itemName=slashand.moesis) · [Moesis guide](https://moesis.dev/docs) · [Alphanso guide](https://alphanso.dev/docs) · [Get help](SUPPORT.md)

| If you want to | Start here |
| --- | --- |
| Use Moesis | [Install the latest release from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=slashand.moesis). You can work locally without a Moesis account. Your agent or provider may require sign-in and charge for use. |
| Review the source | Choose a [source tag](https://github.com/slashand/moesis-alphanso/tags) to inspect a specific revision. See [what the build includes](docs/build.md#scope) and the [ownership terms](LICENSE.txt). |

## Try it in a project you know

Suppose your agent changed the way a cart calculates tax. A test passed earlier. Which part of checkout calls the changed code, and did that test run against the version you have now?

1. Open a trusted project in VS Code. Select **Moesis** in the Activity Bar and choose **Open project map**. You can explore the map before signing in.
2. Choose a file you recently changed. Open **Used by** and follow a caller to the line that references it.
3. To investigate with an agent, select an installed coding agent or a provider profile. Ask which test exercises the behavior you found in the caller.
4. Open **Evidence**. Review the proposed command and inputs before approving a check. After another edit, compare the recorded result with the current files.

## A test worth finding

When we looked for a test of Alphanso's scheduler, Alphanso traced an import through the compiled module to the [scheduling coordinator tests](packages/alphanso/test/scheduling-coordinator.test.mjs). At that point, the test status was **not run**.

We then ran the test file separately. All 16 tests passed on the revision we checked. One confirmed that a conflicting assignment waits when the outcome of an earlier action is unknown.

That December 2026 investigation covered 24 selected source files and used controlled adapters. The result applies to that revision and suite.

## Source edition

This repository contains the client code for review. It does not include the hosted services or the tools used to package the Marketplace extension. Source updates are reviewed separately, so the latest source tag may differ from the latest Marketplace release.

Both composers support file references and local picture analysis. Open **Evidence → Context** to inspect a direct request. Automatic Alphanso context starts on for every plan and respects a saved **Off** preference. Authorized developers can build Alphanso independently.

[Source layout and build instructions](docs/build.md) · [Release notes](CHANGELOG.md) · [Documentation](docs/README.md) · [Roadmap](ROADMAP.md)

## Your source and your data

Alphanso indexes the project folder locally. What you share depends on the action you take.

- **Shared records** can contain the text of your work.
- **Managed reviews** send selected content to the review service.
- **Direct provider requests** can include your message and project context.
- **Installed coding agents** use their own settings and permissions.

Review the content before sending it. See the [source edition's data guide](apps/vscode/README.md#what-stays-on-your-computer).

## Help and community

Use the [issue forms](https://github.com/slashand/moesis-alphanso/issues/new/choose) for reproducible problems, compatibility reports and feature requests. Use [Discussions](https://github.com/slashand/moesis-alphanso/discussions) for questions and workflows.

Keep private code, logs, credentials and account details out of public posts. For account and billing questions, use [private support](SUPPORT.md#private-routes). Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

We welcome feedback. External code contributions require an invitation and written terms before work begins. Read [Contributing](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ownership and licensing

Moesis and Alphanso are proprietary commercial products of Slashand LLC. This repository makes the source available for review. Slashand does not offer it under an open-source license.

- [Repository ownership and terms](LICENSE.txt)
- [Software license for the distributed extension](apps/vscode/LICENSE.txt)
- [Third-party components and their licenses](THIRD_PARTY_NOTICES.md)
