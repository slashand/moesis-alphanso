# Troubleshooting

[Back to the overview](../README.md) · [Documentation map](README.md)

Check the version in **Extensions → Moesis**. The [source edition guide](../apps/vscode/README.md#troubleshooting) describes 26.1219.3. Marketplace version 26.1222.2 no longer requires Moesis sign-in for Free local work.

## Installing

| What you see | What to do |
| --- | --- |
| Moesis does not appear in the Extensions search | Check that VS Code is version 1.121 or later, under Help, About. Search for `slashand.moesis` |
| "Install" is refused or the extension is disabled | The workspace is in Restricted Mode. Open a folder you already trust |
| The computer cannot reach the Marketplace | Check your connection and follow the [Marketplace instructions](installation.md#from-the-marketplace) |

## First read

| What you see | What to do |
| --- | --- |
| "Trust this workspace to let Alphanso read the project." | Review the folder first and grant trust only if appropriate |
| The sidebar never says "The whole project was read." | Open a folder, not a single file. For a very large project, wait for the first read; later reads follow changes only |
| The map is empty | The folder holds no source files that Moesis reads, or the first read is still running |

## Signing in

| What you see | What to do |
| --- | --- |
| "Sign in to start new work" | In 26.1219.3, choose **Sign in**. If you use the Marketplace extension, [check for updates](installation.md#updates) |
| "The sign-in was not confirmed in time" | The code expired after ten minutes. Choose **Sign in** again |
| "The account service cannot be reached" | You can browse and read saved work. Choose **Retry** in the sidebar later |
| "Your Free project is already active" | In 26.1219.3, open that project or choose **Move Free project**. Marketplace version 26.1222.2 does not require this step for local work |

## Coding agents

| What you see | What to do |
| --- | --- |
| "No coding agent was found on this computer" | Install one, or add its program under **Coding agents**. Then open the list beside the box again |
| "Sign in needed" beside a message | The agent has no account here. Choose **Open the agent in a terminal**, sign in there and send the message again |
| "End unknown" beside a message | The connection to the agent ended before it finished. Look at the changed files, then decide whether to send it again. Moesis repeats nothing by itself |

## Checks and reports

| What you see | What to do |
| --- | --- |
| A script is listed as unsupported | Only direct `node <file>` scripts and a single test file through `node --test` can be approved and run |
| A check turned stale | A file it covers changed. Review and approve it again |
| "Not shown yet" | A part of what changed has no passing check. The report names it. This is an answer, not an error |

## Still stuck

- Ask in [Discussions](https://github.com/slashand/moesis-alphanso/discussions), or report a [bug](https://github.com/slashand/moesis-alphanso/issues/new/choose).
- For your account, plan or an invoice, use the private routes in [SUPPORT.md](../SUPPORT.md).
- Remove account details, keys, private code and private paths before you post anything in public.
