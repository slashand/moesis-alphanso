# Security

## Report a vulnerability privately

Please do not open a public issue, discussion or pull request for a vulnerability.

1. **If private reporting is enabled:** on GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**, or go straight to <https://github.com/slashand/moesis-alphanso/security/advisories/new>. Only you and the maintainers of Slashand see the report.
2. **Otherwise:** write to <security@slashand.com>.

Use these routes also when you are unsure whether something is a vulnerability, and when you find a credential, a key or private data that should not be public.

## What helps

- The product and version: Moesis for VS Code shows its version under Extensions, Moesis.
- Your operating system and your version of VS Code.
- What an attacker needs to begin with, the steps, and what happens.
- A small example, with secrets and private code removed.

Please do not send real credentials, real customer data or the private source of another party.

## Supported versions

| Product | Supported |
| --- | --- |
| Moesis for VS Code, with the Alphanso it includes | The latest release on the Visual Studio Marketplace |

Fixes are delivered as a new release. Please update before you report: the problem may already be solved.

## Scope

In scope: the Moesis extension for VS Code, the Alphanso engine it includes and the source in this repository.

The Moesis and Alphanso websites and the account service run from other, private sources. Tell us about a problem there by the same private routes. A report is welcome; it is no permission to test those systems. Do not run automated scans or load tests against them, do not try to access accounts or data of other people, and stop as soon as you see data that is not yours.

Out of scope here: coding agents, model providers, VS Code itself and other products of other parties. Report those to their own makers. This policy gives no permission to test systems of other parties.

## What to expect

- We confirm that we received your report and tell you what we found.
- We ask you to keep the details private until a fixed release is available. We agree with you on what is published and when.
- Fixed vulnerabilities are announced in the [changelog](CHANGELOG.md) and, where it helps users, in a security advisory of this repository. We name you there if you wish.

Slashand runs no bug bounty program at this time.
