# Changelog

## 1.3.2

This is a beta.

- OpenCode 2 is read correctly: the app sees when it is installed and signed in, finds your own providers, and shows the models your OpenCode plugins add.
- You can add, update and remove an OpenCode provider inside the app.
- The old OpenCode 1.x connection, its saved keys screen and its agent tools are gone. Older chats and setups that used it now open as OpenCode 2 chats.
- Nobody is forced to sign in. An agent that runs on your own API key, gateway or cloud provider is not asked to, and a refused key says so.
- Adding an agent works again from start to end: the card fits the window, opens for the agent you picked, keeps what you typed, can be cancelled and says when it worked.
- Every Install button opens that agent's install steps. A missing Node.js is explained, and a new Node.js is seen without a restart.
- In chat, /login, /clear, /model and commands that only work in a terminal now do the right thing or say why they can't.
- A deleted folder, a usage limit's reset time and a chat that closed by itself are said in plain words.
- Remove account asks first, and helpers never use a sign-in you keep for lending.
- A helper's question that the app answers itself no longer looks like it is waiting for you.
- Traditional Chinese now covers Simple mode, approvals, package checks, the Agent Store, adding a chat and the agent wizard.

## 1.3.1

This is a beta.

- Fewer tokens when agents start helpers. A finished helper no longer sends its answer to the agent that started it when that agent already has it, and helper results are shorter.
- Settings > Agents > an agent has a Yolo switch for that agent's chats and the helpers they start. It is off until you turn it on. An agent can also ask for Yolo for one chat, and you say yes or no on a card. Questions about passwords, keys, logins and protected files still come to you.
- The New agent page has pickers for permission level and effort.
- When another app's agent wants to control a chat you started, a card asks you first.
- Agents can read and ask to change a helper's permission level. Only you can loosen it.
- The app looks for tested updates to the chat add-ons of your agents. Settings > Agents shows an Update button. An update is tried once before it is used, and you can roll it back.
- Settings > Agents has more one-click installs.
- Helpers started by an outside agent show in the sidebar, and can be watched on a read-only page on this computer when you turn that on in Settings.
- Always allow and Yolo take effect at once, also on a question that is already waiting.
- The stuck warning follows real progress and stays away after you dismiss it.
- Switching between one window and separate windows always ends in the mode you picked last.
- Closing a chat can be undone.
- The connector is now named Potato Workspace everywhere. Setups that use the old name keep working.
- Clearer wording, narrow-window fixes and more of the app in Traditional Chinese.

## 1.3.0

This is a beta.

- Agent browser, browser in the side panel, Project guide, Crews and Workflows are now always on. Their switches in Settings > Labs are gone, so agents can use the agent browser to open, read and click web pages.
- Agents now choose how the helpers they start run: quick helpers that report back, or separate chats you can talk to. The settings for this choice and the "Show helpers in the sidebar" switch are gone.
- Team invites are now web links, with a page that opens the app. Invite links made by older versions no longer work, so make a new one. Everyone who is joining needs 1.3.0, and a team admin with their own relay should press Update Worker once.
- The right panel stays closed until you open it.
- Force yes is now called Always allow.
- Settings > Agents has a short list of one-click installs (Git, GitHub CLI, Node.js, OpenCode, Claude Code and Codex CLIs, and Rust, Python and C++ build tools). Each shows its exact command first and runs in a window you can watch. If one fails, you can send it to a running agent to fix. An agent whose sign-in the app cannot see has an "I'm signed in" switch, kept on this computer only.
- Chat has one picker for agent, model and effort. Picking another agent's model asks for a summary and opens a linked chat. Your model choice is kept after a restart.
- A new level, Yolo, can answer risky questions too, for one chat. It warns you first. Questions about passwords, keys, logins and protected files still come to you.
- Questions from agents show as cards in the chat. You can type your own answer, and agents can wait up to a day for it.
- File changes read as one line with counts and open to a red and green view. Files an agent mentions are blue links with Show in Explorer, Open, Open in editor and Copy path. A file clicked in the right panel opens beside the chat.
- Chats get a title from your first request, keep it after a restart, and show what they are doing in the sidebar.
- The New agent page is simpler and shows recent chats.
- You can run your Team through your own domain.
- Settings > Agents can sign out Claude, Codex and Cursor.
- Closed chats can be found by title and opened from search.
- The update notice has a Later button.
- Undo, Restore, Put back and Throw away now ask before replacing edits made after the agent finished. The confirmation names the chat and the files.
- Every finished turn is recorded, so Review no longer shows an older turn as the latest.
- Undo no longer brings back a change you had already undone.
- Stopped or closed work reads Stopped instead of Done, and a failed step says why.
- Waiting messages say what they are waiting for, and a sent message no longer comes back into the box.
- Two chats changing the same file now raises a clear warning.
- An agent sign-in that is only idle is no longer called expired.
- The phone pairing code and link start only after you press Show code.
- Removing a crew asks first.
- Many layout fixes for narrow windows and large text, and much more of the app in Traditional Chinese.
- Messages still waiting to be sent, and what you were typing, are saved. After a crash or quit they come back held, and are only sent if you press Send.
- A message sent while an agent is working says Queued. If the work stops first, it says it may not have been read and offers Send again.
- Saying no to a permission question now reads as a normal stop, not an error, and the question shows the proposed change.
- A project's daily turn limit counts all of today's turns, including turns run before the limit was set and turns in separate copies.
- Review Desk says when another chat in the same folder also changed the listed files.
- Turns that changed no files no longer push older save points out.

## 1.2.1

This is a beta.

- Chats on another PC are closer to local ones: Rename, Close, Retry, Ctrl+K search, file search with @, the same chat name on both PCs, and a chat that ended while its PC was off stays readable.
- A PC that stops answering shows as Away with a clear line, and the link recovers by itself after a restart.
- Sign-in lends are tidier: both PCs say when a lend ended (for example after a restart), Ask to borrow lists your own PCs first, and the lender sees how many requests were used.
- A chat started from another PC can use a lent sign-in, also on a copy.
- Undo last turn now clears Changes and Outputs and saves a Before undo point. New files count as added, and files outside the project are not listed.
- Opening chats is much lighter. Switching fast between chats no longer piles up work, and memory stays flat.
- Pasting more than 200,000 characters is refused with a message.
- The Terminal and Chat switch shows only when Show terminals is on.
- The browser pane stays live on Windows. On Linux, pages open in their own window.
- A second agent writing the same file is now caught, also outside a Git folder.
- Text you sent no longer comes back in the box, pop-out windows follow the text size, and many layout fixes for narrow windows and large text.
- Much more of the app is translated into Traditional Chinese, and the agent name is the same everywhere.

## 1.2.0

This is alpha 1.

- Another PC works like another folder: same chat, workflows, model, effort and permission, shell, sign-in, agents of its own, and it shows in the Run in picker.
- PCs on the same account get full rights by default. You can lower this in Connect.
- My PCs list is tidier and has Remove.
- The Agents page detects sign-in and shows the sign-in terminal.
- Team page fixes, and a clear message when its relay is gone.
- Invites no longer fail when the Windows key store is full.
- Linux keeps its key in a private file.

## 1.1.9

This is a beta.

- Connect has tabs.
- Other PCs show in the sidebar, with Watch, Answer and Full.
- New agent picker works per device, with Browse folders.
- SSH has its own group on Connect.
- Ubuntu and Sandbox chats keep the normal composer.
- The relay Worker only points, and it can use your own domain with a permanent or temporary link.
- Far-PC polling backs off when nothing changes.
- MCP helpers start without a tap (a setting, off by default).
- Minions and spin-offs:
  - Spin-offs are chats you can talk to. Minions run quick work for their agent and appear in Background tasks.
  - Agents can start and stop terminal commands (start, read, wait and stop). Each one asks you first, and its output is shown read only.
  - A minion can close its window when it is done. A clear note says which kind was started.
  - Standbys can be spin-off or minion kinds. Minion standbys leave the sidebar and show as ready.
- Dock and browser:
  - The side panel is a stack of panes: view, command output and a browser, with splitters you can fold and resize.
  - A browser pane in the dock (Labs, off by default). It pops out into its own window and docks back.
  - The browser pane recovers when its own window is closed.
- Drag a task to the sidebar to keep it as a row. You can hand a task to another agent now or when it finishes.
- Phone:
  - The bottom area grows from the message box. A risky ask is one card in plain words, and you hold to allow.
  - A live line says what the agent is doing, and status words roll. Motion can be Full or Reduced.
  - One Public address card, the QR follows the fixed link, and secrets are hidden until you press the eye.
- Standbys: a Get standbys ready now button, a short card per warm-up, and a Never close switch. Standbys go to sleep when unused.
- Force yes: it judges a command named only in the title, and never answers a command that was cut short or hides another command.
- Chat: the model picker is grouped by maker, rows say what the agent does now, a scroll marker shows where you are, and you can dismiss the more-than-usual note for good.
- Settings: add your own agent logo, choose whether the X button quits the app, and Aider, Cursor and OpenCode connections are opt in. Quitting counts live background agents and asks one question.
- Look: thinner scrollbars, a sidebar that never overflows, and a ... menu that is never cut off at any zoom. Review now lives in that menu.
- Crew canvas: drag to pan, and right-click a box for the app menu.
- Sign-in: a link from the browser is read in every form Windows hands over. Only an installed release registers the potato-workspace link handler, never a test build.
- Search no longer lists standby seats or minion runs as open agents.

## 1.1.8

This is a beta.

- Minions and spin-offs:
  - "Agents that agents start" in Settings › Agents has a One type / Two types switch.
  - In Two types, an agent can start a minion (quick work it runs for itself) or a spin-off (its own chat that you can talk to).
  - Minions live in Background tasks, with a side view and a full page. They have no row in the sidebar.
  - A minion asks its own agent first. A risky question goes up to you in the parent chat.
  - The word "helper" is replaced in most of the app's text: started agents, minions, spin-offs and standbys are named plainly.
- Inbox:
  - A stuck agent gets one card with Nudge, Stop and Respawn.
  - "Working now" lists the chats that are busy, with Open chat and Stop.
  - Group by crew, and "Show in crew" jumps to the box on the canvas. Your choice is remembered.
- Settings:
  - Each agent's own page now holds its rows, including "Keep ready".
  - One switch gives every agent the Potato tools, with Undo and a Fix it button.
  - Simpler pickers: quiet hours switch, away time, limit presets.
  - Chat look switches moved to the chat's View menu.
  - Paste link (Discord) and Paste token (Telegram) read your clipboard.
  - Use a key found on this PC, and a spare key after the main one.
  - Linux: a WSL Upgrade button (1 to 2) with a time limit and three tries.
  - The update check runs when Settings opens.
- Potato account: sign in to the live account server with Discord or a password. When both use the same verified email they link to one account.
- OpenTunnel fixed phone address (Labs, off by default). The address stays the same after a restart, and switching it off and on starts it again.
- Crews (Labs):
  - Follow a task: pick a task and see its path light up box by box, with the exact hand-overs.
  - Ready-made crews to start from, a "How we work" page, and share a crew as a file.
  - Change the crew by talking: say what should change and the front desk proposes it. Nothing changes until you press Apply.
- Safer agent windows: each agent window has its own secret key for the consent check, and a caller nobody can place needs your OK.
- 23 menus now use one shared menu, so they open in the same place, close on Escape and stay inside the window.
- Mark up: the picture is drawn on a canvas, so a page with strict rules can't block it.

## 1.1.7

This is a beta.

- Crews (Labs › Crews, off by default):
  - A canvas shows each crew's roles as boxes and lines, and you can change a role and pick its model from the menu.
  - "Try a task" shows which roles a task would go through. Nothing runs.
  - "Get helpers ready now" sets up one-time standbys for the crew.
- Settings is simpler:
  - Connect has moved to the sidebar.
  - Agents have a "Sign in" button instead of a command to type.
  - Overview checks itself, and one "Fix everything" button sorts out what it finds.
  - Agents found on this PC have an "Add" button.
  - Labs has its own page.
  - Plainer names, a reason next to everything greyed out, and fewer duplicate choices.
- Standbys are used once. After a standby takes a task it stays open as a normal helper, and no new standby is started in its place.
- Helpers:
  - "Do it again" starts a new run instead of handing back the last result.
  - What an agent says after you message it mid-task now shows in Summary.
  - A helper request with the task missing gets one plain sentence instead of a long error.
- Mark up:
  - You pick which agent gets your marks from a list with names, icons and status.
  - The address bar no longer takes focus away from the mark-up box.
  - The picture is kept on pages no agent opened.
- Connect:
  - Removing a phone asks first.
  - Repo hand-over uses a switch.
  - Settings opened from Connect is highlighted in the sidebar.
- Cleaner look: the orange side stripes are gone.
- First part of the Potato account, the server side; it isn't switched on yet.

## 1.1.6

This is a beta.

- Menus and pop-ups are built one way now:
  - They always open on top and are never cut off.
  - A click in a sub-menu no longer closes the menu it came from.
  - Escape closes the innermost one first.
  - Arrow keys move through menu items.
- Save and share your setup:
  - `potato-workspace config export` writes your settings, Labs switches and standbys to one file, without secrets, sign-ins or devices.
  - `config diff` shows what a file would change, and `config import` applies it, with an Allow card if an agent runs it.
- First steps toward crews (Labs › Crews, off by default):
  - Crews can be saved and checked with `potato-workspace crew validate`.
  - A starter crew, "Our way", comes with it.
  - The canvas comes in 1.1.7.
- Fixed:
  - The Connect tab bar showed small scroll arrows.
  - Fable was missing from the known Claude models.
  - The command line showed version 0.0.0.

## 1.1.5

This is a beta.

- Standbys sleep when idle and wake by themselves.
  - A ready helper that sits unused gives its memory back. It sleeps sooner on PCs with less memory.
  - When an agent or you picks it, it shows "Waking up…" and starts again in a few seconds. A task never fails because a helper was asleep.
- Standby rows show they're useful:
  - "Used 3 times today".
  - A "Try it" item.
  - The reason an agent passed one by, like "Skipped: different model".
- Stuck helpers: a helper that makes no progress for 5 minutes shows "Stuck?" with Nudge, Stop and Respawn. The agent that started it is told too. You can change the time, or turn it off, in Settings › Agents.
- Command line, part 2: `potato-workspace standby list / add / remove / close`.
  - Changes are planned first and applied only with `--yes`.
  - Agents can set up standbys for you through a new tool, after your Allow.

## 1.1.4

This is a beta.

- New: one Connect page.
  - Phone, My PCs, Team and Lending are now tabs on one page instead of seven screens.
  - Each tab starts with what is connected and one main button.
  - Pairing a PC ends with "What may it do?".
- New: first run is two screens.
  - "Your agents" has one Set up everything button. If a step fails, "Let Claude fix it" (named after your agent).
  - Then pick a folder, or skip. No Git needed, no locked buttons. "Finish setup" stays as a chip until you're done.
- New: Room left. See how much usage each sign-in has left on this PC, your other PCs and anything lent to you. New agent suggests the place with more room.
- New: the phone home starts with "Needs you" and big answer buttons. Setup is one small "2 of 3 done" chip.
- New: command line settings. `potato-workspace settings`, `labs`, `agents`, `models` and `status`. Every change shows what will change first and needs `--yes`. If an agent runs it, you get an Allow card.
- Easier:
  - Greyed buttons say why.
  - Empty screens offer a real next step.
  - A newly paired PC says what it may do and how to change it.
  - Borrowing says which switch is off and on which PC.
  - Setup steps show plain words with the error tucked under Details.
- Labs is one page, grouped and searchable, one click from Settings.
- Plain words: internal names like "pane", "session", "relay" and "Shelf" are replaced across the app. For example, "Shared tools", "One window" and "A window per agent".
- The sidebar ⋯ menu is tidied into groups, with a Browser entry.

## 1.1.3

This is a beta.

- Helpers on standby now really work.
  - An agent that asks for a helper of the same type takes the one you keep ready, on the model you picked. Its answer comes back to the agent directly, never as a message in your chat.
  - A finished standby goes back to Ready.
  - "Remove from" keeps it warm for any agent, and Close stops it.
  - Rows show what a helper is doing while it starts, and open instantly when clicked.
- An agent can answer its helper's simple permission questions ("Let the agent that started a helper answer its questions", on by default). Risky asks still come to you.
- Helper results are put together by the app from what actually changed (files from git, commands it ran), instead of asking the agent to print a report.
- Safer: a command an agent runs in its own window can't change your settings without your Allow.
- When an agent crashes you see its last words instead of "exit code 1", and it restarts once by itself.
- Uses less memory: warm agents wait when your PC is low on memory, PCs with less memory keep fewer ready, and OpenCode chats clean up their tool helpers when they close.
- Fixed:
  - Opening a running agent now lands on its latest message.
  - Force yes's warning showed behind the side panel.
  - The Add a helper model menu closed the popover.
  - Comments and arrows showed in Markdown files.
  - Word temp files showed in Files.
  - The browser opened blank.
  - A chat on another PC looked unstyled.
  - New agent had no Where choice.
  - The Request usage sheet couldn't be clicked.
  - The Team page didn't scroll.
  - Setting up the Worker failed when the app was installed in a folder with spaces.
- Faster: the window opens before the tray icon is ready, and the phone app loads about 20% less on first open.

## 1.1.2

This is a beta.

- New: SSH build boxes. Add a device › Over SSH checks what is installed there, and you can open terminals on it (chats over SSH come later). Your WSL distros are offered as places to start agents too.
- New: files between your PCs. A Files tab per device, Copy to this PC, Send a file there, and Get it for an agent's result file. Transfers resume after a dropped link, nothing is overwritten without your yes, and sign-in and key files are never shared.
- New: move a chat to another PC: take the conversation, or the conversation and your changes (through git).
- New: lend your sign-ins to your own other PCs without a team, and let agents send work to another PC (both off by default; no login ever travels).
- Helpers: add a helper with + on an agent in the sidebar (agent and model are enough). Helpers sit under their agent, a waiting helper is used by the next matching task, and an agent can take over one you are using (your message goes back to the box). Drag an agent onto another to make it its helper.
- New: a mark-up bar on artifacts (select, pen, shapes, text, colour, send to chat) and "Open in" beside the chat, its own window, or the agent browser. Point and Fix is now the bar's select tool.
- Agent browser: any public website (your home network stays blocked), Check it, a sign-in pause where you sign in yourself, and a globe button to browse.
- Team: pass a task to a teammate (optionally through your lent usage), a Shelf to suggest skills and tools with one click (secrets stripped), and invite links that open the app.
- Setup steps are one button now: Update Worker and Set up stable link run by themselves, try 3 times, then hand the job to an agent.
- Labs: a whole-day time machine (go back to any point today, also from the phone), a guide video tour, and smaller app-only updates (from 1.1.3).
- Windows notifications get Allow / Deny and Yes / No buttons; a log of what your phones did; "Sending stopped · Try again" when a message gets stuck.
- Share to Potato from any phone app; the phone Inbox shows Done today, and the drawer shows Ready helpers.
- Search inside files, Material file icons, a Files section that folds, Word page breaks, footnotes and text boxes, the pet shows your companion's mood, and a switch for "Work on a copy".
- Fixed: Keep all did nothing; Inbox rows did not open their chat; lend sign-ins showed as "Lend Claude 3" and falsely as "Sign-in expired"; Sign in again now opens a small sheet instead of a new agent; the helper's chosen model was ignored; standbys vanished and could not be closed; agents could see "unknown tool" because the installed app pointed at an old tools program.
- The theme menu offers Light, dimmed; Phone control is a dropdown; the background tasks list opens.

## 1.1.1

- New look for the chat's right panel: calm sections (Environment, Context, Connectors, Outputs, Changes, Background tasks, Files) with more colour, and "Done means" folded into Changes. The old result strip is gone.
- New theme: "Light, dimmed" (Settings > Appearance), easier on the eyes than plain light.
- The top bar now shows helpers only and stays in split view. Drag a chat to the left, right, middle (50/50) or bottom to split, with a live preview.
- New: standby helpers. Make a helper ahead of time ("Reviewer · Codex"); it waits ready without using tokens and the next matching task starts on it at once.
- Artifacts open beside the chat, with Point (click part of the page to ask for a change) and Share (a read-only link that expires).
- Word files look like Word: white pages, real table borders, headers and footers, fonts. Excel keeps its cell colours, borders and widths.
- New Team page: people, usage, tasks and feed in one place. "Here / away" is shared; project and chat names only if you turn them on.
- One Cloudflare Worker for the team relay and the stable phone link, and team invite links that work once and expire after 24 hours.
- Several companions (up to 8), each with its own name, colour and memory; one is the default.
- Labs: companions can keep a journal and a diary and show their mood, and a companion can run as your own Discord bot (your bot token stays in Windows' credential store; it only answers in channels you allow and has no tools).
- Project guide (Labs): a browsable guide to a project, made only when you ask, and readable by agents.
- Leaving my desk: one switch hands control to your phone until you're back; plain yes/no questions can be answered from the phone notification.
- Search inside files, open a chat or file in its own window, a budget per project, a hint when a cheaper model would do, and a speed report in Settings.
- What's new: a short animated tour after an update, and a Feature guide (Help menu).
- The Inbox is compact: "Nothing needs you", Done today and team activity.
- Usage: one row per real account; lend profiles are named by their profile name, with a "Show usage" tick; past lends and borrows can be cleared.
- Settings: setup checks show the last result at once, dropdowns are readable in dark mode, keep-warm takes any number up to 10, approvals can be cleared, built-in agents can be hidden, and menus close when you click away.
- Chat: "/" commands show at once, a "View: Summary" menu (Summary is the default), a pinned tab back to the chat in the file tabs, and "Done means" can be hidden.
- Fixed: the same answer sometimes showed twice.
- Fixed: a line-ending-only change no longer reads as thousands of changed lines.
- Fixed: "Tools are out of date" now shows with Reconnect when an agent's tools are older than the app, and old tool settings are refreshed on start.
- Fixed: the limit nudge repeated; it now says it once per level.
- OpenCode's multiple-choice questions show as a question card.

## 1.1.0

This is the first public release since 1.0.15. It includes everything from the 1.0.16 to 1.0.29 betas, plus:

- New: connect your own computers. Add another PC in Settings > Devices and start agents on it from this one ("Where" in New agent). Each PC shows clear states (online, asleep, signed out there, needs a person there), keeps a log of what the other did, and shows "X is connected" with Disconnect. Pair far away with a one-time link. Sign-ins never leave the PC they belong to.
- New: Force yes, Fences and Pins. Force yes answers only low-risk asks for you ("allow once", never "always", never deletes or anything that looks like a password) and logs each one. Fences keep agents out of folders and files you choose. Pins set the model, mode and notes new agents start with, globally or per project.
- New: Routines and Chains. Run work on a schedule, or add "Then…" on a result card to start the next step when one finishes, with a queue that runs at most a few at once.
- New: the agent browser (Labs). Agents can open, read and click pages of the app you are building, with a bar on the page so you see what they do.
- New: edit files in the file tab, with code colours, Ctrl+S, Revert and a warning when the file changed on disk.
- New: pictures in chats, "Show earlier" for long chats, drafts that follow you between PC and phone, and agent sign-in without a terminal.
- New: messages say which device sent them, and you can rename your devices.
- Big Word, Excel and PDF files (up to 500 MB) now open beside the chat; a 60 MB Word file shows its text in about a second.
- Stable phone link is easy to find: "Keep one address" in Connect > Phone, with a step-by-step sheet.
- Phone: new chats start much faster (the agent wakes while you type), a model picker on New chat, helpers nest under their agent in the drawer, the companion screen no longer overlaps, artifacts fill the screen, one stop button.
- Fixed: opening a PDF could crash the file tab.
- Fixed: chat agents now show their models the first time you open New agent.
- Fixed: the "Continue where you left off" card kept coming back after Hide.
- Fixed: Windows firewall pop-ups during app tests.
- Smaller download: unused bundled Git files removed, one MCP program in the installer.

## 1.0.29

This is a beta.

- New: artifacts. An agent can make a page (a web page, Markdown, a picture or a diagram) that shows as a card in the chat and opens beside it, with versions, Reload and Open in browser. Also on the phone. The page runs walled off from the app and your files.
- New: a message rail next to the chat's scroll bar. One dash per message, the one you are reading is brighter; rest the mouse to see the message, click to jump, drag to move through the chat. Alt+Up and Alt+Down jump between your own messages. Also on the phone. Turn it off in Settings > Agents.
- New: open Word, Excel, CSV, PDF and web pages beside the chat. Word shows as a page, sheets as a table with a sheet picker.
- New: "Work on a copy". Start a chat on a separate copy of the project, then Keep the changes or Throw away the copy. Folders without git get a trial copy.
- New: split into up to four chats (2 by 2). Drop files or folders from Explorer anywhere on a chat to attach them.
- New: Point and Fix sends your note and the screenshot straight into a chat, shows the picture in the message, and "Check it again" shows before and after once the agent is done.
- New: a stable phone link. Put your own small Cloudflare Worker in front of the automatic tunnel and the phone's address never changes (Settings > Phone link > Stable link).
- New lending flow: sign in inside the profile window (nothing opens in your sidebar), a half-made profile is kept if you leave, and the borrowing PC shows the profile's real name.
- Faster: long chats stay smooth while an answer streams, the window opens before the start-up chores, and long code or output folds after 30 lines with "Show all".
- A message never waits forever: after 20 seconds with no answer you see "No answer yet" with Try again; a chat that is starting shows "Waking up…".
- Phone: Light / Dark / Auto theme, a number on the app icon for chats that need you, usage at the bottom of the drawer, and a short line when this phone may not stop or close agents.
- Fixed: yes/no buttons on terminal agents (like "trust this folder") sometimes did nothing; a failed answer now says so with Try again.
- Fixed: agents added with the wizard (like Agy) had no way to set up their chat. Every agent page now has a Chat adapter row.

## 1.0.28

This is a beta.

- New phone look: calmer and smaller text, thinking folded into one line, a clear status in the header ("Sending…", "Working · step 3 of 6", "Needs you", "Done · 48s"), chats named by their task, a cleaner drawer with "Needs you" on top, real model names, a new result card with "Open changes", and approval cards where risky steps need a press and hold.
- Phone: quick replies only when the agent asks, a message shows "Sending…" until the PC has it and a plain error with Retry if it fails, edit queued messages, and a text size setting.
- New: review the last turn file by file. Keep or put back each file (keys J, K, A, X, T, V), with "looked at" ticks and "Changed since you looked".
- New: open any file in your own editor (VS Code, Cursor, Windsurf, Zed, Sublime, Notepad++), also at the line with Ctrl+Enter.
- New: a "Done means" list per project (build passes, tests pass) checked on each result, with "Fix it".
- Updates wait for your agents: "When they finish", "Tonight" or "Now". After the restart, "What is new" shows once.
- New: when an agent's sign-in ends, one card keeps your message and sends it again after you sign in.
- New: a problems list in the status bar, clearer error cards with "Copy for support", and a quiet check at start that only speaks up when something is wrong.
- Fixed: the tab "x" now asks before closing an agent that is still working; Check my setup shows the time in your language.

## 1.0.27

This is a beta.

- New: find in this chat with Ctrl+F. Every match is marked, "1 of 14" counts them, and folded steps that hold a match open by themselves.
- New: in an empty message box, the up arrow brings back what you sent. Ctrl+R searches everything you sent and puts it in the box (nothing is sent).
- New: "New since you looked" marks where you stopped reading, with how many answers and files changed since then.
- New: a quiet line under each answer with its time and steps, and one tip when a turn took far longer than usual. Also on the phone.
- New: an undo bar. Closing an agent, removing a project, stopping all, throwing away a copy or deleting closed chats shows "Undo" for 8 seconds (Ctrl+Z). Ctrl+Shift+T reopens the last closed chat. Closing an agent that is still working still asks first.
- New: rest the mouse on an agent in the sidebar (or press Space) to peek at what it is doing, with Open to the side and Stop.
- New: a "Getting started" list on the New agent page. Its six steps tick themselves as you do them.

## 1.0.26

This is a beta.

- Chat first: every new agent starts as a chat. Terminals are hidden unless you turn on "Show terminals" (Settings > Agents > Advanced). Terminals you already have open keep working.
- New: a plan progress bar at the top of the chat ("3 of 6 · the current step"). Click it to see the whole checklist. Also on the phone.
- New: edit or remove a message that is waiting in the queue. Nothing in the queue is sent while you edit. Also on the phone.
- Check my setup: Test now works and remembers the result and its time. Every agent has an action (Test, Open, Install or Sign in), and agents you have not installed no longer count as problems.
- Updates: the download shows MB, speed and time left, then "Installing". A download that stops for 45 seconds ends with Try again instead of waiting forever.
- Fixed: a pane opened in its own window could crash with "Something went wrong" right after it opened.

## 1.0.25

This is a beta.

- Phone: start a new chat from the phone. Pick the agent and a project the PC already knows, choose Chat or Terminal, and type the first message.
- Phone: the model label is now a real picker for model, mode and effort, with a short line about each. Full access shows a yellow shield and needs a press and hold.
- Phone: reopen closed chats from the drawer, and press and hold a message to copy, select, share, edit and send again, or retry.
- Phone: attach a photo or file with "+" (Camera, Photos, Files, Paste; up to 10 MB). Files are kept in one folder on the PC and removed after 7 days.
- Phone: talk instead of typing where the phone supports it. Nothing is sent until you press Send.
- Phone: quick replies when the agent asks something, saved prompts with "/", a result card when a turn ends (summary, files changed, the diff), and a live progress line while an agent works.
- Every new phone action is checked on the PC against what that phone may do and the agent's own remote setting.

## 1.0.24

This is a beta.

- New phone app: it works like a chat app for your agents. It opens in the chat that needs you, a drawer from the top-left lists your agents by project, tool steps fold into one line, and one big box at the bottom does the writing.
- Phone: approvals and questions are cards in the chat (high risk needs a press and hold), a "needs you" pill shows another agent's question, Stop one agent with one tap, plain words when the PC can't be reached, setup steps after pairing, and a lock on agents the PC keeps to itself, with "Ask the PC for control". The phone is now in Traditional Chinese too.
- New: Files in the right panel. See the project's files, open one in a tab with colour, switch to what the agent changed, and tell the agent about the lines you select.
- New: the agent board (Ctrl+0): every agent in Needs you, Working and Done.
- New: drag tabs to reorder them or split, drag chats and projects in the sidebar to reorder them or pin them, drop a folder to add a project, and drop a file on a terminal to type its path.
- New: Comfort settings: text size, strong contrast, less motion, and reading results out loud.
- New: the companion can speak up when something waits for you (off until you say yes), and you can drop the Potato on an agent to ask what it is doing.
- New (Labs): a desktop Potato that sleeps on your screen and waves when an agent needs you.
- Remote control: "Allow for 15 minutes" now ends on time even if the app was closed.

## 1.0.23

This is a beta.

- New: the Potato is the app's face. The app icon, tray, taskbar and phone icon use the Potato drawing, and the companion row shows the Potato with a mood (watching, needs you, sleepy, celebrating).
- New: drag the sidebar edge and the right panel edge to make them wider or narrower. Double-click resets. Double-click a tab for focus mode; Esc brings everything back.
- New: drag a chat from the sidebar onto the left or right half to open it side by side.
- New: Remote control for each agent, in the right panel. Turn it off and paired devices cannot read, answer or type to that agent. The PC enforces it, not only the screen.
- New: continue where you left off. The start page offers to reopen the chats that were open last time, in the same split.
- New: a bell for each agent (everything, only when it needs me, only when it is finished, silent), quiet hours, and snooze for 30 minutes. Risky approvals always reach you.
- New: a usage forecast. "At this pace you hit the limit at about 15:40."
- All Settings pages are now in Traditional Chinese too.
- Early versions: the app now says when it could not check for updates, instead of saying "Up to date".
- Fixes: a pane no longer breaks when the PC answers a chat request with nothing, and a drag no longer also selects the chat.

## 1.0.22

This is a beta.

- New: Traditional Chinese (Taiwan). Settings > Look and feel > Language: Automatic, English or 繁體中文. The sidebar, Inbox, panes, status bar, New agent page, Add an agent, first run and the main Settings pages are translated; other screens stay in English for now.
- New: any agent you add can also work as a helper for your other agents, and Add an agent can learn how to talk to programs that have no chat mode. It asks before it sends the 2 tiny test messages.
- New: Bring my projects from Orca. After you click, Potato reads Orca's project list on this PC and adds the ones you pick. Five more agents are listed in the store (names and commands from Orca's open-source list, with credit).
- New: when an agent updates, Potato checks it again. If its chat stops working, its Settings page says so and offers Check it again.
- When an agent stops unexpectedly you see one clear message instead of several. Very long answers and very long runs say what was hidden instead of cutting it silently. A reopened chat no longer shows an old answer as new. A question answered in another window says "Already answered".
- The More menus open fully on top of everything, the pane header folds instead of cutting words off, chats have one header row, and the message box chips say what they set.
- Smaller fixes: one chip style everywhere, Settings > Connect as four cards, plain words on team cards, Bring my chats says why an agent is missing, and the phone address is no longer shown in a text box.

## 1.0.21

This is a beta.

- New look: warm charcoal with a little colour that means one thing each. Orange is your move (Needs you, Send, where you are), green is working, yellow is risk, red is broken.
- Sidebar: each project is a card with its branch and how much changed; an agent's icon carries a small dot for working, needs you or error; the footer is one row (Settings, Review, more).
- Inbox: one flat list. Each item shows the agent's icon and what kind of ask it is (Question, Permission, Stopped, Done), with a one-line heading.
- Agent panes: a one-row header, tabs for the agents in the same project (with a dot when one is working or needs you), a plain side panel, and Changes with added and removed line counts.
- Status bar: each agent's usage under its own icon with a small meter; it turns yellow from 80% and red when a sign-in expired, and shows how many agents are working or need you.
- Chat reads like a document, and the message box shows a yellow shield only when the agent has full access.
- New agent page: one question, three starters to try, and Start once you type.
- One empty-state style, one type scale, and the same hover, selected and focus look everywhere.

## 1.0.20

This is a beta.

- New: Add an agent in one box. Type a name; Potato finds the program, checks its version and says hello to it, with no model calls. Agents that only work in a terminal are added as terminal agents. Installs ask once first.
- New: Found on this computer. The Add an agent box lists agents already installed, with Add and Add all.
- New: every agent shows what it can do (chat, remember, pick a model, ask before changes). A tick only appears when it was proven; the rest say "Not seen yet" until a chat shows it.
- New: Settings opens on an Overview (agents, sign-ins, phone, updates, helpers) and has eight plain pages, search with everyday words, a page per agent, a dot on what you changed, Reset per row and Undo.
- New: agent icons. Each agent shows its own icon instead of a dot, in the sidebar, usage bar, New agent page and Settings; the working and needs-you marks sit on the icon.
- New: OpenCode spend (today and the last 7 days, per model) in the usage bar, read from OpenCode's own files on this PC.
- The New agent page lists the same models as the chat, with descriptions, once the agent has reported them.
- Chats: an agent that stops on its own is shown as an error, not a success; agents that only send models or modes get a working picker; Python agents get UTF-8 output.
- Safer setup checks: a help text can no longer turn on a skip-permissions flag through a short alias, a model list command is checked before it runs, and a resumed chat stays in its own project.
- Smaller fixes: one count for running jobs, no "Connection lost" before the first connect, readable usage wording, plain Inbox words, delete asks first in Closed chats, and the Shortcuts sheet has a title.

## 1.0.19

This is a beta.

- New: Settings > Agents > Default model. Pick the model each agent starts on, in chats and terminals. The New agent page starts on it, and the Default model for helpers still wins for helpers.
- New: Get early versions (beta) in Settings > Updates. Settings are backed up (the last five), and Restore the last good settings brings them back.
- Terminal agents now close with the app instead of running on unseen. After a crash, the next start cleans them up, and a run that was ended offers Reopen.
- A chat no longer gets stuck at "Waiting for you" with nothing to press. A permission question is always shown with buttons, and one that can't be shown is turned down so the agent moves on.
- Borrowed Claude sign-ins work in chats, not only in terminals. The lend note explains that a borrowed sign-in is billed like an API key on the lender's side.
- A background-task message from Claude Code shows once as a small notice, not twice as raw text.
- OpenCode helpers: chats survive an app restart for the agent that started them, a stale helper model is dropped with a note instead of failing, and OpenCode's own errors are shown in plain words.
- Helpers (MCP): run several at once with run_agents (up to 8 by default, a setting), ask another agent to review a result with review_by, and the app can answer a helper's read and search questions for it (edits and commands still wait for you). Read-only runs prove the project folder did not change.
- Helpers (MCP): the lane is now a hint. If a chat can't honour read-only or a model, the terminal runs it and the answer says what changed. Every refusal includes a call that works.
- Helpers (MCP): the MCP can start the app in the tray when it isn't running. Results can be brief, and every answer says what was and wasn't checked.
- Errors show as plain sentences everywhere, and the app keeps a private log file (secrets removed) that goes into the diagnostic zip.

## 1.0.18

This is a beta.

- Security: the app's local connection now trusts only the app's own window. Before, a web page served from any localhost address (for example a project's dev server) could control agents without a token.
- Helpers asked to be read-only now really are in chats too. OpenCode switches to its plan mode, and file edits and commands are refused. When a request can't be done, the message says which call works instead.
- The MCP tool list is about 70% smaller, the "app and MCP are different builds" warning shows once per changed tool instead of on every call, and waiting for helpers can last up to an hour in one call.
- A pre-started agent stuck at a sign-in screen is no longer restarted every 30 seconds. It tries 3 times, then waits until you sign in.
- Settings is simpler. Focus Time, the Recorder, Clip It, Tag Your Agent, the moving tray icon and the old built-in orchestrator are gone. New: Discord alerts, and Uninstall everything in a Danger zone.
- Team shows "Couldn't check who is online" instead of a raw error when a ping fails.
- Plainer words: "Always for this agent", "Untitled chat", "background tasks", "replies" instead of "turns", "New PowerShell terminal", capitalised model names.
- Bring my chats has one Bring button and says why an agent's chats can't be read. The usage bar says "Not shared" instead of "Unknown".
- "Connection lost" only shows after a real drop, not on a fresh install.

## 1.0.17

This is a beta.

- New agents start as a chat by default (a terminal when the agent has no chat). The New agent page remembers your last choices: chat or terminal, agent, sign-in, model and project.
- The New agent page has a model picker. Settings has a default model for helpers, per agent. Shells like PowerShell are no longer listed there.
- A chat picks its model in this order: the one asked for, the helper default (helpers only), your setting, your last pick, then the agent's own default.
- Starting a chat shows a "Starting" view at once instead of waiting with nothing on screen.
- Copy a file in File Explorer and press Ctrl+V in a chat: it is attached, like the attach button. Several files and folders work too.
- A usage bar along the bottom shows each sign-in's usage, with agent logos.
- Lend through my PC (Labs): lend your Claude sign-in or API key, or a Codex or Gemini API key, to a teammate. The login stays on your PC. Codex signed in with ChatGPT says "not supported yet".
- Lending works across countries and different internet: it uses a relay when a direct link fails, reconnects by itself after a drop or a restart of the lending PC, and waits longer on slow links. Test link checks a lend end to end and says what works. Team shows pings for each teammate.
- The PC stays awake while you lend and while agents work.
- Helpers start as chats by default, and chats start faster with warm sessions.
- Hand off does a Quick handoff or a handoff to a new agent.
- Bring my chats reads OpenCode 2 chats, opens old chats much faster, and the page loads faster when you open it again.
- OpenCode 2 runs in the chat. Its terminal starts without the flags 2.x no longer has, and a billing or credit problem is shown in plain words.
- MCP: long waits in one call, discard closes the pane first, closed helpers can be reopened, and cleanup tools are in the default set.
- Fix: a team relay no longer answers a reconnecting device with "too many requests".

## 1.0.16

This is a beta.

- Team: a new Team page in Settings. Start a team or join one by pasting an invite: your name is filled in and joining is one click. The page shows Connecting, Connected or what is wrong, the invite comes with a QR code, and people waiting to join get Let in and Decline right there.
- Team: Create team relay puts a free relay in your own Cloudflare account from a pasted token. The token is used once and not kept.
- Team: War Room events in Inbox, Team. Pushes to main and new PRs from teammates show up, and when CI on main fails a "main is red" banner lets one person Claim it.
- The welcome now takes you from install to a first result in four steps: pick agents, connect them, pick a project, then watch Claude hand a review to Codex. If the agent answers by itself instead, it says so, with Try again.
- Warm Codex helpers no longer die at start. Codex's update menu is skipped for that launch, and nothing is installed.
- Keyboard shortcuts are now yours to change. Settings, Shortcuts lists every shortcut: change it, turn it off or reset it. You get a warning when keys clash with another shortcut or with keys terminals need. The Ask bar, Stop all and the mode switch can use your own keys too, and if the system refuses a key the old one stays and Settings says why.
- New keys: Alt+Shift+Down and Up move between agents, Alt+Shift+1 to 9 jump to one, Alt+Shift+N goes to the next agent that needs you, and Alt+Shift+I opens the Inbox (Cmd+Option on a Mac). The command palette lists agents that need you first, then the one you used last, and has Inbox, next and previous actions.
- The app opens on the pane and tab you left. If terminal agents ended with the restart, one line says so, with Reopen (starts each again in its folder) and Dismiss. Chats still come back on their own.
- After you answer an Inbox card with a key, focus moves to the next card and "Next: agent" shows for a few seconds. The pane approval card shows its keys.
- An agent with several sign-ins starts under the one you used last, with no extra step. Shift+Enter, Shift+click or a small Change button picks another. The usage-limit card has "Use another sign-in".
- The update notice shows progress ("Downloading 42%"), then Restart now or When agents finish. It names the agents that will stop and says chats come back but terminal agents are not reopened. If the install fails after agents were stopped, it says so and offers Reopen chats.
- The terminal keeps your place while an agent prints. Scroll up and a "Jump to latest" button appears. The terminal font adds SF Mono and Menlo, and Option works as Meta.
- The welcome is a real dialog: Tab stays inside it, Esc works the way the footer says, and the app behind it is not reachable. Step 1 is shorter, "How do you work?" moved to the last screen, the two skip buttons are one "Skip for now", and the last step shows a plain summary with the exact words one click away.
- Sign-in and Check my setup are now in the basic Agents settings. Agent definitions moved to advanced.
- An empty Inbox leads with "Start an agent", and the Focus timer stays hidden until an agent has run. The sidebar footer shows text labels and "Review · N" in wide windows, Settings has its own icon, and rows that need you are read out as "Agent, needs you".
- One set of words everywhere: "agent" instead of "AI helper", "sign in" instead of login and account, and "Chat" instead of "Chat (ACP)". The Puppet Master name is gone from visible text.
- The mini bar shows the agents' real names and puts the ones that need you first. The New agent page says "New agent", shows its question over the box, and explains cards once.
- On a Mac, Ctrl+K, Ctrl+Shift+F, Ctrl+/ and the split key use Cmd only, and the Mac defaults for Ask bar and mode switch no longer use Ctrl+Alt+Space, which macOS uses to switch input source. A plan for the full Mac port is in docs/plans/macos-port.md.
- Fix: opening a link no longer goes through a command shell. Only http and https links open, so a link with & or | can't run commands.
- Fix: a locked or damaged settings.json is no longer overwritten with just the newest change. The save is refused and a damaged file is kept as settings.json.bak. Clearing a setting now resets it to its default.
- Fix: removing an account can no longer delete folders outside the app's own accounts folder, even if its folder was set with ".." in the path.
- Fix: the MCP tools and the CLI no longer read the app's address from the current folder, and only connect to this computer.
- Fix: the local bridge and the phone server refuse oversized requests, time out slow ones and limit open connections.
- Fix: a refused pane lease no longer shows another session's id.
- Fix: pairing codes are checked in constant time and dropped after 5 wrong guesses.
- Fix: Settings shows the real version, and the phone input delay default is the same everywhere.
- Fix: a failed save no longer shows "Saved" or clears what you typed, and a typed API key is no longer lost when secure storage is off. Ask bar and stuck-warning settings put the old value back.
- Fix: a rejected account rename goes back to the saved name, a failed refresh keeps the list and shows an error, and the public address panel shows an error instead of failing silently.
- Fix: Settings, Agent definitions no longer shows "Cannot read properties of null".
- Fix: cancelling a headless run while it is starting now stops it instead of letting it run on and edit files.
- Fix: closing a chat while its adapter is starting no longer leaves a hidden process running.
- Fix: long headless runs keep their session, so a follow-up can resume. A stuck or unwatchable process is force-stopped, and an unused warm process is stopped when its run is cancelled.
- Fix: a chat turn that can't start no longer leaves the chat refusing every later message.
- Fix: a restarted pane's old exit no longer revokes the new pane's hooks or reports it as exited.
- Fix: terminal output without line breaks no longer grows memory without limit, a failed pane start no longer leaves its process running, closed panes leave nothing behind, typing no longer holds up other panes, and two quick resizes no longer leave the grid the wrong size.
- Fix: two writers can no longer corrupt the event log. Unreadable lines are skipped, recent events are read from the end of the file, and the log rotates at 32 MB.
- Fix: a terminal whose history can't be read now retries, then goes live, instead of showing nothing.
- Fix: Update now checks again after the download for agents that are working or waiting for you, and only stops agents just before the installer runs.
- Fix: the bridge answers refused requests reliably instead of sometimes resetting the connection on Windows.
- Fix: the personal-folder guard passes, and an ACP chat test that failed now and then waits for the journal to settle.

## 1.0.15

- Switching between Orchestration and Individual now moves your agents: each pane flies to its own window and back, including agents that are only in the sidebar. Pick Domino, Ink or Off (a quick fade) in Settings, General, Mode switch animation, and press Preview to see it. With Windows animation effects off it just fades.
- Individual mode puts the windows side by side at their normal size, in rows under the mini bar, with your active agent first and nothing overlapping. Pick Cascade in Settings, General, Window layout in Individual for the old step-down look.
- The mini bar scrolls when you have many agents, grows to fit them first, and each agent has a small × to close it.
- Fix: the More menu on a pane no longer opens off the left edge of the window.
- Fix: helpers started from a chat now sit under that chat in the sidebar and count as its helpers. Before, a chat restored when the app started could lose track of its helpers, so they showed as normal agents.

## 1.0.14

- Chat (ACP) agents get a real chat pane, in the main window and in their own window. No more "no terminal" message: the pane shows the agent, project, login and status, the conversation with its questions, a composer, and a short result (files changed and the agent's summary).
- Warm agents now follow the project you work in: your last run or the pane you click. When you switch projects, the new folder is warmed first and the old one is closed only after that. A folder the agent hasn't trusted yet stays cold, and Settings says why.
- A new warm agent starts as soon as one is used.
- Claude now uses Potato Workspace's run_agent for delegated work instead of its own subagents, and our tools stay loaded in projects the app sets up.
- Tools that only work on a terminal now say so clearly when used on a chat pane, and point to the right tool.

## 1.0.13

- Individual mode no longer looks like a crash. A small bar stays at the top of the screen with your agents, "+ New" and "Back to Orchestration", even with no agents open. After a switch you get 8 seconds to undo, and the first switch explains what will happen. The mode switch is now a clear Orchestration | Individual toggle, the tray icon brings your agent windows back, and Ctrl+Alt+M switches modes (if no other app uses it).
- Starting in Individual mode with no agents opens the main window instead, with a "Switch back" button.
- Helpers can run as chat (ACP) agents: with Chat (ACP) on in Labs, helpers use it when the agent supports it, and the result says which way they ran. Choosing Terminal in Settings is always kept.
- Chat (ACP) agents can run under a saved login, like terminal agents.
- "Run helpers on" picks which login your helpers use, per agent. Panes show which login they run under.
- OpenCode supports more than one login.
- MCP is sturdier: it finds the app again after a restart (on any port), waits for a restarting app instead of failing, stops waiting when you cancel, never starts a second run when a call is retried, and every error says whether to retry and how to fix it.
- A run cut off by an app restart can be continued with a follow-up instead of being lost. Two callers can no longer take over the same pane at once.
- Helpers end their answer with a short structured summary (files changed, checks run, open questions). The default MCP tool list is shorter: 10 core tools, with the rest still callable.

- Helpers now close with the agent that started them. Close an agent and its helpers (and their helpers) close too. Turn this off in Settings with "Close helpers when their agent closes".
- New "Closed chats" list at the bottom of the sidebar. Reopen a closed chat with its history, or delete it for good.

## 1.0.12

- Fix: your chats now come back after you quit the app or install an update. Before, quitting or updating counted as closing every chat, so they disappeared from the sidebar (they were still saved). Only closing a chat yourself closes it now.

## 1.0.11

- The New agent button (and Ctrl+N) opens the full New agent page again. The small arrow next to it opens the quick menu.
- The New agent page has a Project picker: your saved projects, folders of running agents, "Add project..." and "Choose another folder...". It remembers the last project you used.
- The + on a project in the sidebar opens the New agent page with that project already chosen.

## 1.0.10

- New sidebar: your agents are grouped under projects. Add a project, start a "+ New agent" inside it, and fold a project away. Agent rows are slim, one line each. Group by project or by status, with Pinned on top.
- A "New agent" button (Ctrl+N) and a Search row now sit at the top of the sidebar.
- Agents waiting for you now show a "Needs you" label.
- You can hide agents you don't use from the New agent menu ("Edit list...").
- "Hand off from here" / Hand off button: the agent writes a HANDOFF.md, then a new agent of the same kind and model picks it up.

## 1.0.9

- Fix: after an install or update, Windows started Potato Workspace with a restriction that stops it following links, so agents installed through links (like Codex) failed with "No application is associated with the specified file". Potato Workspace now restarts itself without that restriction, and if it can't, tells you to reopen it from the Start menu.
- Fix: Codex in the Chat tab now gets Potato Workspace's tools (they were dropped when Codex's own settings had an entry with the same name).
- Fix: Codex started with "never ask" approvals can now use Potato Workspace's tools; only Potato Workspace's own server is pre-approved. "Add Potato Workspace to your agents" offers to add this to existing Codex settings, with Undo.

## 1.0.8

- Fix: agents in a Terminal pane failed to start with "No application is associated with the specified file" when the first matching program on PATH was a broken link (for example during a Codex self-update or after a winget upgrade). Potato Workspace now starts the first program that can actually run, by its full path, and says which files it tried if none can.
- Fix: the setup check now finds agents installed with winget, and winget's "already installed / no upgrade" answer counts as success instead of an error.

## 1.0.7

- Fix: chats in the installed app now get Potato Workspace's tools (the app looked for its tool program in the wrong folder). A chat says so if the tools can't be added. Same folder fix for phone pairing and agent adapters.
- Fix: "Add Potato Workspace to your agents" repairs the connection 1.0.6 wrote that pointed at a program that doesn't exist.
- Helper agents setting: Always show them (default), Let the agent choose, or Always run in the background. "Keep helpers open when they finish" is on by default.
- Stop is now the send button; the Working bar is gone.
- Pin chats to the top of the list.
- + menu: Add files, Add folder, Add image. Folders show as a chip with a file count.
- Set up any agent by choosing its settings file (and skills folder), including agents Potato Workspace doesn't know.

## 1.0.6

- New chat look: a decision card for permission asks (Allow or Deny, with "Don't ask again in this chat", hold to allow for deletes and moves, and answered asks fold to one line). Agent thinking is shown and folded. Tool calls show as cards with a status. Terminal output has Copy, change cards have Copy patch, and there is a live step list with a timer, plan progress, code block headers, and Copy and Retry under replies.
- New message box: one card with model and mode menus, an effort switch, a context ring and stacked queued messages.
- "Add Potato Workspace to your agents" now also sets up custom agents and store agents (Gemini CLI, Qwen Code, Copilot CLI, Droid, Auggie, Kimi Code, Kiro; Mistral Vibe gets skills only). It lists the agents it cannot set up, with the reason.

## 1.0.5

- Chat messages show added files as chips instead of pasting file text into the message. Paste images with Ctrl+V. Type @ to add a project file.
- Files reach the agent as real attachments: images as images when the agent supports them, other files as file links or file contents.
- Fixed: 1.0.4 did not bring over data from 1.0.3. On first start, 1.0.5 copies your 1.0.3 data once. It only fills in missing files and never changes the old folders.
- Fixed: Potato Workspace now uses its own ports (17421-17499) so it does not clash with Puppet Master.
- Security fixes for the local bridge, the proxy marker and checkpoint restore.

## 1.0.4

- Potato Workspace is fully separate from Puppet Master: its own tool server, skill pack, ports, data folders, companion folders and release uploads.
- Existing data in the old folders is copied once into Potato Workspace's own folders; the originals are left untouched.
- Chat helpers now apply the requested model and reasoning before the first message, and report the model actually in use instead of silently using another one.
- Helpers started from a chat are nested under the chat that started them, the same as terminal helpers.
- Fixed: a helper chat now keeps its starter and its parent pane across an app restart. The link is saved with the conversation, so a restored chat stays nested under its parent and its starter keeps owner-only control. Older saved conversations still load.
- Chat replies now report background work separately from the turn: `wait_agents` keeps waiting while reported background tasks run, and `background_tracking` says when an agent cannot report them.
- Every permission prompt now records why it ended (`answered_by_person`, `answered_by_agent`, `cancelled`, `turn_ended`, `session_ended`), and `wait_agents` can confirm that a prompt is stable with `confirm_prompt_ms`.
- `wait_agents` replies also include how long a prompt has been open and the last prompt that ended.
- Chat messages can now attach files: the + button (or dropping files on the message box) takes several at once, puts text and code file contents inline, and copies images, PDFs and other binary files into `.potato-workspace/attachments/` so both terminal and chat agents can open them.
- `wait_agents` now recognises a finished chat helper and returns its final reply once, instead of asking again with no pause. It also waits a short quiet window after reported background work drains so a later reply is not missed, paces retries when a wait slice returns early, and reports a local connection failure as `bridge_unreachable` (“the bridge may still be running”) instead of `bridge_down`.

## 1.0.3

- Helpers now show in the sidebar. Agents can no longer hide them unless you turn on Allow hidden helpers.
- The model and effort you ask for are now what the helper runs on.
- Read-only helpers work in a visible pane.
- Trust this folder now works on the screen that lists pre-approved tools.

## 1.0.2

- Agents installed while the app is open now work without restarting the app.
- Helpers can use a different login: choose it in Settings, or pick it on a card.

## 1.0.1

- Update test release: no changes to the app.

## 1.0.0

- First release of Potato Workspace: agents, panes, terminal and chat in one app.
- Installer includes Node.js, npm, Git and cloudflared.
- One-click updates from GitHub Releases.

## 0.1.5 - security patch

- Fixes a bridge authorization bypass: requests that came through a tunnel, a reverse proxy or a
  web page were trusted as the desktop app and needed no paired-device token. All earlier
  releases (0.1.0 to 0.1.4) are affected; update. Details and what to do:
  `docs/security/2026-10-14-tunnel-auth-bypass.md`.

## 0.1.2 — PWA fixes and MCP publishing

- Mobile PWA bug fixes and polish
- MCP server publishing workflow (`@puppet-master/mcp`)

## 0.1.0 — initial scaffold


- Monorepo: `@puppet-master/{shared,cli,bridge,mcp,app}` workspaces
- Tauri 2 + React + xterm.js desktop app
- Rust PTY manager with `portable-pty` (Windows ConPTY)
- 5 MCP tools: `list_panes`, `spawn_agent`, `read_terminal_buffer`, `write_terminal_input`, `kill_pane_process`
- Local HTTP bridge (Node stdlib) with SSE event stream
- Built-in Puppet Master LLM chat (Anthropic + OpenAI) using the same MCP tools
- Settings panel for API keys + model picker (Anthropic / OpenAI)
- Status heuristics: `running` / `waiting_input` / `idle` / `error`
- Unit tests: 6 scrollback buffer tests passing
- Bridge smoke test: `scripts/test-bridge.ps1`
- MCP smoke test: `scripts/test-mcp.ps1`
