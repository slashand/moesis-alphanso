# Moesis for VS Code

Moesis is an engineering workbench for VS Code, powered by Alphanso. **Your coding agent finished. Did it accomplish what you asked?** Moesis answers that from your saved files, your history and checks that really ran.

You keep the coding agent you already use, with its own account, model, tools and permissions. Moesis hands it your message, draws your project while it works, and then states what the change reached, which earlier results no longer hold, what is verified now and which teams own the rest. If you prefer, add a provider of your own and work with its models in the same place. Moesis asks it only when you send a message, and Alphanso never uses it.

Start working immediately with your own coding agent or model provider. No Moesis account is required for Free local development. Sign in when you want account-connected features or a paid plan.

## Contents

1. [Get started](#get-started)
2. [The guide](#the-guide)
3. [Features](#features)
4. [Your Moesis account](#your-moesis-account)
5. [Links that open VS Code](#links-that-open-vs-code)
6. [What stays on your computer](#what-stays-on-your-computer)
7. [Commands](#commands)
8. [Settings](#settings)
9. [Requirements and limits](#requirements-and-limits)
10. [Troubleshooting](#troubleshooting)
11. [Help](#help)

## Get started

VS Code lists **Get started with Moesis** on its Welcome page, with a picture for each step. The [guide](#the-guide) explains every part.

1. Install Moesis, then click the **Moesis** icon in the Activity Bar.
2. Open a folder you already trust. Leave unfamiliar workspaces in Restricted Mode.
3. Wait for the first read to finish. The sidebar says "The whole project was read."
4. Explore the project: open the map, its files and their relationships. No account is needed.
5. Look for **What would you like to work on?** in the sidebar. Free local work starts here without registration.
6. Choose your coding agent or work profile with the person button beside the box. Moesis lists the agents it finds on this computer. Sign in with the agent itself first, as you would without Moesis. To use a model of your own provider, see [Your own providers](#your-own-providers).
7. Type what you want in the box and press **Enter**.

## The guide

**Moesis: Open the Guide** opens the whole documentation inside VS Code, with pictures. The book button at the top of the sidebar opens it too. It comes with the extension and needs no connection.

- Search finds a word on any page and opens the section.
- **How this works** at the top of the engineering records opens the page about the section you are looking at.
- **Ask about this** puts a section as a quotation into the box of a new objective. You add your question, and nothing is sent before you press **Enter**.

## Features

The first ten are the features of Moesis Free, under the names used on the plans page. They run on your computer, with or without a coding agent. Local investigations and checks are available in every trusted workspace.

### Interactive 3D project architecture

- The Moesis button in the editor toolbar opens the project editor.
- The whole project is drawn as an interactive 3D map of its areas. Drag to orbit and scroll to zoom. Open an area to see its folders, files and symbols.
- **List** shows the same nodes and relationships as text. **Fit** brings the whole map back into view.
- **Live** is the first view on the plans that have it. It shows each agent at work, its plan, what it does now and a line to every area and file that it reads or edits. Two agents on the same file are named. Afterwards, **Replay** plays the steps again.
- **Team** shows the people of the last 60 days, branches that are not merged and other working copies, with lines to the files they touch. It is read from Git on this computer, and nothing is sent.
- Beside **Map** and **List** there are up to ten more pictures of the same files: **Bubbles**, **Heatmap**, **City**, **Network**, **Impact**, **Flow wheel**, **Matrix**, **Changed together**, **History** and **Files**. Each has a filter, and every file in it opens its source.
- The pictures stand in 3D as well. Drag to turn, hold **Shift** to move and scroll to zoom. With the keyboard, the arrow keys turn, **+** and **-** zoom, and **Home** fits. **Flat** shows the drawing without depth. **Beside** puts two pictures next to each other, each with its own view.
- The path above the map says where you are: `Whole project / packages / auth / login.ts`. Each step opens its folder. A path that is too long is shortened in the middle, and the names come back when there is room. **‹** and **›**, or **Alt** with the left and right arrow keys, go back and forward through the places and pictures you opened.
- **Changed together** shows files that the same commits touched although no code links them. **History** plays your commits on the project of today.
- Your plan decides which views there are and which of them open in 3D. Only those are shown. A changed plan applies without a restart: an open view that the new plan does not have makes way for the map.
- While an agent works, every picture shows where it is and the way it came. The card above the map names what it does now and its last files. Choose **Follow** to let the map move along. Two agents on the same file are named.

### Whole-project code indexing

- Moesis finds the project of the active workspace folder by itself. It never asks you to pick a file.
- The first read happens in the background. The sidebar shows what the index knows and keeps it up to date as files change.

### Cross-language dependency visualization

- Connections between files are resolved within and across the languages in the project, including JavaScript, TypeScript, Python, Rust, web pages and style sheets.
- Every connection states its type, an example source line and how it was established.
- "Depends on" and "Used by" list both directions for the selected item.

### Code investigation and navigation

- With **Local only** in the agent list, press **Enter** to search the project without any agent.
- What Alphanso finds comes from the saved project on this computer: where a name is declared, what uses a file or a name, what a file depends on, the exact text you put in quotation marks, pending changes, checks and an overview. Every place opens its source line.
- A follow-up can say "it": "What depends on it?" continues from the file of the previous answer while the project is unchanged.
- Put a name in quotation marks to find it exactly as written. Text with nothing to look up, such as stray keys, gets a short question back and creates no objective.
- This part is a search of your source. When nothing matches, it says so and never concludes that the code is safe.

### Your own coding agent

Write in the box and press **Enter**. The agent you chose receives your words exactly as you typed them and works in your project, as it would in its own window.

1. Alphanso first reads your message against the saved project: what you asked before, what changed, where to look, which small checks cover it and what took long before. It asks no model. On every plan, eligible messages from the editor and sidebar include a short **Alphanso context** by default. It can include the files and lines to open, who uses them, their tests and the files that usually change with them. Open the layers button beside Permissions to switch automatic project context on or off across projects. A slash through the layers means it is off. Changing it leaves your draft in place. Files you attach, handoffs and tool permissions are separate.
2. You see each step the agent reports, the files it touches, what its commands print and its answer as it is written. The map shows where it works.
3. When the agent asks for a permission or has a question, its own choices appear above the box. Nothing is allowed on your behalf.
4. **Stop** ends the message. What you are typing meanwhile stays.
5. The next message continues the same conversation with the agent.

The context switch remembers your choice across restarts and plan changes. An unchanged brief is skipped when Moesis knows the same conversation already received it. Delegated plan steps start in separate objectives without an automatic brief or inherited handoff. With project tools enabled, a compatible agent can independently ask about the authorized project. An offer of tools does not establish that the agent used them.

Where Live is available, **Agents** lists runs for the current objective. A workflow lists Moesis plan steps and their prerequisites while the plan is available in this window. Only a request with a matching active control offers **Stop**. After reload, saved runs can still be shown. Older activity without verified ownership leaves history incomplete.

After a completed turn, the empty editor may show one question based on current local evidence. **Tab** or the adjacent button inserts an editable draft. **Escape** dismisses it for that turn. Only Send or Enter submits it. Turn off **Moesis › Composer: Suggestions** in Settings to hide previews. Previews and the activity list make no model calls.

For a folder several levels deep, ask which files define a symbol and which tests use it. With tools enabled, a compatible agent can follow folders from the project root with `project_wiki` and inspect a file with `project_card`. A reference to a test tells you where to look. Check its outcome separately.

See [the composer controls](https://moesis.dev/docs/conversation), [agent runs and prerequisites](https://moesis.dev/docs/agents#read-the-agents-panel) and [what leaves your computer](https://moesis.dev/docs/privacy). The same instructions are available offline through **Moesis: Open the Guide**.

- Moesis knows Claude Code, Cline, Codex and Qwen Code when they are installed. **Coding agents** in the engineering records adds any other that speaks the Agent Client Protocol or one of the two other listed protocols.
- The agent uses its own account, model, settings and tools. Where it offers modes, such as asking before each edit, the lock button lists them.
- Conversation groups each progress update with the tools the agent reported next. Expand the step summary to review them after the answer arrives. A time starting with **+** tells you when a step began relative to the start of the message.
- **IN** shows the command or step description. **OUT** shows the reported state and, while the message is active, a preview of recent command output when available. **Continuation** marks the next agent update. Moesis keeps the step description and state in history and drops the live command preview.
- When Qwen Code asks a question, read the choices above the composer. Select an option or enter your own answer. Checkboxes allow multiple selections. **Submit answer** becomes available when every question has an answer. **Cancel** returns no answers.
- **This phase** measures time since the last change of activity reported to Moesis. **Total** includes preparation, tool use, waits and approvals. An agent can be silent between reports. These clocks cannot measure the provider's compute time or charges.
- Typing, voice input, opening an objective or restarting VS Code never sends anything. A message whose end is unknown is never sent again by itself.
- Project files that you attach go along by name, and the agent reads them itself. Pictures and documents that you add from elsewhere go along as described under the composer, once, and are not kept with the conversation. With **Create handoff**, another agent can carry on with the objective, its decisions and the evidence.
- **Copy** stands below each message at the left, and **Copy**, **Save** and **Delete** below each answer. Point at a block of code, a step or the output of a command to copy only that. Answers stay on this computer until you delete them. The agent keeps its own history.
- If reading the project fails, the answer is shown all the same.

### Your own providers

Open **Agents** in the engineering records and choose **Create provider**. Once there is one, **Providers** stands in the menu.

1. Choose the style that your provider speaks, then enter its name, its address and a key. A model on your own computer needs no key.
2. Moesis asks the provider for its models, and you choose from the list.
3. Save a **work profile**: a model with its instructions, effort and permission. One provider can have several, and they stand in the list beside the box with your agents.

- **From a file…** reads one file that you pick: `.env` in any variant, JSON, YAML, TOML, CSV, plain text, or a picture. It shows the names it found, never the values, and you choose one. Moesis does not search your folders, other extensions or other programs.
- Keys are kept in the secret storage of VS Code. They are never part of a setting, a message or a file of the project.
- The permission of a profile goes from **Discuss** to **Full access**. Below that, you see each change or command before it happens, as the mode says. A command that you approved can be remembered for this project and forgotten again.
- Adding or refreshing a provider can contact its endpoint to list models. Sending a message can transmit instructions, conversation history, tool definitions and tool results, including selected project content.
- When you go on with another profile or agent, **Handoff from** above the box shows that the work so far goes along. Take it off to send your message alone. A profile can also name others to use when its provider cannot be reached; a message that may have arrived is never sent again.
- Removing a provider, a profile or a key takes two steps. The first names the profiles that would stop.

### Did it accomplish what you asked?

When an agent or a work profile has changed files, Alphanso adds a report below its answer. It opens with the verdict and the figures, then lists what needs a look and the next steps, each with its button. It is worked out on your computer from saved files, Git and recorded checks. Every statement opens the code, objective or check behind it.

- **What the change reached:** which applications and parts depend on it, also in your other projects.
- **What no longer holds:** checks that passed before and now cover different files.
- **What still uses the old form:** a consumer that reads a response field which the change removed.
- **What is verified:** how many of the affected parts were reached by checks that pass on the files as they are now, and which teams own the rest.
- **Whether it happened before:** a similar failure, what caused it, how it was resolved and which change brought it back.
- **What the agent claimed:** Alphanso flags mismatched line references in indexed files and named checks whose recorded failures contradict a passing claim. Review a suggested correction before sending it.

The report counts affected parts. A reply can say “11/11 tests pass” while the report shows **0 of 1** if the recorded checks do not cover the changed screen. Open **Evidence and checks** to inspect the files each check covers. Under **Requirements**, add an observable outcome such as “The sales table still opens a receipt when I select a row.”

### Skills from repeated work

When you ask for the same thing three times, or your agents run the same commands again and again, **Work that repeats** on the page of a new objective offers it as a skill.

- Alphanso compares the words of your messages and the commands that ended well. It asks no model.
- You read the exact file first. **Create this file** writes `.agents/skills/<name>/SKILL.md` in your project and never replaces one that exists. **Not this one** keeps the offer away.
- Codex reads that folder. Send the skill to another agent from **Skills**.
- A message or command that seems to hold a key, or names your home folder, is left out.

### Skills

**Skills** on the Engineering page (**Moesis: Open Skills**) brings every skill in the open Agent Skills format together.

- **Found:** the skills each agent reads, where its maker documents them: Claude Code in `.claude/skills`, Cline in `.cline/skills` (and a project's `.clinerules/skills` and `.claude/skills`), Codex in `.agents/skills` and Qwen Code in `.qwen/skills`, in your home folder and in a trusted project. Moesis reads them and never moves or changes them.
- **Your library:** skills you create, import or add, kept in the extension's storage as plain folders. **Export** copies one anywhere.
- **Moesis engineering skills:** verify-changes, investigate-failure, scoped-change, write-handoff and review-change.
- **Send to agents** copies a skill to the folders you choose. An existing folder with that name is never replaced.
- **Trust:** a skill that holds scripts or asks for tools is listed with them and is neither supplied nor sent until you trust its exact content. Moesis never runs a skill's scripts.
- **Profiles:** choose skills for a work profile under Providers. Its model receives their SKILL.md instructions, at most 32,000 characters in all; their files and scripts are not sent. The profile keeps its rights.
- **Worth a look** explains name clashes, differing copies and overlapping skills of a profile.
- With the grants of your plan: **Outdated** copies can be updated when they are unchanged since Moesis copied them, and a library skill keeps its last 20 versions to restore.

### Files and commands in a question

- **+** opens **Import a reference**, **Attach project file** and **Mention file**. It writes nothing in the box.
- **Review what you share.** Prepare an editable screenshot brief, selected document excerpt or plain text locally. In a direct conversation open **Evidence → Context** to compare original and prepared request bytes. A repeated project block can be replaced only when a complete copy remains. For supported saved CSV or TSV files, enable **Moesis › Context: Review Excerpts** in Settings to review line ranges for a specific numbered record in Discuss. Sharing an imported reference applies to one message. Its answer may still quote it. Installed agents control their own requests. Free includes these local features and requires no Moesis sign-in. Your provider can still charge for the work you send.
- **Paste or drop a file.** Paste a picture or a file into the message box of the sidebar or the editor, or drop it there with **Shift** held. It becomes a chip above your text and goes along once, with the next message you send. **Import a reference** opens the file chooser for the same thing.
- **What can be added:** PNG, JPEG, GIF and WebP pictures, PDF, Word (DOCX), Excel (XLSX), PowerPoint (PPTX) and common text and source files. Up to eight files and 16,000 characters of text go along with one message. Programs, archives, older Office formats, files with macros and files named like keys or credentials are refused, and Moesis says why.
- **Look before you send.** Select a chip to see exactly what goes along. Drag over a picture to send only a part of it. Choose one sheet or slide, or shorten the text. A document that does not fit asks you to choose the part.
- **Pictures.** Alphanso prepares an editable design brief on this device. Open the chip or press Send to review an unconfirmed picture. Drag over the area of interest and check the estimates. **Use brief only** shares the filename and reviewed words. For a close match, select **Send the picture itself** and choose **Use picture + brief**. Review the chip and press Send. A compatible recipient gets the crop inside the message. A coding agent that can only read files gets a copy under `.moesis/attachments`, which Git ignores. A PDF always goes as such a copy, and only to a coding agent.
- **Design details** offers CSS tokens, a reusable JSON profile and a local comparison. Compare the selected crop with a second screenshot, or load a profile as the baseline. The second file stays local. Use equal image dimensions for pixel differences. Colors, grids and text sizes are estimates. Check the application’s behavior separately.
- **Attach project file** uses the system's file chooser. A saved source of the project goes along by its path, and the investigation starts from it. If it changes before you send the question, choose it again. Any other file you pick there is read like one that was pasted.
- **Mention file**, or typing **@**, lists files and folders above the box. Arrow keys move, **Enter** or **Tab** chooses, a folder opens, and **Escape** closes the list. `@src/menu/` and `@src\menu\` mean the same, and a name with spaces is quoted for you. **@** finds files of this project only.
- **When something cannot be added,** a red bar on top of the message box names the file and the reason. You can select its text, copy it with its button, or dismiss it. Your message and the other files stay.
- Only files that Moesis indexes can be chosen. Ignored files, private settings files, pictures and files outside the project cannot.
- **All commands**, or typing **/**, lists project pages and activity.

### Several objectives at the same time

- **+** in the sidebar and on the page open another tab. A sidebar message continues the selected objective. Use **+** to start a separate conversation.
- Choose an objective in the sidebar to show it. **Ctrl** or **Cmd** and a click opens it in another tab.
- Under its title, the sidebar says whether a message is on its way, answered or not sent yet, and by which agent.
- Closing a tab keeps its objective. After a restart each tab returns with its own.

### Agent, permission and team profiles

- Every objective has its own agent. The person button changes the selected objective and sets the profile for new objectives in this project. Other conversations keep their agents.
- The lock button has two parts. The modes of the agent belong to the agent. **Checks by Alphanso** says whether a check runs after your approval or not at all, for this project in every window.
- **Team profiles** are published by an administrator of your workspace: which agent to use, under which alias, and how it signs in. They carry no key, address or model and give nobody access. Choose one where you choose your agent.
- Every directory of profiles is signed. If a team signs with another key, Moesis asks you to compare its fingerprint with the administrator first. Where no account service is allowed, import the signed files on the Coding agents page.

### The map beside the conversation

- The conversation is on the left and the map on the right. Drag the line between them, or select it and use the arrow keys.
- The button with the arrow at the top of the map opens it in a tab of its own, for another screen. Close that tab, or press the button again, to bring it back.
- In a narrow editor the conversation stays, and the map opens on its own.

### Change impact analysis

- From the lines an objective touches, Alphanso follows resolved relationships to the code that uses them.
- **Selected impact** shows what a change to the selected item reaches. **Moesis: Inspect Affected Objectives** shows which saved objectives a change affects.

### Local verification and testing

- Alphanso works out which checks cover a change from the project's package scripts.
- A check never runs by itself. **Review and approve** shows the exact command, the directory, the inputs it covers and the environment policy first.
- Supported: a package script that is a direct `node <file>` command, and one test file run through a package `node --test` pattern. Other scripts are listed as unsupported and never run.
- Each run records the Node executable and its SHA-256, the arguments, the working directory, the identity of the inputs, the exit code, the duration and a kept output file.

### Stale evidence detection

- A check is green only while the files it covers are unchanged.
- After an edit it is marked stale, the changed files are named, and it must be approved and run again.

### Saved engineering sessions

- Every objective is saved with its findings, checks and evidence. Follow-up objectives are added to the same session.
- Saved objectives can be reopened and filtered in the sidebar.

### Local projects

- Work in every trusted project with your own provider or coding agent. [Local Free](#your-free-project) keeps each conversation on this computer.
- Moesis shows the project open in the window. In a workspace with several folders, a project selector inside Moesis switches between them.
- Projects you used before are listed as "Recent, not open here".

### No AI provider required

- Reading the project, the map, reports, impact and checks ask no model.
- A model is asked only when you send a message to your coding agent or to a work profile of your own provider. You can use Moesis without either.

### Alphanso review

Every objective in the project editor has an **Alphanso** card. It is worked out on your computer from the saved investigation, its checks and their evidence. No model is involved.

- **Next step.** One sentence that says what to do now: choose a file, review a check, inspect a failure, refresh after a change, or review the result against the objective.
- **Choose the file that matters.** When several files match an objective, pick one. Alphanso investigates again from that file and recalculates what depends on it and which checks apply. **Refresh all matches** goes back to every match.
- **Unsaved work is never claimed.** While a file in the project has unsaved edits, the review says so and does not treat earlier results as covering your latest work.
- **Earlier failures count.** A check that failed before in this project moves up the list of missing checks. A pass in another objective never counts as a pass here.
- **Related objectives.** Other objectives that touched the same files are listed, with a link to each.
- **Local brief.** A short text with the objective, your decisions, the chosen file, dependencies, checks and limits. Copy it to whichever coding assistant you use; it is never sent anywhere by itself.

### Developer decisions

- Under **Developer decisions**, write what Alphanso should remember, such as "Preserve existing user sessions".
- Choose **This objective** or **Every objective in this project**. Project decisions come back in every later objective of the same project.
- Optionally add a literal, such as a function name, to flag. When it appears in the files this objective touches, the review shows the exact file and line. A match is a pointer, not a verdict: it can be in a comment or an example.
- **Update** and **Forget** change a decision where it was made. Up to 32 decisions fit on one objective, and the brief includes the latest eight.
- Decisions are kept with the objective in your local Alphanso store. Sharing an objective can include its decisions.

### Handoff from saved evidence

- In the sidebar, **Review handoff** under an objective shows where it stands: whether the investigation still matches the saved project, its distinct checks with their latest outcome and whether each still applies, and the next step.
- The project editor shows the saved handoff and its time under the question, with **Open handoff**, **Create new** and **All reports**. It says when the handoff belongs to an earlier version of the objective. A report keeps the revision it describes and starts with the current question; earlier ones follow in their own section.
- **Review handoff** is read from the saved evidence each time and never stored. It needs a plan that includes reconstructed handoffs; the plans page lists which do.

### Acceptance report

- **Acceptance report** on an objective in the workbench opens a read-only report beside it: whether the objective is accepted, each required check with its state (Passed, Failed, Outcome unknown, Out of date or No evidence yet), the latest evidence and tool behind it, the objectives it waits for and what is still unverified.
- It lists the evidence already saved. Nothing is run, sent or changed to prepare it, and it is never stored; Save As keeps a copy.
- It needs a plan that includes acceptance reports; the plans page lists which do. Without one the objective and its evidence are unchanged.

### Engineering records

Open the records button at the top of the sidebar, or run **Moesis: Open Engineering Records**. The page shows what your objectives, revisions and projects add up to. It reads saved files and records on this computer; nothing runs, and no model is asked, until you press a button that says so.

| Section | What it does |
| --- | --- |
| Projects | Compares your projects and opens the objective behind each risk. Shows which project depends on a package of another, at what version, and which agreed and which did not. A client space keeps its projects, search, shared decisions and reports apart from the others. |
| Architecture | Saves a baseline and names every dependency added or removed since, with its file and line. A boundary names the dependency that crosses it. **Teams and their parts** shows who owns what, from your owners file or your own entries. **Outside packages** shows where each is used, what nothing imports, several packages for one job, and what the platform offers instead. |
| Verification | Lists each check with its latest outcome, matches current changes with the checks that reach them, runs one check in several Node.js versions, and holds your acceptance rules and imported CI results. **Where the time goes** shows slow and needlessly repeated checks and the files that make the most work stale. **Reports of an independent verifier** accepts a signed result for exactly the files that were checked. |
| Coding agents | Your agents, the project tools for them, the files they edited in the last half hour, a plan for several agents, and the profiles that your teams share. |
| Shared work | Shares what you choose with a workspace, and shows what others shared with you. See below. |
| Machines | Sends a check to another of your computers, or to one your team registered. See below. |
| Investigations | Searches earlier objectives and marks conclusions later edits ended. **Patterns in earlier work** counts changes that were taken back, repeated or followed by the same failure. |
| Reports | Prepares handoffs, pull request drafts, release decisions and delivery reports. Each keeps the revision it describes. |
| Usage and cost | Compares your agents by time, tokens, cost and how many of their changes lasted. A cost appears only when the agent reported it. Managed reviews are counted apart. |

A passed check counts only while the files it read are unchanged. A CI result counts only for its own commit. A rule with no evidence is not met.

Most of this belongs to paid plans, feature by feature. The list of checks and a handoff you ask for are part of every plan. If a plan ends, saved records stay readable and you can remove them.

### Project tools for any agent

An agent can ask Moesis instead of searching your files again: what matters for a question, who calls a function, what depends on a file, which files gain most from a review, which checks still hold, what failed before and what the last change did. The tools read only, run nothing, and return names and lines instead of source.

- Agents that Moesis starts and agents inside VS Code get them by themselves. Turn this off under **Coding agents**.
- For an agent in a terminal, choose **Copy the tool server settings** and paste them into its settings.
- **Copy the activity hook** gives you an entry for the settings of your agent. It reports only which files the agent edits, so that the map shows its work and Moesis sees when two agents edit the same file.

What a tool returns goes to the agent, which may send it to its model.

### A plan for several agents

Under **Coding agents**, give each step an agent and say after which steps it starts. Each step has its own conversation. Agents take turns, so no two of them change the project at once, and a step that failed or was stopped keeps the ones after it from starting. You can stop the plan at any time, and hold a single agent where your plan includes it.

### The project builder

**Open the project builder** under **Projects** in the records page shows the projects of this window as one system: their parts, and the packages and web addresses that connect them. Build a plan on it.

1. Add a step for an agent, a work profile or a task of VS Code, in the project in which it belongs.
2. Say after which steps it starts. Steps in different projects can run at the same time. Steps in one project take turns.
3. Read the exact messages and commands under **Review**, then start the plan once.

A step that fails or is stopped keeps the ones after it from starting. After a restart the page shows what became of each step, and nothing is resumed or sent again by itself. A single step and the picture belong to every plan; more steps and links across projects need a plan that includes them.

### The wiki and maps you can share

- **Wiki** in the records page describes the project from its saved files: areas, owners, where to start, the most used files and outside packages. Copy it or save it as Markdown.
- **Moesis: Map a Public Repository** draws a public GitHub repository from its address. Moesis asks GitHub without an account, reads a limited number of files and says what it left out.
- **Save the map as a file…** on the wiki page writes the map as one HTML file. It opens in a browser without a connection and holds names, sizes and links, never source.

### Shared work

For people in a workspace on the Moesis account site. Create one there, or accept an invitation, and open **Shared work** in the records page.

1. **Add this project.** Teammates who open a clone of the same repository find it by themselves. The service keeps a name and a digest, never the repository's address or your folder.
2. Choose one thing to share: an objective, a check result, a decision, the architecture of this commit or a pull request report. Choose everyone, or only the people and teams you name.
3. **Preview** shows all of it. Nothing is sent until you press **Share**. File contents and check output are never included, and text that looks like a credential stops it.

- **Carry on** opens a shared objective here with its decisions and open work. Sharing it again adds a version; an older copy cannot overwrite a newer one.
- **Steps** of a plan pass from one person or team to the next. Whoever hands a step in cannot approve it.
- A shared decision joins the review of every objective in that project, with its version. Replace or withdraw it and the next review leaves it out.
- The workspace's acceptance rules say whether your current commit is accepted, and why not. Only a result for that exact commit counts.
- Roles, teams, rules and integrations are managed on the account site. When a seat or a plan ends, shared work closes at once; your own objectives stay on this computer.

### Machines

A machine is a computer with Moesis open that runs checks for your other editors, or for your team. Nothing can reach it from outside: it asks for work.

1. On that computer, open **Machines** and press **Register**.
2. Turn on **Take checks sent to this computer while Moesis is open**. Keep **Ask me before each one**, or turn it off for a computer nobody uses.
3. From another editor, choose the machine and a check, then **Send**.

A request carries the name of a check and a commit, never a command. It runs only if that check already ran there and the project is at that commit with nothing uncommitted. The outcome is sent back; the output stays there. A lost report is sent again without running the check again.

### Managed review (optional)

When your plan includes it, an objective can be reviewed by a model Moesis runs for you. During Early Access it is included and nothing is charged.

1. **Review options** asks the account service which reviews your account can use now. This step sends nothing about your project.
2. Moesis lists the exact observations it would send: your objective, decisions, file paths, check names and outcomes, warnings and up to six dependencies. Never file contents, check output or project folders. Text that looks like a credential stops the review.
3. Each option shows the review, what it does, the account or workspace it belongs to and **Included during Early Access**, or its credit cost where credits apply. Moesis chooses the model; your coding agents and their accounts are never used for it. **Send** sends the listed observations once. An offer expires after three minutes or as soon as the evidence changes.
4. The answer has a finding, what is uncertain, a next step and the observations it cites. It is advice: it never marks a check as passed. Its parts depend on the review:
   - Prompt improvement shows your objective beside a revised one. **Edit the revision below** puts it in the message box for you to change or send; **Keep the original** closes it.
   - Context synthesis separates what is established, what conflicts and what is missing.
   - Impact analysis separates dependencies Alphanso observed from effects the review predicts, and names likely checks.
   - Independent verification gives each criterion its own verdict. **Met** appears only with a check that passed on the current files; a check that went stale cannot support it.
   - Recovery separates confirmed effects from uncertain ones and lists what to inspect. It runs nothing.

If the reply is lost, **Check for the answer** fetches it without running the review twice. Answers are kept for a day; the observations are not kept. When reviews are busy or paused, Moesis says so, and everything on this computer keeps working.

### Review a committed change

- **Open a committed change** from the Workbench or Source Control. With several Git checkouts in the workspace, choose the one to review.
- Pick a comparison and a file to see the pinned Base and Change diff and the review status. Opening a comparison does not authorize test execution.
- **Reopen Source Control Objective** restores a saved comparison. The objective's graph link opens the working tree while its diff stays pinned to the revisions you chose.

### Workbench

- Review tasks with a plan you can inspect, pause, resume, cancel and continue.
- Work package proposals that you review before anything is created.
- Record completed test evidence and see which verification is available for a file.
- An objective can require a compiler check or tests. Without an adapter for its file, nothing is started and no result is recorded: the objective says what is missing, and the requirement stays open.
- **Show Earlier Model Runs** lists what versions before 0.10.0 sent to a model. Nothing there can run again, and a run with an unknown end stays unknown.

### The sidebar

- The header holds **Open project map**, the engineering records, **Storage and activity** and your account.
- Two tabs: **Objectives**, with the saved objectives for the project, and **Alphanso**, with what the index knows. The Alphanso tab's dot shows whether the index is up to date; a moving line under the tabs shows a read in progress.
- The objective box stays at the bottom. A longer objective grows the box upward, and only the tab content scrolls.

### Voice input

- Dictate an objective with the microphone in the sidebar or the project editor. Speech is transcribed on your computer after a one-time download of a local speech model, and is never sent anywhere.
- Available on 64-bit Windows, not in remote sessions.

### Storage and activity

- **Storage and activity** (in the sidebar header) shows where everything is kept, what is kept and what happened in this project.

## Your Moesis account

### Sign in from the editor

1. Open the account menu in the Moesis sidebar and choose **Sign in**.
2. The sidebar shows a short code, such as `6ZDM-DX3D`, and your browser opens the Moesis account site.
3. Sign in on the site if asked. Check that the code on the page matches the code in the editor, then choose **Approve**.
4. Return to the editor. It finishes signing in by itself within a few seconds.

Nothing is typed into the editor, and no password leaves the account site. A code that is not approved expires after ten minutes.

### What the account changes

- Your initial at the top of the sidebar opens your account: email, plan, **Legal and privacy** and **Sign out**. A plan bought on the account site reaches the editor the next time it checks, usually within a minute.
- If the account service cannot be reached, the sidebar says so and shows the last email and plan it knew. A paid plan confirmed earlier keeps working. Free local work remains available in trusted folders.
- The owner or an administrator of a workspace finds its members under **See Moesis as**, in the account menu of the sidebar and behind the plan in the header of the project page. Choose one to see the plan, features and views that this member has, here and on the website. Nothing can be changed meanwhile. It ends after eight hours or with **Back to my plan**.
- Plans, prices, purchases and invoices are handled on the Moesis website and account site. The editor never sells or negotiates anything.

### Your Free project

Free works locally in every trusted project. Opening a folder sends nothing. You supply your own agent, provider account or local model. Slashand supplies no model credits.

Send a follow-up from the open conversation or the sidebar. The sidebar continues the last objective in that project. Choose **New objective** for a separate conversation. Each objective remembers its profile. A deliberate profile choice also becomes the default for new objectives in this project. Installed means Moesis found the agent. The agent still controls authentication.

Both empty composers can preview a local follow-up. A saved layout change can prompt a desktop and mobile check even without a matching test. Tab or **Insert** copies the suggestion into an editable draft. Escape dismisses it. Turn off `moesis.composer.suggestions` to hide previews without changing automatic context. The changed-file list also compares saved content with the end of the turn. A match verifies the saved edit only.

The arrow spins only while Moesis accepts your message. During a run, Enter stages a separate follow-up locally. Open the conversation to review, edit, remove or inject staged text. Inject requires a supported input window. After turn starts a new message and may use credits. A missing receipt leaves delivery unconfirmed. Check the original session before retrying.

In **On deck**, enable Alphanso to check existing and new staged messages from either composer for the current turn. A complete answer cites the saved file and revision and cancels any pending injection of that message. If the files only offer clues, Alphanso shows them and keeps your delivery choice. **Answer locally** withdraws a pending injection for a manual check. If the agent finishes before pickup, you can check the held message again or review it as a follow-up. Local checks are Free and make no model requests.

Layers controls the automatic brief. Turning it off still lets a connected agent ask for permitted project tools. Agent permissions and Checks by Alphanso are independent. Stop applies only to the indicated run. Local cancellation cannot confirm remote billing.

### Plans

Check your account for current availability, limits and seat assignments.

### Sign out

- **Sign out** in the account menu (your initial at the top of the sidebar) forgets the editor's token and asks the service to revoke it.
- On the account site, **Unlink** removes one editor and **Sign out everywhere** removes all of them.
- The editor renews its sign-in by itself about once a month. An editor left unused for 90 days is signed out and asks you to sign in again.

## Links that open VS Code

The account site can talk to the editor through links. VS Code always asks before it hands a link to an extension: "Allow 'Moesis' extension to open this URI?" Choose **Open** to continue.

| Link | Where it appears | What it does |
| --- | --- | --- |
| `vscode:extension/slashand.moesis` | "Open the extension in VS Code" on the account site | Opens the Moesis page in the Extensions view, where you install or update it. VS Code handles this link itself. |
| `vscode://slashand.moesis/sign-in?service=<account site>` | "Open VS Code and sign in" on the account site | Opens the Moesis sidebar and starts the same sign-in as the **Sign in** button. Needs Moesis 0.9.3 or later. |
| `vscode://slashand.moesis/docs?page=<page>` | "Open in Moesis" in the documentation | Opens that page of the guide inside VS Code. It starts nothing else. |
| `https://account.moesis.dev/link?code=<code>` | Opened in your browser by the editor during sign-in | Shows the code to compare, with **Approve** and **Deny**. |

What the sign-in link carries and does:

- It carries only the address of the account site from where it came. It never carries a code, a token, your email or anything about your project.
- It cannot sign you in by itself. You still confirm the code in your browser.
- It signs you in at the account site from where it came. If the editor was using a different Moesis account site, it switches by itself: it signs out of the other one first, then updates `moesis.account.serviceOrigin` and says so.
- A link that names anything other than a Moesis account site is refused.
- If you are already signed in, Moesis shows your current account state instead of starting again.

## What stays on your computer

- Reading the project, the map, investigations and approved checks all run on your computer.
- Device sign-in exchanges a client name and device code. Authenticated requests use a token. Free project checks send an identity kind and digest. Moving the allowance also sends a revision.
- Shared work can include objective text, decisions, project relationships, check commands, outcomes, notes and commit identifiers. A [managed review](#managed-review-optional) sends the observations you confirm. Inspect text for sensitive content before sharing.
- Your message goes to the coding agent you chose, on this computer. What the agent sends to its model, and where, follows its own settings.
- Moesis reads no setting, key or history of an agent.
- With a provider of your own, your message goes from this computer straight to the address you entered, together with the parts of the project that the model reads for it. The key stays in the secret storage of VS Code.
- A map of a public repository asks GitHub for that repository. Nothing of your project is part of the request.
- A list of team profiles comes from your Moesis account. It holds names only.
- Objectives, messages, answers and evidence are kept under `<home>/.alphanso/projects/<project identity>/`.
- Moesis preferences and project references are kept in `<home>/.moesis/client.json`.
- If VS Code closed while an agent worked, that message is marked with an unknown end. Nothing is repeated.
- **Storage and activity** shows the folders in use, including stores left by earlier versions. Nothing is moved or deleted for you.

## Commands

Open the Command Palette and type "Moesis".

| Group | Commands |
| --- | --- |
| Project | Moesis: Open Workspace Sidebar, Moesis: Open Project Workspace, Moesis: New Objective, Moesis: Explore Code Graph, Moesis: Open Engineering Records, Moesis: Open the Project Builder, Moesis: Open the Project Wiki, Moesis: Map a Public Repository, Moesis: Open the Guide, Moesis: Go Back on the Map, Moesis: Go Forward on the Map, Moesis: Storage & Activity, Moesis: Privacy Policy, Moesis: Terms of Use |
| Coding agents | Moesis: Open Coding Agents, Moesis: Open Providers and Models, Moesis: Open Usage and Cost, Moesis: Show Earlier Model Runs |
| Source control | Moesis: Open a Committed Change, Moesis: Reopen Source Control Objective |
| Workbench and tasks | Moesis: Open Workbench, Moesis: New Review Task, Moesis: Inspect Task, Moesis: Pause Task, Moesis: Resume Task, Moesis: Cancel Task |
| Proposals | Moesis: New Work Package Proposal, Moesis: Review Work Package Creation |
| Evidence | Moesis: Inspect Verification Availability, Moesis: Inspect Affected Objectives, Moesis: Inspect Objective Storage, Moesis: Refresh Adapter Evidence, Moesis: Review Selected Read Context |

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `moesis.account.serviceOrigin` | empty | The Moesis account service the editor signs in to. Empty uses `https://account.moesis.dev`. Other accepted values are `https://account-staging.moesis.dev` and a loopback address of a locally running account site, such as `http://127.0.0.1:8787`. Anything else is refused. |
| `moesis.storage.moesisHome` | empty | Absolute path for Moesis preferences, client state and project references. Empty uses `MOESIS_HOME`, then `~/.moesis`. |
| `moesis.storage.alphansoHome` | empty | Absolute path for Alphanso objectives, messages and evidence. Empty uses `ALPHANSO_HOME`, then `~/.alphanso`. |
| `moesis.checks.nodePath` | empty | Absolute path of the Node.js executable approved checks run with. Empty searches `PATH`. |

## Requirements and limits

- VS Code 1.121 or later.
- A trusted workspace. Moesis is switched off in Restricted Mode.
- For work by an agent: a coding agent that is installed and signed in on the same computer as your project, or a provider of your own.
- Node.js on the computer for approved checks.
- Voice input: 64-bit Windows and the microphone of the computer running the extension.
- Managed review needs a signed-in account whose plan includes it.
- Check the installed version under Extensions, Moesis.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Open VS Code and sign in" opens VS Code and nothing else happens | The installed Moesis is older than 0.9.3. Update it, or open the Moesis sidebar and choose **Sign in**. |
| "Moesis now signs in at ..." | Expected after using the link from another Moesis account site. The editor switched to that site and is signing you in there. |
| "The account service cannot be reached" | Free local work remains available in trusted folders. Choose **Retry** in the sidebar later. |
| "Authentication required" | Sign in with your selected coding agent or check its credentials. For a direct provider, check its key in Providers. |
| Workspace trust is required | Review the project before enabling work. Leave unfamiliar folders in Restricted Mode. |
| "The Terms of Use need your agreement" | Open your account at the top of the sidebar and choose **Review the Terms**. Browsing and saved work keep working meanwhile. |
| "The sign-in was not confirmed in time" | The code expired after ten minutes. Choose **Sign in** again. |
| "No coding agent was found on this computer" | Install one, or add its program under **Coding agents**. Then open the list beside the box again. |
| "Sign in needed" beside a message | The agent has no account here. Choose **Open the agent in a terminal**, sign in there, and send the message again. |
| "End unknown" beside a message | The connection to the agent ended before it finished. Look at the changed files, then decide whether to send it again. |
| A team's profiles are missing | Open **Coding agents** and read the line under the team profiles. It tells a missing sign-in, a missing seat, an unreachable service and nothing published apart. |
| "Trust this workspace to let Alphanso read the project." | Review the folder first. Grant trust only if you trust its contents. |
| A script is listed as unsupported | Only direct `node <file>` scripts and a single test file through `node --test` can be approved and run. |
| A check turned stale | A file it covers changed. Review and approve it again. |
| "Save or discard the pending edits" | A file in the project has unsaved edits. Save it, or discard the edits, and the review continues. |
| "No answer arrived, so the result is unknown" | A managed review may have run. Choose **Check for the answer**; it never runs the review again. |
| "Managed operations are paused for now" | Slashand paused them for everyone. Your plan is unchanged and a different plan would not help. Local tools and your coding agents keep working. |

## Help

**Moesis: Open the Guide** explains every part with pictures. For your plan, invoices and linked editors, sign in to the Moesis account site: the editor opens it for you when you choose **Sign in**.

- Website: <https://moesis.dev>
