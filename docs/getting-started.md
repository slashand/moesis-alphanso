# Getting started

From an installed Moesis to a first result you can check. It takes a few minutes. [Installation](installation.md) comes first if Moesis is not installed yet.

[Back to the overview](../README.md) · [Documentation map](README.md)

## 1. Open a project

1. Click the **Moesis** icon in the Activity Bar of VS Code.
2. Open only a project folder you already trust. Moesis does not read a workspace that is not trusted.
3. Wait until the sidebar says "The whole project was read." The first read runs in the background on your computer.

**What you should see:** the sidebar shows what the index knows about your project.

## 2. Explore without an account

- The Moesis button in the editor toolbar opens the project editor with the map of your project. Drag to turn it and scroll to zoom. Open an area to see its folders, files and names.
- **List** shows the same as text. "Depends on" and "Used by" list both directions for what you selected.

Nothing in this step needs an account, an agent or a connection.

## 3. Start local work

In Marketplace version 26.1222.2, look for **What would you like to work on?** in the sidebar. You can start Free local work without signing in to Moesis. Your agent or provider may require its own account and charge for use.

If you see **Use this project**, check the installed version in **Extensions → Moesis**. The [26.1219.3 source edition](../apps/vscode/README.md#your-free-project) uses an earlier account model.

## 4. Choose who does the work

Open the list beside the box.

- **Local only** searches your project without any agent. Try "What uses" followed by a file name.
- **A coding agent** that Moesis found on your computer. Sign in with the agent itself first, as you would without Moesis.
- **A profile of your own provider**, if you added one under Providers.

## 5. Ask, and read the result

1. Type what you want in the box and press **Enter**.
2. While the agent works, the map shows where it is.
3. When it finishes, the report answers the question "Did it accomplish what you asked?" It names the files that changed, the parts they reach and what is verified now.
4. Review the command and inputs for a proposed check. Approve it only if you want it to run. Your agent has its own permissions.

**What you should see:** a report that answers the question. "Not shown yet" is a normal first answer: it means that a part of what changed has no passing check yet, and it names that part.

## Next

- **Moesis: Open the Guide** explains every part with pictures, inside VS Code.
- The [extension guide](../apps/vscode/README.md) lists all features, commands and settings.
- [Troubleshooting](troubleshooting.md) and [questions and answers](faq.md).
