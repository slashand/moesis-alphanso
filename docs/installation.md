# Installation

[Back to the overview](../README.md) · [Documentation map](README.md)

## What is available

| Product | How you get it | Status |
| --- | --- | --- |
| Moesis for VS Code | Visual Studio Marketplace | Early Access |
| Alphanso | Comes inside Moesis for VS Code | No separate download yet |
| Command-line client, desktop application | Not distributed | |

## Requirements

- VS Code 1.121 or later.
- A workspace you trust. Moesis is switched off in Restricted Mode.
- For work by an agent: a coding agent that is installed and signed in on the same computer as your project, or a provider of your own.
- For approved checks: Node.js on the computer.
- For voice input: 64-bit Windows and a microphone. Everything else works without it.
- In Marketplace version 26.1222.2, Free local work needs no Moesis account. Sign in for account-connected features or a paid plan.

## From the Marketplace

1. In VS Code, open the Extensions view.
2. Search for **Moesis**. The publisher is **Slashand** and the identifier is `slashand.moesis`.
3. Choose **Install**.

From a terminal:

```text
code --install-extension slashand.moesis
```

**What you should see:** a **Moesis** icon in the Activity Bar, and **Get started with Moesis** on the Welcome page of VS Code.

The listing is at <https://marketplace.visualstudio.com/items?itemName=slashand.moesis>.

## Updates

VS Code updates extensions from the Marketplace by itself unless you switched that off. Your installed version stands under Extensions, Moesis.

## Remove

Uninstall Moesis in the Extensions view. Your objectives, answers and evidence stay in their folders on your computer; **Storage and activity** in Moesis shows where they are before you uninstall. Nothing there is deleted for you.

## If it does not work

See [troubleshooting](troubleshooting.md). To build from source, maintainers use the [development guide](build.md); the [ownership notice](../LICENSE.txt) explains what the published source may be used for.
