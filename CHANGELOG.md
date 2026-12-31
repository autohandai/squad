# Changelog

All notable changes to Autohand Squad. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
SemVer. Nightly builds publish the **Unreleased** section as-is; a stable
release moves it under a version heading.

Release notes on GitHub add a download table and the categorised pull-request
list to the section for that version.

## [Unreleased]

### Highlights

- **New members ask to be set up.** Open one and it asks for the tools, folder and app its job needs. Answer with a button and it gets going.
- **Connect apps and allow folders from your iPhone.** When a member needs one, a card in the chat asks. Allow a folder with a tap, or start connecting an app and finish signing in on this computer.
- **Quote and ⌘L in channels.** Highlight part of a message to ask about it, and jump to the message box from anywhere.
- **Members share what they learn together.** What one learns in a channel or group, the others there can use. One-to-one chats stay private.
- **What's new, after each update.** Squad now shows you this once when it has a new version.

### Added

- **256 new members and 18 teams in the Marketplace.** Each member does one job with a public project, such as planning a feature, cutting clips or finding leaked keys, and links to it. Twelve of the teams are **software factories**: some members build, another judges the result, and nothing merges without your yes. Start with the three-member one.
- 258 new birds for your members, in all three avatar styles. There are now 564.
- **Members share what they learn together.** A memory saved in a channel or group can be read by its other members, with the author's name. Leaving the channel ends that. Keep one private, or switch it off in Settings › Memory.
- Memory has a **Dreaming** tab: which messages wait to be read, when, why nothing happens, and what each dream changed. **Tidy now** runs one and **Undo** takes one back.
- Each memory says who can read it and where it was learnt. Share it with a whole channel in one step.
- Squad suggests older private memories that look like a channel's work. You decide whether to share them.
- The memory graph shows members' faces, a colour for each, and lines between those who share. Group it by channel.
- In the memory list: sort, filter by channel, source and reader, act on several at once, combine copies, and undo Forget. Press / to search.
- After an update, Squad shows what's new in that version, once. **See every change** opens the full list.
- Connect an app or allow a folder from a chat on your iPhone. Needs the matching Squad for iPhone.

- **New members ask to be set up.** The first time you open a member, it tells you what it can't do yet and asks: how it should work, which folder, and the app its job needs. You answer with a button, it says what it found, and offers something to start with.
- Quote part of a message, jump to the message box with ⌘L (Ctrl L) and make the box taller in channels too.

### Changed

- Squad keeps up to 1,000 saved memories, up from 200.
- Text Squad writes into every new member no longer counts as a memory.

### Removed

- **Recipes** are gone from the app: the Inbox button, the suggestions above the message box, the list on a member's profile and in chat options, and the panel on a work record. Find ready-made members and teams in the **Marketplace**. Connected apps no longer have `list_recipes` and `run_recipe`, or saved recipes in their slash menu. A file of recipes you saved stays on your computer, unused.

### Fixed

- Dreaming almost never had anything to read. It now reads what you write in channels and groups, and messages you send from the queue with Send now.
- Members made by Chief of Staff, a leader or a connected app before 0.1.28 could have almost all their tools off without saying so. They now ask, in a new chat or above the message box.
- The card for a proposed team said its members ask before writing. They act on their own unless you change it, and the card now says so.

## [0.1.29] - 2026-12-27

### Added

- Before you save an automation that needs an app, Squad checks that the app is connected.
- Type @ and an app's name (“@gmail”) to use it. If it isn't connected, Squad offers to connect it.
- Squad asks before it sends a message with a key or password in it, and can take it out for you.
- **What's new** is in the account menu.
- Pick a time zone by city or offset (“auckland”, “+13”) when scheduling work.
- The chat list says when a member needs your OK or asked you a question.
- **Find in chat**: ⌘F (Ctrl F) finds words in the open chat or channel. The desktop app had no find.
- Click an attached image to see it large, copy it or download it. One that didn't load can be tried again.
- A long message gets a button that makes the message box taller.
- ⌘L (Ctrl L) goes to the message box, or quotes what is highlighted.
- Highlight something in a chat and choose **Quote** to ask about it.
- Highlight part of a reply and Copy takes just that part.
- Wrap long lines in a code block; Squad remembers the choice.
- **Interactive answers** keep what you ticked and typed, follow light and dark as you switch, open larger, and work in reply threads and channels as well as direct messages.
- **Folders where you chat.** The folder list in the composer now removes folders as well as adding them, and offers Documents, Desktop and Downloads by name. Onboarding offers them too. A member can have 12 folders instead of 5.
- Ask for something in **an app you haven't connected** ("check my email", "search Notion for…") and the chat offers to connect it. After you connect, the member goes on with your request. Members can ask for an app this way too.
- Sign in to **Claude Code** or **Codex** more than once, for example with a work and a personal account. Add accounts in **Settings → Agent accounts**, then choose one under **Runs with** on a member. The same engine on another account can also be a fallback for when the first reaches its limit.
- **OpenTelemetry for every agent.** In **Settings → OpenTelemetry**, send what your members do to Grafana, Datadog, Honeycomb or any other collector. Each turn is a trace with its tool calls, how long they took, tokens and errors, whichever engine ran it. It is off until you turn it on, and message text is only sent if you choose to include it.
- Start an automation from **GitHub** or **Slack**. Choose the events, such as a new issue, a failed workflow or a mention of your Slack app, and optionally a phrase they must contain. Squad checks that each call really came from GitHub or Slack.
- Turn on **Reachable from the internet** to give a webhook a public URL without running a tunnel. Calls that arrive while your computer sleeps wait up to 7 days.
- **Connected apps can do more with your squad.** From Claude, Cursor or another MCP client you can now change the engine, model and effort a member runs on, give a member a task and follow it, and see what is waiting for your approval. Approving still happens only in Squad.
- Connected apps can **correct, reassign and cancel tasks** they gave a member, waiting or under way.
- Connected apps can **save to and correct the shared library**. What they add is marked as coming from a connected app.
- Connected apps can see **which engine is near its limit** and how many tokens each member used, so work goes to a member who can finish it.
- Connected apps can **review a member's file changes** as a diff, without opening the folder.
- Connected apps can **pass files and screenshots** to a member with a message or a task.
- Connected apps can **run workflows and recipes**. Steps that need approval still wait for you.
- Connected apps can **wait for events**: a task finished, or something needs you. Before, they had to keep asking.
- Load **only some tools** in a connected app: chat, tasks or admin. An app that only chats loads less than a quarter of what it did.
- Choose **what each connected app may do**: everything, only give work, or only read; and for all members or the ones you pick. In **Settings → Access**. Apps you connected before keep the access they had.
- **Attach a member, channel or artifact** from your app's own menu, and start common requests and saved recipes from its slash menu, in apps that support MCP resources and prompts.
- **Requested changes wait in Inbox.** When a member asks to change your squad and you don't answer within 15 seconds, or it happens while you're away, the request now waits in **Inbox** for 7 days. Before, it was dropped.
- **Teach a task** by doing it once. Choose it in a chat's launch options, do the work in the browser window Squad opens, check the steps and save. The member gets a new skill it can use when you ask or on a schedule. Sign-ins, passwords and card numbers are not recorded. Needs Chrome, Edge, Brave or Chromium.
- **Rewind** a chat to before any of your messages. Your words go back in the box to change and the member forgets the rest. The whole chat stays in **History**, and **Undo** brings it back. For small folders outside Git, you can also put back the files those replies changed.

### Removed

- **Cline, Auggie CLI and Cursor** can no longer run a member. They are gone from every engine list and from members' fallbacks. If one was a member's main engine, its fallbacks answer until you choose another under **Runs with**.

### Fixed

- Find a setting now works in a narrow window.
- Name a folder with a typo and the member uses the one you meant. When a reply says it can't reach a folder, **Allow and continue** appears under it, whatever engine the member runs on.
- A member set to **Act on its own** could still say its shell and file tools were blocked, if it came from a template or a proposed team. Raising a member's level now turns its tools on. Members already affected show **Turn on** in their chat and Permissions menu.
- The models of a member's fallbacks can be changed again from the **Runs with** menu. The list used to open below the edge of the window. When an agent's models can't be read, the menu says why, such as that you need to sign in, and still takes a model ID you type.
- Waiting for a member from a connected app no longer runs into the app's own time limit, and long lists come back short enough to read.
- Hiding or muting a channel in one window, or through a member, now always shows in your other windows. It could be missed while a window was opening or reconnecting, until you reloaded it.
- Squad starts again on a Mac with its usual settings. In 0.1.28 its web service could be sent to a port Squad already used, so the window never became ready or nothing could be saved.
- After an update on a Mac, Squad opens with your own squad again, not an empty setup screen. If 0.1.28 or earlier left you on that screen, this version finds your agents, channels and chats where they were.
- An update no longer gives up when Squad needs more than 10 seconds to stop running work.
- **Sign in** under Runs with works again for Claude Code and Codex.
- **New chat** stays new. Earlier messages no longer come back when you reopen the window.
- Claude Code, Codex and other agents keep their place in a conversation when they have to start a new session, for example after you merge chats or switch accounts.

## [0.1.28] - 2026-12-23

### Added

- Members can run on **Google Antigravity**. Install Google's `agy` command, sign in once, then choose Google Antigravity under **Runs with** and pick any model your account offers. Squad uses your own `agy` and never sees your Google sign-in.
- Reply threads in direct messages work in their own copy of a Git project, so members can work side by side without overwriting each other or you. Review the changes in the thread, then **Accept** them into your folder as uncommitted edits or **Discard** them. Squad uses [Zit](https://getzit.org) when it is installed and Git worktrees otherwise. To let threads edit your folder directly, turn off **Settings → Chat → Separate copy for each thread**.
- When a thread's changes clash with yours, Accept changes nothing and offers to ask the member to resolve them.
- Squad can suggest a teammate in **Inbox** after three similar requests in 14 days. Members can also recommend someone. Edit the role before creating a member, dismiss it for 30 days or turn suggestions off in **Settings → Self-improvement**.
- Try **Sketch** for dotted paper and ink outlines, or **Blueprint** for a drafting grid. Appearance previews each skin in your current light or dark mode.
- Six more Brazilian birds are available in Flat, 3D and Clay. Search for Tiê-sangue, Tangará, Saíra-sete-cores, Topetinho-vermelho, Papagaio-verdadeiro or Pica-pau-amarelo.
- Find Competitor watch, Engineering team, Inbox follow-up, Lead research team, Marketing campaign team and SEO growth team in Marketplace. You can also add any of their 21 specialists individually.
- Nine new Marketplace members cover the remaining built-in roles. Search for Chief of Staff, Product Manager, Scrum Master, UX/UI Designer, Mobile Developer, Backend Engineer, Platform Engineer, Security Engineer or AI Engineer. Each comes with a skill you can preview.
- Add 67 engineering specialists individually or in 13 teams, from Staff through Distinguished. Try the Go services lab, Python 3 engineering lab, Code migration team or Coding agent engineering.
- **What’s new** beside Marketplace search lists the last seven days of additions, newest first. Choose Agents, Teams or a category to narrow the list.
- Add 53 new specialists and 15 teams, including the Video post-production studio, Squad setup workshop, Release acceptance desk and Household planning circle.
- Marketplace shows “New” for the first seven days after an agent or team is created. Editing a listing leaves its original date intact.
- Dictation shows a live waveform, timer, Cancel and Stop. Stop adds the transcript to your draft. Cancel keeps what you typed.
- Run `!pwd` in a channel’s first project or `!@Roster pwd` in a named project. The composer shows the folder and where the output will appear. No teammate receives the command as a task.
- Members can read recent work in the same channel across threads. They can ask for history by channel ID or a unique channel name.
- Send a screenshot, photo or file from the paired iPhone to a member or group. The phone can also show why a queue is paused and resume it.
- Settings › Access manages trusted browsers and tool access. Model Security holds a member to the engine, model and effort you chose.
- Find Sentry, Chrome DevTools, Neon, Prisma Postgres, PostHog and Microsoft Learn in the featured connector list. Add Netlify and Expo directly from the same picker and sign in with your account.
- **See your Squad on your Autohand account.** Your profile at autohand.ai, the platform page and the account menu list the members in your Squad and in your teams' Squads, with Remove from account. Members you added from the marketplace now tell your account which listing they came from, so the profile can link back to it (ADR-0332).

### Changed

- New message clears previous recipients. Enter opens a direct conversation after you select one member.
- Settings groups repeated project review messages. Expand Details to see who is affected. Local TODO and FIXME checks get a quiet status when model review is unavailable.
- Chat settings open directly on access and model choices. The folder picker shows the member’s assigned folders and lets you explicitly add another.
- Connectors and Computer Use now have matching switches and Manage actions. New Chiefs of Staff start with both preferences on. Computer Use waits for your confirmation.
- The Marketplace website now uses the same 3D bird portraits as Squad. Featured shows large portraits and a group picture for each team.
- Marketplace replaces the Templates menu. Share team and Import team still work with your own files.
- Building the desktop app or native tray now requires Rust 1.92 or later. Both use the updated GTK bindings on Linux.
- The channel picker shows member portraits, roles and project folders. It keeps the spelling of names like Tūī and Kōtare, and accepts unaccented typing. Narrow windows show the channel name above the tabs.
- Quick Chat uses Autohand Sans and follows the selected skin. Members see shared work only within their allowed conversations.
- Saved messages and thread history open from the local Squad service. Browser storage is reserved for settings, a small working copy of your roster and recovery data. See [Storage and recovery](docs/storage-and-recovery.md).
- Squad checks each Mac executable, the Share extension and the installer before publishing a release. The desktop, portable package and standalone commands have separate signing requirements.
- Programs that contact Squad locally must use the access granted to them. A member’s own tools can no longer grant themselves wider permissions. Model and folder restrictions come from the saved profile.
- Squad marketplace listings and desktop download counters share the dedicated Squad database (ADR-0333).

### Fixed

- Continuing a chat from iPhone or opening a search result keeps the requested message in view, even when the conversation takes longer to load.
- You can type in the engine list and immediately select an engine or press Escape without a focus error. Escape returns you to the picker with your previous choice intact.
- The Windows desktop build can compile the owner-key check. Mac disk images are checked for damage before they are packed, and signing waits longer for Apple’s timestamp.
- Squad can reopen after a Mac or Linux restart when another app gets the previous Squad process ID. New worker records identify the boot they came from. Squad still waits for any remaining work to stop.
- A temporary interruption while downloading the reading voice can recover without restarting the whole build.
- Resizing a channel keeps the latest reply or command result in view. If you’ve scrolled up, you can keep reading without being pulled back to the end.
- Choosing an engine immediately after opening a member waits for the default voice to save. You no longer have to retry that first choice.
- Windows can build the runtime without Unix socket support. The standalone Mac tray keeps an open menu stable during status updates.
- A review can go back to the teammate who asked for it. Mention them in the reply. The coordinator’s final answer appears after the work it summarizes, with its own time.
- Changing a member’s profile keeps its folder and permissions. A project supplied by an import becomes the working folder. The welcome message follows the current folder.
- Skills opens after a member adds a skill through Self-improvement. Existing skill records keep their names.
- Saved conversations survive a full browser cache. Quick Chat and the main window coordinate saves. If a save fails, Squad keeps the draft for recovery and warns when it exists only in the window.
- Opening a member while another window saves its details can now recover from a file being replaced during the read.
- The Mac menu stays open while its status refreshes. Install and restart handles a signed-in session.
- After a restart, a fresh phone message can run while older work awaits review. Stopped replies stay stopped. Waiting follow-ups resume, and retrying a failed delivery does not repeat completed work. Messages can wait while the local service is away. Delivery to a sleeping computer requires the updated relay service.
- A paired phone sees notes and replies from the computer. Pairing establishes its return route before showing it as connected.
- Members keep their instructions on follow-ups. Directly created members use the owner’s defaults. Imported teammates keep their restricted starting permissions.
- Project observation stays off across windows when you turn it off. Reading Git status leaves the working tree available. Stopping a reply still works after leaving its chat.
- Interactive answers can suggest text for your draft again while remaining isolated from the rest of the window.
- A stale window can’t replace a newer remote member profile. A missed approval or a stopped follow-up no longer looks like a member failed to reply.

## [0.1.27] - 2026-12-07

### Added

- **Members dream between chats.** After 15 quiet minutes (you can change the time, choose after every reply, or turn it off), or when memory is nearly full, a member reads what you typed since last time and tidies its own memory in a separate session: it adds what you said, takes out what you said is out of date, puts dates that have passed into the past tense, and moves detail into notes by topic. It only ever quotes words you typed in a direct chat in the app on this computer, never pasted text, its replies or other members, and Squad's checks refuse anything else. Messages from Telegram don't teach it, and messages from your iPhone will once Squad for iPhone is updated to say which words you typed. Each member's new Dreaming page shows what every run added (green) and took out (red); set the default for everyone in Settings › Memory. Each dream uses the member's own engine and counts towards its usage; one we measured on Claude Haiku cost about a tenth of a cent.
- **Members can talk about their dreams (off until you turn it on).** In Settings › Memory you can let two members on this computer have a short dialog after a dream: a question and an answer each way, on their own engines, at most three a day for the whole squad by default. Each dialog is three model calls on your accounts, and the page shows today's count. You choose what each member brings (its dream lines and the links between them by default); nothing they say is remembered, and a link they suggest waits for you to accept or reject. Every dialog is on the member's Dreaming page, with which engines read what. Stop sharing a line and any dialog that used it is deleted.
- **Members share their dreams.** Your other members on this computer can look up the lines a member's dreams add, marked with whose dream they came from; they can't change them, and its other memories stay private. It's on by default. Other members may use a different engine or provider, which then sees what they look up. They can look lines up only when you message them from the app on this computer, not from your iPhone, Telegram, channels, automations or anyone else's message. Squad can't stop a member repeating something it has read. Turn it off for one member on its Dreaming page or for everyone in Settings › Memory, and what was shared is withdrawn at once. Backups keep each member's notes and these choices.
- See product comparisons, research photos and interactive previews inside a member’s reply. Select products to draft a shopping list, or expand the saved run recap when you need it.

- **Pick up a chat on your iPhone, or on your Mac (Handoff).** With a member's chat or a group chat open in Squad on the Mac, Squad appears in your iPhone's app switcher; tap it and Squad for iPhone opens the same chat at the message you were reading. The other way round, Squad's icon appears at the end of the Dock and opens the chat you had on the phone. It needs both devices on the same iCloud account with Handoff on, and the phone paired with this Mac. Only which chat and which message travel between them, never what was said. If the chat belongs to another computer or the member is gone, Squad says so in one line. Not yet checked between two real devices (ADR-0327).
- **Squad on Apple Watch can reach your Mac.** With Squad for iPhone paired, its Apple Watch app shows who is waiting on you, answers Allow or Deny, answers a member's question and sends a reply, also while your iPhone is locked. The Watch can only see members, read a chat, reply and answer; everything else stays on the iPhone, and disconnecting the iPhone on your Mac disconnects the Watch. Members' questions now also appear in the phone's Inbox data (ADR-0330)
- **Squad for iPhone can show a member's running task on the Lock Screen and in the Dynamic Island**, and who is working in its widgets: your Mac now tells a paired phone what each member is doing (thinking, reading files, running tests…), the step it is on when the member reported real steps, whether it is waiting for you, and how it ended. While the phone is away your Mac keeps the Lock Screen up to date through the relay. Only states, a word from a fixed list and step counts leave your Mac for this; never a member's name or anything a member wrote. The updates through the relay start working once Squad relay has notifications set up (ADR-0329)
- **Share to Squad from any Mac app.** In Safari, Finder, Mail or any app with a Share menu, choose **Squad**, pick a member or a group chat, add a note and Send: the link, text or files arrive in that chat as one message, as they do from Squad for iPhone. Files are sent as their place on this Mac, which a member here can open. Select text, a link or files in any app and choose **Services › Send to Squad member** for the same sheet. Squad has to be open and signed in; if it isn't, the sheet says so and offers Open Squad.
- **Answer a member's permission question from your iPhone's lock screen.** When a member asks to run a command or change a file and Squad for iPhone isn't open, your phone gets a notification naming the member and the command, with Allow and Deny. The same goes for a member waiting on your answer, and for a reply you sent from the phone once it's done. What the notification says is encrypted on your Mac for your phone; Autohand's relay and Apple only carry "A member is asking for permission." Needs Reach from anywhere on, and the relay update that adds notifications (ADR-0324).
- Schedule a member's job from your iPhone: in a member's profile, Scheduled jobs lists what it does on its own. You can add one ("Every weekday at 8, summarise overnight issues"), change it, pause it, run it now or delete it. The answer arrives in that member's chat on the phone too, marked "Scheduled · <job>" (ADR-0326)
- Quick picks in the automation schedule: Weekdays at 8:00, Every day at 9:00, Mondays at 9:00, Every 2 hours. A one-day schedule now reads "Every Monday at 09:30" (ADR-0326)

- **Start Squad as a web server with `squad server`.** `squad server`, `squad server-status` and `squad server-stop` are new names for `squad serve`, `serve-status` and `serve-stop`: the bridge and web app on http://127.0.0.1:19821, without the desktop window. The guide has a section on it.
- **A leader can set a member's permissions itself.** A member with Manage the team (Chief of Staff by default) can now set another member to Ask me first, Play it safe or Act on its own, and turn its Manage the team and connectors on or off, through the new `squad_set_member_permissions` tool, the same three switches as the Permissions menu. Before, only the menu could. A member never hands out more than it has itself without asking you first.
- **Group chats hold up to 30 members**, up from 20.
- **Change a member's engine, model and reasoning effort from your iPhone.** A member's profile on the phone lists the engines this computer has (Autohand Code, Codex, Claude Code and the ACP agents), with the models and reasoning levels each one offers, and saves the choice here. If the chosen engine isn't installed or can't start, the member's fallback answers so the squad keeps running, and the phone says which one and why ("Using Autohand Code · fallback, Codex isn't installed"). A member with no fallbacks gets the automatic ones when you change its engine from the phone.
- **Your iPhone onboarding answers are linked to your Autohand account.** When Squad for iPhone pairs with this computer, it hands over the id it sent its onboarding answers with, and this computer links that id to the account you're signed in with on autohand.ai. Your answers stay optional on the phone, which says so before the first question; the computer sends autohand.ai only that id, and your sign-in never reaches the phone.
- **Publish to the Marketplace from your iPhone.** Squad for iPhone can publish a member to the Marketplace through this computer: it shows exactly what will be public, blocks anything that looks like a secret, and lists what you've published with its status, so you can unpublish from the phone too.

### Fixed

- **Selecting a member opens their chat at once, on the newest message.** Choosing a member with a long conversation showed their name over a blank page for a second or more: the chat opened wherever the last one had been scrolled to and slid all the way down to the end, too fast for the page to draw. A chat now opens already at its newest message, with nothing sliding and no "Jump to latest" flashing by. Channels and group chats open the same way.
- A scheduled job your Mac slept through now runs once when it wakes, and its answer says "ran 1 hr 10 min late". Before, a daily job asleep from Friday evening to Monday morning skipped Monday too. Times it missed while asleep are listed once in its history, never run one after another. A member removed from the Squad no longer has jobs that keep coming due: they pause (ADR-0326)

- **The Mac installers are notarized themselves, not only the app inside.** The Apple silicon and Intel DMGs were signed but never sent to Apple, so Gatekeeper called a downloaded DMG "Unnotarized Developer ID". Each release now notarizes and staples the DMG and checks it before publishing.
- **The release check for a member shaped in chat no longer fails at random.** It sometimes saved the test engine on a stale copy of the member, which the bridge ignores without an error, so the reply came from the default engine and the check looked for text that engine never wrote. No change to the app itself; the reason is in ADR-0318.
- **A leader with Manage the team creates group chats and channels without asking.** Chief of Staff's "create the Writing Room" failed with "Not applied: the person did not approve this operation", because Manage the team covered members but not group chats, channels or routines, and the question it asked you closed after 15 seconds. Manage the team now covers all of them, for leaders switched on before this change too. When a member does need your answer and you don't give it in time, it now says so instead of saying you refused.
- **Naming a member in a group chat asks that member only.** "what do you need Mara?" used to start everyone in the group thinking. A message you type that names a member, without an @, now goes to that member only, on the desktop, in a thread and from your iPhone. A first name two members share still goes to everyone; use the full name or an @.
- **Change the main engine and model from the chat header.** The engine menu under a member's name now changes the main engine, its model and its reasoning effort, the same way as its fallbacks. Each choice saves as you make it, and the menu is reachable in a narrow window too. Before, the model needed the full profile, and the engine only saved with a button at the bottom of the menu.
- **A model chosen for Autohand Code is the model that runs.** For a member with no fallbacks, the model picked as its engine's model was saved and then ignored. A change of reasoning effort now also applies to an open chat's next message.
- **Channels with a long history save again.** Squad used to send a channel's whole history, with every agent's work details, each time anything changed, and once that passed 16 MB every save failed with "request body too large" (#87). Squad now sends only what changed, a few hundred bytes for a typical change.
- **Typing stays quick in a long channel.** Each keystroke used to redraw every message in the channel with its work details, so after days of history typing could lag by seconds (#86). Typing now only redraws the message box.

### Changed

- **Squad for iPhone refreshes with far less data.** An updated phone now asks this computer only for what changed since its last refresh, on the same Wi-Fi and through the relay. A quiet refresh of a long chat was about 50 KB every three seconds and is now a few hundred bytes; a new reply is a few KB. Phones that haven't updated get the same replies as before (ADR-0320).
- **The phone's chat keeps up while Home refreshes.** A chat refresh from the phone used to wait behind Home's refresh, which on a busy computer with a large squad took several seconds; reads from the phone now run alongside each other, while messages and other changes still go one at a time. Home's refresh no longer re-checks every engine each time (at most every 30 seconds), and the phone keeps its connection between refreshes.
- **Squad does almost nothing when nothing is happening.** An open Squad window used to ask its own background service for runs, goals, queues, breaks and tasks every one to five seconds, and the service reread your sign-in file four times a second, all day, whether or not anyone was working. Now the window waits to be told that something changed, and asks at the old pace only while a member is working or a reply is arriving. With 30 members and four group chats open and left alone, the window makes about 50 requests a minute instead of about 265, the service wakes about 50 times a minute instead of about 260, and the window uses about a third of the processor time it did. Messages from your phone, routines and other windows show up as quickly as before. Its memory footprint did not grow over 40 minutes at rest. A new check fails the build if a later change makes Squad busy at rest again.
- **A member whose engine isn't installed shows who answers instead.** The chat header used to name the saved engine even when it wasn't installed on this computer; it now names the fallback that answers, as it already did while an engine was over its usage limit. A model the engine refuses now tries that engine's default model before moving to another engine.
- **Squad starts on one screen.** Opening Squad used to show three screens in a row: a dark one, a dark one laid out differently, then a light checklist. Now one screen stays from the first frame until Squad is ready, in the theme you chose in Settings even when your Mac is set otherwise. The logo and the three birds stay put and only the line under them says what Squad is doing. A problem at startup shows on that same screen, with Retry.

## [0.1.26] - 2026-11-27

### Added

- **See and delete the files a member made.** A member's Library now also lists "Made in its folders": the images, documents and code it created or changed in its work folders, recorded after each reply on any engine. Move a file it created to the Trash, or delete a file it published to its Library. Files it only edited stay yours to decide.
- **Marketplace admin can add and edit Autohand's agents.** Admin › Squad › Marketplace on autohand.ai now adds new agents (saved unpublished until you publish), edits an Autohand agent's name, face, instructions, skills, tagline, category, tags and the connectors its page shows, and publishes or unpublishes it. Draft with AI fills the form from a short brief, Suggestions proposes agents people searched for and did not find, and Stats shows the most popular agents, categories and searches.
- **Members run on your other computers, over SSH.** Settings › Computers now starts with where your members run: this computer, computers Over SSH, Cloud computers and the other computers in your account. Add a Mac or Linux computer that runs Squad by user and host, with a key from your ~/.ssh or your ssh agent; Test says in one sentence whether Squad answers there. Squad keeps an encrypted SSH connection to it, so nothing is opened to the internet, and each member's Runs on offers it in one click.
- **Cloud computers (Beta):** New cloud computer lists Hetzner Cloud, DigitalOcean, Amazon Lightsail, Fly.io and your own server, with the steps to set one up in your own account and add it over SSH. Squad doesn't create them for you yet.
- **Other computers in your account** lists the computers you've connected through the relay, by name and when each last connected.
- **Member profiles live in your Autohand account.** When you're signed in, each member's name, role, description, instructions, personality, skills, bird and voice are kept in your account and follow you to your other computers, and to your phone through either one. Edit a member on one computer and the other picks it up within half a minute. If both changed the same thing, Settings › Cloud sync shows both and lets you keep this computer's or use your account's; nothing is overwritten unseen. Members you have on another computer are listed there with Add to this computer. Folders, permissions, model settings and memories stay on each computer. Turn it off with Keep member profiles in your Autohand account. A Squad owned by a team keeps profiles with the team only after you turn it on.
- **Change a member's avatar, personality and skills from your iPhone.** In Squad for iPhone, a member's Edit Profile now also picks one of Squad's 300 birds, edits the personality and chooses skills from the ones on this computer. The change is saved here, like an edit made in this window.
- Birds notice you: hover a member's avatar in the chat header, the member tiles or the conversation list and it turns its head to follow the mouse, then settles back when you leave. Landing on it gets a chirp: two quick pecks. Nothing moves if your system is set to reduce motion.

### Changed

- **Calmer, clearer loading.** A member's reply in progress now shows its stage as softly shimmering words instead of a spinner, and channels show "is typing…" the same way. A member's task list marks each step with an empty circle, a turning ring or a green check. Saving memory settings says "Saving…" then "Saved" with a check, the update download shows a thin bar with its percentage, the connectors catalogue slides a thin bar while it loads, and History shows placeholder rows instead of "Loading…". With reduced motion on, nothing sweeps or slides.
- The phone's "From anywhere" is now **Reach from anywhere, through Squad relay by Autohand**, with the relay's address and how it's doing ("Connected · 38 ms", or when it last answered). **Use a different relay** points phones at a relay you or your team run; it must be an HTTPS address. The channel-sharing relay page is now called **Team relay**.

### Fixed

- **Squad no longer stops on "Your device's local storage is full" when your disk has space.** That screen was about Squad's own small window cache (about 5 MB), filled by chat history, not your disk. Squad now makes room by keeping history in memory for the session (the computer already keeps the real copy) and opens normally; members are kept first.
- **Your squad comes back after updating from an older Squad.** Updating from a version before 0.1.22 opened setup with no members, although your squad was still on the computer. Squad now brings it back by itself the first time you open it: members, channels, chats and memories, with members paused until you look them over. A line at the top says so, with Undo. If your Squad was already set up again, or another account signs in on the same computer, the same line offers "Bring back your earlier squad" instead, with the folders filled in. Your earlier files are never changed.

## [0.1.25] - 2026-11-26

### Added

- **Edit a member's profile from your iPhone.** Squad for iPhone shows a member's profile when you select it, and Edit changes its name, role, description and instructions here on this computer. An edit made on the phone and one made here never overwrite each other unseen: whichever arrives second is asked to look again.
- **Phones through iCloud (preview, off by default).** Squad can carry your paired iPhone's messages through your own iCloud when Wi-Fi and the relay can't reach this Mac, with no Autohand server in between. It appears as a fourth switch, Through iCloud, in Settings › Computers only in builds that include the Squad iCloud helper; current builds don't, and nothing changes for them. It needs the same Apple Account on both devices and has not yet been tried against real iCloud.

### Changed

- The pen on a member's card (click the member's name at the top of a chat) now opens its profile with Edit Profile ready. Hovering the member's face shows a pen: click the face to change the avatar.

### Fixed

- **A newer release is no longer hidden behind an older download.** If you downloaded an update and opened its installer, then a newer version came out, Squad kept saying "Installer opened" and "Open installer again" reopened the older version. Squad now says the newer version is available and downloads it, Settings › Updates and the sidebar say "Version 0.1.24 is available" while the installer is open, and "The update didn't finish" offers to download the newer version instead of retrying the old one. Copies older than this fix still need the installer from the release page once.

## [0.1.24] - 2026-11-25

### Fixed

- Install and restart works again on macOS while another app (such as Autohand Desktop) is using Squad's MCP server. Before, Squad quietly opened the installer instead of updating in place. Updating from 0.1.22 or 0.1.23 still needs those apps closed first, or the installer.

## [0.1.23] - 2026-11-24

Includes everything from 0.1.22, which was only published as canary builds.

### Added

- Every member has a Voice page in its sidebar, after Permissions, to choose and hear its voice and turn read aloud on.
- A member's card (click its avatar in the chat header) shows its reading voice with a sample to hear.
- Replies are read aloud by a natural voice made on your computer (kale-tts-1), and every member has its own voice: a woman's or man's voice that fits its name and role, chosen automatically and changeable in its profile, Edit profile or through MCP. Settings → Voice lists your squad's voices with a sample of each.
- A shield beside a member's menu opens its permissions: how it acts (Ask me first, Play it safe, Act on its own), Manage the team, Connectors and Computer Use.
- A failed reply can be retried from Execution › Runs, and Squad tries it once more on its own after ten minutes (Retry now or Don't retry).
- Manage connectors opens a side panel over the conversation instead of a separate page.
- Onboarding asks which avatar style your squad uses (Flat, 3D or Clay) right after the layout, with a large preview of the birds in each style.
- Connect your Cloudflare account: Cloudflare's official servers (the whole account API, Observability, Workers Bindings and Builds, DNS Analytics, Radar and Docs) are in Connectors, and you sign in on Cloudflare's own page.
- Email rules for each member: it labels every email Urgent, Normal or Low, and you choose for each whether it replies on its own, asks you first (Send / Don't send in the chat) or just tells you. Replies go only to the sender, once per email, from the member's address.
- Change a member's email address once, with a live check that the new name is free.
- New message has a "To:" field like Slack's: type a name or #channel and pick from a list with faces and presence.
- Each member has quick settings in the Execution panel's new Permissions tab, and at the top of their Permissions page: Manage the team (let them create members and change any member's setup), their email address, connectors and Computer Use.
- A member's Connectors page lists the connectors Squad supports with Connect, which opens the install for that one.
- "Try asking" suggestions now come from what the member can do: work that stopped, recent work to follow up (the whole squad's for Chief of Staff), and your connected mail, calendar, GitHub and others. They change from day to day.
- Squad for iPhone can show an Inbox (decisions waiting on you, answered right there, and replies that stopped) and send Give feedback, Report a bug and automatic problem reports through Squad on your computer, labelled as from the phone.
- Members can have their own email address, such as `thiago@code.autohandai.com`, for accounts signed in with an @autohand.ai email. When Chief of Staff creates a member it asks whether that member should get one. Email sent there arrives in the member's chat as a short summary, through a "When an email arrives" automation you can pause or edit in Automations. The address shows on the member's profile card.
- In a chat with a member, type /delete or press ⌘⇧⌫ (Ctrl+Shift+Backspace on Windows and Linux) to remove them; Squad asks first.
- Autohand Voice: the mic in every composer, Quick Chat included, now records and turns your words into text on this Mac with Parakeet, without sending audio anywhere. The first time, it downloads the voice model once.
- Agents can report a bug or send feedback to Autohand themselves when something in Squad breaks while they work (labelled with who sent it, never with a screenshot or your email, at most five an hour), and tell you they did.
- The marketplace on Squad for iPhone: your phone browses agents and teams through this computer. When you add one on your phone, Squad here opens it for you to review and add, and your phone shows the outcome. Turn off Settings › Computers › "Confirm phone adds on this computer" to let phone adds go straight in.
- **Start an automation from a webhook.** Choose "When a webhook is called" and Squad gives the automation a private URL with a copyable example. Each call starts one run (never two at once, up to 10 a minute), and you can make a new URL or turn it off at any time. The URL is on your computer; to call it from the internet, use the tunnel you already run.
- **New automation and Run now in the Execution panel.** The Automations tab lists each automation with when it runs next and how its last run went, Run now (which then shows the run in Runs) and a New automation button, also on the empty tab. Click a name to edit it.
- **Agents can manage automations through Squad's MCP server.** They can list, create, change, run and delete them, make and rotate webhook URLs, and write the schedule in plain words ("every weekday at 9am"), which Squad reads in your own timezone. Ask a member "remind me every day at 9am to stretch" and it saves the reminder and tells you when it will next run.
- **A dot on the Squad menu-bar icon when something needs you.** While a member is waiting on a question or an approval, the Squad icon shows a small dot; it goes when you answer. With Agent avatars, the member who is waiting gets the dot on their own icon too. On by default; turn it off in Settings › Quick Chat › Show when something needs you.
- **The menu bar works with VoiceOver.** The Squad icon says its name and how many things need you, every row reads as a plain sentence (with the whole question or task, even where the menu cuts it short) and says what choosing it does, and VoiceOver announces a new question or approval as it arrives. With Agent avatars, pressing a member's icon in VoiceOver opens their Quick Chat, as a click does.
- **Marketplace: add a whole team.** Teams like Code review desk, Hiring loop or Month-end close team arrive with all their members, their skills and their shared channel in one Add, through the same import as Import team: every member starts on the Ask level with skills off, and no routines or connectors come with it. `squad://app/v1/team-template?id=…` links open a team the way agent links open an agent.
- **Marketplace: a better first screen.** Explore now opens on Featured (chosen and ordered by Autohand), Teams, and a section for each category with its first agents and View all. Search, a category or Teams still gives the full list. Loading shows the layout instead of a "Loading…" line.
- **150 more agents from the Autohand Squad team**, 13 to 18 per category (350 in all), each with new skills: drafting first-touch outreach for a rep to send, scoring sales calls against a rubric, answer-engine content briefs, SaaS renewal and subscription negotiation prep, meeting recaps into a deck outline, annotated critiques of a screenshot, clickable prototypes from a spec, competitor change watching, stress-testing an idea before you commit, video direction for a product or personal channel, and many more. 21 ready-made teams are built from them.
- Squad counts marketplace installs (anonymously, once per network per day) and records them in its product analytics when analytics are allowed, so Autohand can see which agents and teams people actually add, including installs that started from an Add to Squad button on autohand.ai. No names, instructions or search text are sent, and nothing is sent under Do Not Track or Global Privacy Control.
- **Squad for iPhone sees your group chats.** Groups you create on the Mac appear in the phone's Recent chats with their members, newest activity first, and you can read and post in them from the phone. Who answers follows the group's own rule, and @mentions pick members, just as on the Mac.
- **Decisions under a reply reach the phone.** A member's team proposal, a permission question and a proposed automation show on the iPhone with the same buttons. Allow and Create routine take effect at once; Create team is carried out by Squad on your Mac, and the phone says it is waiting until it is done. Folder access and schedule offers are still answered on the Mac.
- A member's uploaded picture now shows on the iPhone too, not just their bird.
- **300 birds** to choose from for your squad, from around the world, all in the same drawn style as the kiwi: owls, parrots, penguins, kingfishers, hummingbirds, ducks and many more. The New Zealand birds are still the ones new members get first.
- **Change a member's avatar from where you see them.** Click the face on their profile card, use Change avatar in the chat header's profile card, or pick **Change avatar…** from any member menu. Search the birds by name ("owl", "penguin", "tui"), use the arrow keys, and Save: the new face shows everywhere at once, including the menu bar, and stays after Squad restarts.
- **Members can change their own avatar.** Ask one to "pick an owl for yourself" and it can choose any of the 300 birds through Squad's team tools; the change shows everywhere without a reload, with a line under the reply saying what it chose. You can turn this off per member in Permissions (squad_set_avatar).
- **Continue with Apple** on the sign-in screen. Squad asks autohand.ai to go straight to Sign in with Apple; until the website honours that, the autohand.ai page still gets you there: Sign In to Continue, then Continue with Apple.
- Install and restart now shows an **Updating Squad** screen while Squad gets ready, installs and reopens, with a few of the squad's birds waiting on a perch. It says what the install stops and what it keeps, and if the install doesn't finish it offers Try again, Back to Squad and Download the latest version.
- Settings › Connectors has a catalogue from the official MCP Registry, with brand marks: Composio, GitHub, Linear, Notion, Figma, Stripe, Vercel, Supabase, Cloudflare, Atlassian, Context7 and Playwright first, and search across the whole registry. Pick one and press Add: Squad installs it, opens the service's sign-in in your browser when it asks for one, checks its tools and turns it on. No commands to type.
- Gmail, Google Drive and Google Calendar connectors. Use Squad's own connector with your Google OAuth client (search and read mail, write drafts and send; search and read Drive files; see and add calendar events), or go through Composio with no setup.
- Custom connector: any MCP server by its address (Squad works out whether it speaks Streamable HTTP or the older SSE, and whether it needs a sign-in), by the command that starts it, or by pasting the "mcpServers" config from its instructions. Check before you add it.
- Each connector shows one plain status and the one thing that fixes it: Sign in, Test again, Edit, How to install (when Node.js, uv or Docker is missing), or Update to a newer version. Show tools lists what members get.
- **Marketplace.** Squad › ⋯ › Marketplace… (in Minified, More › Marketplace…; anywhere, ⌘K › Marketplace) lists agents published by people and teams, starting with 200 from the Autohand Squad team across Engineering, Product, Design, Marketing, Sales, Support, Operations, Finance, Recruiting & People and Personal. Search by agent or creator, read an agent's instructions and skills, and Add to squad. Each one says who made it and when it was added, and whether it is already in your squad or has an update. A new member arrives on the Ask level with its skills switched off. Adding one you already have offers Update or Add another.
- **Publish to marketplace…** in a member's menu shares it as yourself or, if you own or administer an Autohand team, as that team. You choose its tagline, category and which skills go; its memory stays private unless you switch it on and read it first. Anything that looks like a key or password blocks publishing and says where it is. Publish again to release a new version, or unpublish it from Marketplace › Published.
- **Add to Squad links.** `squad://app/v1/agent-template?id=…` opens that agent in Squad, including when Squad was closed. A link never adds anything by itself, and a link whose checksum does not match the agent is refused.
- **Grok Bot templates.** Paste a Grok Bot link (x.ai/bot/…) into Marketplace › From a link to start a member from it. Grok shows a bot's name and description publicly but not its instructions, so the member starts from the description; paste the bot's instructions if you have them. The source and creator stay in its instructions.
- Settings › Appearance › Avatars: draw every member's bird Flat (the default), in 3D as a soft glossy toy, or in matte Clay. Same bird and same face in every skin and theme; only the material changes.
- Sixteen more birds in the same drawn style: from Brazil the tucano, arara-azul, bem-te-vi, sabiá, beija-flor, quero-quero, harpia and joão-de-barro; from the United States the bald eagle, cardinal, blue jay, robin, roadrunner, puffin, flamingo and chickadee. Pick them in Edit Profile. New Zealand birds stay the default.
- Settings › Chat › **Reply in threads**, off by default. Off, members' replies in groups and channels appear in order in the conversation; on, they gather under the message they answer, as before.
- The Local menu at the top of the sidebar now lists your paired phones, each with whether it is reaching this computer right now and when it was paired, and lets you unpair one (Unpair, then Confirm).
- Every Squad member is now one of ten New Zealand birds, led by the kiwi, drawn as a simple 2D cartoon face: one soft shape and two eye marks, with a hint of the bird (the kiwi's long beak, the tūī's white tufts, the kea's orange flash). The face is the same in every skin and in light and dark; only the tile behind it follows your skin. The menu bar, Quick Chat and the iPhone show the same faces, and they lead the picture picker in Edit Profile. New members get a bird nobody on the team has yet, unless their role already has one.
- See which phones are paired and whether each one is reaching your computer right now, on Wi-Fi or from anywhere, in the pairing window and in Settings › Computers. Disconnect an old one right there.
- Choose a layout: **Full** (everything in the sidebar, as before) or **Minified**, a calm, chat-first Squad. Minified puts your pinned teammates up top as large portraits, then one list of conversations with previews, and shows replies as bubbles. Squad, Memory, new channels and new members are under More (…) and ⌘K. It works with every skin, in light and dark. Pick it during onboarding or any time in Settings › Appearance.
- Onboarding has a new step, Choose your layout, right after work folders, with a small preview of each layout. Your choice is saved straight away.
- Pair your iPhone from anywhere: the Local menu at the top of the sidebar now has Pair iPhone…, which shows the QR code and six-digit approval in a window.
- Onboarding now asks how Squad shows in your menu bar on the Mac: pick One Squad icon or Agent avatars while a small preview shows the menu bar and Quick Chat opening from it. Your choice is saved straight to Settings › Quick Chat.
- Onboarding now invites you to pair your iPhone: show the pairing code, match the six digits and approve, all in the same step. Not now is remembered, and you can pair later in Settings › Computers.
- Choose a member’s fallbacks right where you choose its engine: the engine menu in the chat header lists them in order, each with its own engine, model and reasoning effort picked from what that engine offers, with Switch back and Add. The same engine can’t be added twice, and the main engine isn’t offered as its own fallback.
- Squad MCP 2.4 adds workspace replacement through both connections, so the app, CLI and other clients can change an existing member’s primary and additional work folders together.
- Reach your Squad agents from an approved iPhone away from home through an encrypted relay. Enable “Reach from anywhere” in Computers settings, scan the code and approve the matching six digits. Your computer keeps message keys and needs to stay awake with Squad running.
- Your phone now works at home and away without pairing again. Computers settings lets Same Wi-Fi and From anywhere (Autohand’s relay) run at the same time, alongside your own tunnel. A phone paired on one of them learns the others from your computer and switches by itself: the same network when it can, the relay everywhere else.
- Settings → Computers pairs the native iPhone/iPad companion using a private QR code and matching-code approval. Phones can chat with saved agents, follow canonical task progress and delegate through the same task operation as Squad MCP. Choose the local network, Autohand’s relay or your own secure tunnel; push delivery and VM provisioning remain in progress.
- Paired phones discover supported commands and the computer's version. Messages and tasks retain retry receipts across restarts, and each phone can be revoked individually.
- A per-member “Use the computer” switch in Model settings and Permissions. Turning it on asks for native confirmation; turning it off revokes access and removes Computer Use instructions and tools from later work. Operator MCP clients can read the saved scope and revoke it.
- Right-click and ellipsis actions to rename or delete channels and groups, choose all posts or mentions, or mute and hide a conversation. Hidden channels can be shown again; Settings provides defaults and individual overrides.
- Squad operator MCP tools can read and change notification preferences, explicitly delete a channel, and read or revoke a member's Computer Use. The tool contract is now 2.3.0; reconnect clients to load the new tools.
- Channel creation now opens directly in the main view with a name field, current-member avatar selection, visibility and auto mode. Deleting a channel returns to that same creation screen.
- Private group chats with their own Direct Messages rows. Create one from the inline recipient chooser, delete it, or convert it into a public/private channel while keeping its members and messages. The app and both Squad MCP connections share these operations.
- Direct Messages → + now lets you search existing members, choose multiple recipients, or explicitly name and describe a new member before opening their chat. Opening the chooser creates nothing; new members receive connected harness defaults and fallbacks without an artificial greeting.
- New members automatically receive connected fallback engines with their default models and reasoning settings. MCP creation chooses a ready primary when none is specified; Model settings lets you change or remove the saved fallback chain.
- Agents and connected MCP clients can create saved Squad members and configure their profiles, responsibilities, skill packages, profile memories and routines. Managed tools use the member’s saved permissions and the selected owner.
- User and Autohand team ownership for Squad data, with account switching isolated from previously saved agents and memories.
- Portable JSON and YAML backups for agents, memories, conversations, skills, routines and managed files, with checksums and explicit recovery into a selected owner.
- Settings → Backups previews verified imports into the selected personal or team Squad. Imported agents and routines stay paused; earlier data is preserved separately and interrupted operations recover to a Restart Squad screen.
- Save retained cloud snapshots for the selected owner, download or preview them for restore, and resolve newer cloud versions explicitly. Read-only teams can download snapshots; account changes cancel in-flight cloud requests.
- Recover older unowned agents from explicitly chosen local folders or old browser data in Settings → Backups or Squad MCP. Preview first, keep original data, and confirm the destination before importing; different browser and saved conversations are both preserved.
- Assign work to another agent with Squad MCP: tasks show who sent them and wait in the recipient's queue until they are free.
- Manage saved chats and reply threads together in History. Merge selected conversations into a new chat while keeping the originals, attachments and work details.
- Chats without a selected project offer `~/Documents/autohand-desktop/` and ask before creating it, keeping the draft while a folder is chosen.
- Configure Quick Chat from Settings: keep one Squad menu-bar icon, show individual available-agent avatars, choose Apple glass or Solid, hide usage limits, or disable Quick Chat while agents keep working. Apple Liquid Glass is used on macOS 26+, with native translucency on earlier versions.
- See connected Claude Code and Codex usage windows, model-specific limits and reset times in Quick Chat and the native menu.
- Manage Squad agents from MCP: rename them, edit personality and instructions, grant extra project folders, set abilities, and select skills.
- Create private group chats, edit channel membership and settings, send to selected agents, and read replies even after the MCP client disconnects.
- Preview, create, edit, pause, resume and manually run agent routines with explicit timezones.
- Send direct messages to Squad agents from Autohand Code, follow delivery receipts, and read their conversations without interrupting current work. The external Squad MCP also exposes published artifacts and the knowledge library.

### Fixed

- Squad for iPhone draws members in the avatar style you picked on the computer.
- A reply where the engine only described steps without doing them is now shown as failed, so it can be retried.
- A member set to ask before acting (restricted) with fallback engines can read files, search its tools and fetch pages again; it used to run in a dry-run mode that refused every read.
- Quick Chat and the menu-bar portraits now use the avatar style you picked (Flat, 3D or Clay), and Quick Chat follows a change straight away.
- Quick Chat closes itself 2 seconds after you click somewhere else.
- The avatar style you choose is now saved under its own name; before, it was stored under an empty key that other settings could overwrite.
- A member's Connectors page no longer says "every member can use them": it shows whether that member may use connectors, with a switch to let it, and each connector's address.
- A member now remembers what its own automations posted in your chat: after an email summary or a scheduled result, "reply" or "do that" refers to it instead of being answered as a new conversation.
- Dictation works again: pressing the mic and then Stop puts your words in the message instead of saying "Dictation is not listening."
- The marketplace no longer tells you to check your connection when it simply isn't open yet.
- Inbox's first tab is called Needs you again.
- Asking the Chief of Staff to create a member with long instructions no longer fails with "longer than 1200 characters". The first part is saved as the member's instructions and the rest as labelled memories, in order, and the Chief of Staff tells you it did that.
- Downloaded builds now send Squad's product usage events (ADR-0067) like local builds do; they shipped with analytics switched off because the release didn't carry the PostHog settings. The same rules apply: no prompts, files or names, and Do Not Track is honoured.
- **Webhook automations now actually run.** The Webhook trigger used to show an address that nothing answered. A webhook automation now gets its own private URL on this computer: anything that POSTs JSON to it starts the member, with the body as context.
- Quitting Squad no longer takes ten seconds and force-stops it when a folder such as Desktop is waiting on a macOS permission prompt or on iCloud Drive. Squad also no longer looks inside Desktop, Documents and Downloads when it lists your projects; add a project kept there with Add folder.
- **Downloaded builds can sign in to Gmail, Google Drive, Google Calendar and GitHub with Squad's own sign-in apps.** Releases now carry them, so once Autohand has set them up these connectors no longer say sign-in is "not set up". A Google client you saved in Settings still wins.
- **One macOS permission for Autohand Computer Use, whichever copy runs.** The copy inside the macOS download archive (.tar.gz) was signed differently from the one Autohand Code installs, so macOS treated them as two apps and the permission you gave one did not count for the other. Every copy Squad releases is now signed by Autohand, like the CLI's and Autohand Desktop's, and each release checks it before publishing.
- A member whose name has an "&" (such as "R&D Scout") lost it in the menu-bar menu and showed as "RD Scout".
- The menu bar's needs-you row no longer blinks off for a refresh when the bridge is slow to answer.
- In Quick Chat you can move through the members with the arrow keys again. Since Quick Chat started opening ready to type, each arrow press sent the cursor to the message box after one step.
- Your signed-in photo is back in the account footer and menu. Since Squads became owned by your account it had been replaced by your initials for everyone.
- Opening an Add to Squad link while Squad starts up now opens that agent, instead of losing the link; and a marketplace that can't be reached no longer makes Squad reload over and over.
- **Computer Use said "Not allowed" while System Settings showed Autohand Computer Use switched on.** macOS had kept the permission for an older build of Autohand Computer Use and ignored it for the one installed now. The Permissions page now says so when it can tell, and **Reset macOS permission** clears that old permission and asks macOS again, so you allow it once for the current app. It no longer says you have already granted it when you have not.
- A picture chosen for a member in Edit Profile went back to the member's default bird the next time Squad opened. The chosen bird now stays.
- The start-up and sign-in screens follow your light theme: the light start-up screen no longer shows the dark mark, and sign-in no longer opens dark right after a light start-up screen.
- A connector that crashes mid-conversation restarts by itself and the member carries on; a sign-in that expires is renewed instead of failing; a server that forgets the session gets a new one.
- Removing a connector, signing out of it or changing its address now also signs Squad out at the service.
- A member's bird no longer shows as an empty grey square in the member profile sidebar, and faces fill their circle everywhere else.
- Squad remembers when each paired phone was last seen across restarts and updates, instead of showing "Not seen since Squad started" while your phone is connected.
- In the Minified layout the chat header is back on the left, as it was before: the member's portrait at the left edge, the status line under the name, and the actions on the right.
- Members saved without a picture, such as ones made before the bird cast, now show their bird instead of a letter.
- A brief outage of the Autohand account service no longer throws you out of a team Squad. Squad keeps your team open for up to two minutes while it can't check your access, and if it does have to stop, it tries again by itself instead of waiting for Retry.
- A read-only team page now has an Open Personal Squad button, so you can get back to your own Squad in one click.
- Old Squads with a long history (a saved conversations file over 8 MB) can be recovered and restored again; the recovery used to refuse them.
- A member’s profile › Harness page now shows their fallbacks too, and no longer says nothing falls back.
- Quick Chat opens ready to type: the cursor is already in the message box.
- Quick Chat’s usage is now one quiet line naming the tightest limit, such as “Codex at its limit · resets in 6d 17h”; open it to see every limit.
- While a fallback is answering, the chat header now says so, for example “Claude Code · fallback” with its model, instead of naming the engine that ran out.
- New members get better automatic fallbacks: one per company, never another engine from the same company as the main one, and each with a real model chosen.
- Clicking a member in the Squad list opens your chat with them straight away; their profile is still in the … menu.
- Esc leaves Settings and returns you to where you were, even after clicking an empty part of the page.
- Quick Chat and the menu bar keep showing the last Claude Code or Codex limits they read, marked “Last reported”, when one check is slow, instead of saying usage is unavailable.
- The Squad logo appears beside the app name while verifying, loading or recovering your Squad, in both light and dark mode.
- Intel Mac release dry runs now allow up to sixty minutes, matching the release workflow instead of cancelling after thirty-five minutes.
- Windows release tests find their built process helper when Cargo uses a deeper test-output directory, avoiding a false release failure.
- Quick Chat loads its members, portraits and harness limits when Squad opens directly on a Settings or conversation page.
- The personal/team Squad switcher no longer runs across the top of the window under the window controls. It sits quietly in the sidebar beside the workspace switcher, and only appears when you belong to a team as well.
- Updated the native app and runtime’s TLS dependencies to patched releases, including the runtime’s QUIC transport.
- Pinned and hidden members keep your choices after reopening Squad, while removed members stay removed.
- The first Chief of Staff now receives connected fallback engines, and a CLI monthly-quota notice triggers failover instead of appearing as a completed answer.
- Run the setup guide now lets you review an existing member and replace missing work folders. It reuses your saved squad and keeps explicit consent before creating the default Documents folder.
- An older window can no longer restore a previous primary work folder after another client changes it.
- Double-clicking the empty desktop titlebar once again enlarges and restores the window. On macOS it follows your Fill, Zoom, Minimize or No Action choice; controls in the titlebar keep their normal actions.
- Group-chat browser checks wait for the saved name to appear and the save acknowledgement to finish, avoiding a false failure on slower connections.
- macOS release checks now verify the bundled CLI directly from a fresh home, so a signed-out computer's private runtime response no longer causes a false failure. Windows release tests build their required process helper first.
- Windows cleanup recognizes a valid receipt written while the operating-system status check was running, while still refusing replacement without matching proof.
- Artifact release checks verify that the preview receives pointer input before clicking, and use real taps on touch layouts. Slow browser runs no longer mistake a delivered automation command for an interactive preview.
- Windows process-cleanup checks wait for the durable cleanup receipt before starting a replacement, avoiding a timing-dependent false failure.
- Channel notifications notice a new saved post even when it arrives just as the previous scan finishes.
- Computer Use grants in a team Squad stay with the signed-in person who confirmed them. Earlier team grants without a recorded person remain off until confirmed again; the old files are preserved.
- Channel mentions notify the person only when a saved reply actually addresses them; mentioning another agent no longer creates a personal mention alert. Failed preference saves retain the earlier settings and can be retried.
- Portable backup restore keeps private groups and converted channels in the right place, with their conversation history and membership intact.
- Older app snapshots cannot silently remove a new group or reverse its conversion into a channel. Deleted groups remain deleted after refresh and restart.
- Retrying member creation after a lost save response keeps the saved model and fallback choices, including removed fallbacks, without preparing the teammate again.
- MCP teammate messages retain a delivery reference after a fast reply or delivery error, so callers can inspect the saved result.
- A full local cache now shows an actionable startup error and Retry instead of leaving Squad on Loading. Saved conversations remain unchanged.
- Asking a teammate with `squad_message` and `wait_seconds: 60` now sends the message instead of failing validation. Waits stay within the harness deadline and late replies remain available.
- Hosted sign-in and team access checks reach Autohand's identity service when both services run on Cloudflare Workers.
- Squad stops retrying undeployed device, feature-flag, heartbeat and telemetry endpoints every minute. Local diagnostics distinguish unsupported services from authentication errors or outages; disabled telemetry no longer produces failure logs.
- Reopening an agent keeps the current chat's start point instead of bringing earlier conversations back into it.
- Reset from Settings now reaches the owned-data transaction and waits for its completion before reopening Squad. Earlier data remains available for recovery.
- Windows account changes and data recovery supervise the whole worker process tree, including detached children, before admitting another Squad.
- Account changes wait for the old agents and native work to finish saving. A surviving background process blocks data recovery instead of being mistaken for an idle Squad.
- Native work left by a previous service no longer appears as currently running after confirmed cleanup. Unverifiable older runs remain marked unknown, with their original history preserved.
- Combined live updates leave browser connections available for saving and backing up data when another Squad window is open.
- Outside-session hooks connect through the owned broker and record only for the account, Squad and dataset where they were enabled. Settings can explicitly update hooks from an earlier setup.
- Launching an updated Squad explains when an older bridge must be closed first, preserving its running work instead of reusing its unowned data service.
- Team proposals show Create team in channel replies and their threads. Saved decisions survive reopening, and older completed replies recover their roster from the original saved run.
- Failed team creation keeps the proposal available to retry. Consecutive clicks submit one creation, and recovered replies retain a newer save timestamp even when their run finished earlier.
- Repeated text exports with long or multilingual names keep valid filenames and show a successful save instead of reporting a false failure.
- Desktop conversation exports now save Markdown and JSON, and channel exports save Markdown, in Downloads. Earlier files are preserved and the app shows the saved filenames or any failure instead of doing nothing.
- Connect to Squad from Autohand Desktop and other MCP clients when launched outside a source checkout. The installed command now locates its bundled `runtime` directory on macOS and Windows.
- macOS app updates build with one native tray implementation, avoiding the duplicate Objective-C class that blocked newer Squad installers.
- Deleting a task wins over edits or completion already in flight. Merged conversations reopen with large saved work details and include your earlier questions in the next reply's context.
- Pull requests produce the required Dependabot check through GitHub dependency review.
- Stopping or restarting one Squad instance preserves other running instances and their agents.
- Desktop builds using a shared Cargo directory package the freshly built runtime instead of stale sidecars from a different directory.
- Waiting for a queued message through MCP reports a timeout when the final queue check exhausts its deadline, preserving the message receipt for another wait.
- Available bots keep their menu-bar avatars while waiting for work. Paused and offline bots stay out of the menu bar, and older desktop shells report when saved settings need an updated app.
- Applying Quick Chat's native glass material avoids a WebKit callback deadlock.
- Long replies, code and tables stay readable inside Quick Chat. Its macOS panel now uses native material, system typography and a compact toolbar.
- Existing memory indexes retain the same checksums after the dependency update.

### Changed

- The member card's actions are two icons in its top-right corner, a pen to change the avatar and an eye to view the profile, instead of two large buttons.
- The read-aloud speaker on each reply is always visible instead of appearing only on hover.
- The start screen matches the app: the mark with a gentle liquid ripple and three birds landing on their perch, instead of a list of start-up steps.
- ElevenLabs is no longer used for read aloud, and a saved ElevenLabs key is deleted: each member now has its own voice, made on your computer.
- Every member's bird has a new face: 300 flat mascots in one geometric style, in the app, the menu bar, the bird picker and the website marketplace.
- The 3D and Clay avatar styles now show a painted picture for every one of the 300 birds.
- A member's Messaging page is now Communications, right after Home and followed by Permissions. It holds the direct conversation and, on autohand.ai accounts, the member's email address.
- On accounts signed in with @autohand.ai, every member now gets an email address from its name automatically, and you can change the name before @code.autohandai.com in its Permissions. Other accounts see nothing about email.
- Chief of Staff starts with Manage the team on; you can turn it off.
- "Needs you" is gone everywhere: the menu-bar menu says "Open Inbox" and "3 things in your Inbox", and the Inbox page leads with "Waiting on you".
- New member and New team say that marketplace agents and teams show there once the marketplace opens, instead of leaving an empty space.
- The Marketplace is a page now, like Inbox but wider, instead of a window over the app. Links and the menu open it there.
- New Squad member and New message › New member suggest agents from the marketplace that fit what you type, and New team suggests ready-made teams, plus your own templates and team files.
- The send button is a filled circle with an arrow, matching the stop button; the mic sits right next to it, and dictation uses Autohand Voice.
- Agents and teams you import never mention where they were imported from.
- Recipes now come from your own work: Squad suggests a request you keep making to the same member, and the Chief of Staff saves the ones worth keeping. The list is Saved, Spotted in your work, then the old starters; the Inbox button is called Recipes.
- Quick Chat's message box now looks and works like the main window's, with the same round send button.
- On Macs with Liquid Glass (macOS 26 and later), the sidebar sits on Liquid Glass. Turn it off in Settings › Appearance › Liquid Glass sidebar.
- Needs you is now called Inbox everywhere: the sidebar, the page, search, Settings and the View menu.
- The account menu starts with Inbox, Marketplace and Connectors, then About, then Report a bug and Give feedback.
- **The New automation window reads like a note, not a form.** Describe what should happen and when; the member drafts it and it reads back in sentences (when, who, where, what it does), with the next run. Edit details turns those same lines into fields, and "set it up yourself" starts from them empty. No more asterisks, grey boxes or trigger cards.
- Birds are no longer grouped by country in the picture picker; it is one grid of birds you can search by name.
- A new sign-in screen: the Squad mark and name, one line, a perch of the squad's birds that land, glance and hop (and pass a hop along while your browser is open), Continue with Autohand account or Continue with Apple, and the terms at the foot. The terminal hint is gone: signing in to Squad also signs in the Autohand CLI it comes with.
- Settings › Updates shows the download on the perch: the kiwi walks along it to the other birds as the real percentage climbs, and the page says your squad keeps working while it downloads.
- The start-up screen shows three birds on a perch while Squad loads; the mark no longer pulses.
- The README is rewritten for newcomers: what Squad is, who it is for, how to install it and how to build it, with fresh screenshots of today's app in light and dark. The detail it used to carry moved to `docs/guide.md` (using Squad) and `docs/development.md` (building and internals).
- Keys, tokens and sign-ins for connectors are sealed on this computer, with the key in the system keychain where there is one, and are never written into a member's files any more; members start connectors through Squad, which hands over the secrets at launch. Connectors saved before this are sealed the first time Squad reads them.
- A connector that passes its check is switched on when you add it; one that fails stays off until you fix it.
- Birds are now the only built-in avatars. The role portraits, riso prints and skin portraits are gone; a member that had one shows its bird. Pictures you uploaded stay. The member card no longer frames the face in lilac.
- Team Squads are now turned on per person by Autohand. Until they are on for your account, Squad opens your Personal Squad, Settings › Squads lists only that, and the account menu has no Switch Squad…. If you were in a team Squad when they are turned off, Squad moves you to your Personal Squad; your team's data stays where it is and your team choice comes back when they are on again. When they are turned on, your teams appear in Settings › Squads without restarting.
- Switching between your personal Squad and a team Squad now happens in Settings › Squads, which lists every Squad you belong to, marks the current one and says what switching does. The “Personal Squad ⌄” menu is gone from the sidebar. If you belong to more than one Squad, the account menu names the one you are in and offers Switch Squad….
- The Setup guide is now called Onboarding, in Settings and on its own screen, and Run onboarding again walks through every step with quiet progress (Step 2 of 3) and Back. Saving work folders moves on to the next step instead of leaving onboarding.
- The menu-bar menu now shows your squad first: a header with one small hexagon per member, anything waiting on you (a question or an approval, which opens that chat), and up to five members with their portrait and what they are doing ("Noah · Working on checkout tests", "On Codex until Claude Code resets 4:10 pm"). Click a member to open Quick Chat with them. One headroom line says the limit that matters most in words ("Claude Code low · 12% left, resets Fri 9:00 am"); its submenu lists each engine with the members it powers. Account, services and help moved into short submenus. The coloured usage bars and provider marks are gone.
- Turning on “From anywhere” no longer turns off the local network connection, so a phone paired on your Wi-Fi keeps working. Existing settings upgrade automatically: a computer that used the local network or the relay now keeps both on; a computer set up with your own tunnel stays as it was.
- Fallbacks now read like Codync's: the Model page says which engine is answering ("Using Codex while Claude Code has reached its usage limit") with Switch back, rows are compact with an In use badge and a … menu, and changes save as you make them. Squad for iPhone shows the same line in that member's chat.
- The bundled Autohand Code CLI is updated to 0.9.11.
- Grut is now a skin like the others: cool greys, a blue accent and blob faces. Its conversation list and message bubbles became the Minified layout, which works with every skin. If you were using Grut, Squad switches you to Minified once so nothing you chose disappears; pick Full in Settings › Appearance to go back.
- The account menu now starts with Inbox, Settings, About, and Licenses and agreements. Analytics lives beside Memory in Settings, with Back returning to your conversation and unsent draft.
- Phone connections keep their computer identity and delivery receipts after a restart. Disconnecting a phone locally also removes its relay access when the computer reconnects.
- Transient engine failures can retry up to ten times before failover; usage limits and overload switch immediately. Permission waits, uncertain tool actions and Stop still prevent automatic switching.
- Portable Squad archives need Node 22.13 LTS or 24+ for safe local data locking. Desktop installers continue to bundle their runtime.
- Reset applies to the selected Squad’s data and keeps its earlier dataset. Completion follows a durable operation receipt instead of waiting for a different process ID.
- Desktop backup downloads open in your browser, keeping Squad open while you save the verified file.
- Update native tray and windowing support and synchronize the desktop build dependencies. Building the native app now requires Rust 1.90 or newer.
- Task actions are visible on touch and keyboard. Delete any plan or launched/handoff task, including completed work, with a confirmation; deleting a running task leaves unrelated work alone.
- Removed Canvas from agent chats and search. Deliverables use the member's Library; existing canvas files remain available for recovery.
- Updated the runtime dependency used to verify downloads and saved memory.

## [0.1.21] - 2026-11-04

### Added

- Autohand Squad’s built-in MCP connection appears in Connectors with its available tools.
- Each member has a Library for saved reports, HTML pages, documents, images and datasets. Open artifacts from chat, preview interactive HTML in Squad, download the original file, and find the same work in the knowledge base.

### Fixed

- macOS release signing includes the bundled Autohand CLI and secure timestamps for Computer Use, so Apple's notarization check can validate every nested executable.
- Reset Squad shows progress, restores its local service reliably and waits for you to choose Restart Squad. Quit and window close are blocked during confirmation and reset; dated backups and your Autohand Code sign-in are kept.
- Release checks separate Node startup from child reaping and retry interrupted pinned component downloads. Cold Intel runtime builds have a 60-minute budget; other targets keep their existing limits.

## [0.1.20] - 2026-11-04

This tag was not published: Intel runtime checks failed and a subsequent cold build exceeded its job limit. Its product changes first reach stable downloads in 0.1.21.

## [0.1.19] - 2026-11-04

This tag was not published: Apple rejected nested executable signatures. These changes first reach stable downloads in 0.1.21.

### Changed

- Public macOS releases require Developer ID signing, Apple notarization, a stapled ticket and Gatekeeper acceptance before publication.

### Fixed

- Reset Squad shows progress and waits for you to choose Restart Squad when finished. Quit and window close are blocked while confirming or resetting; Cancel is available before reset starts.
- Reset reliably brings its local service back, keeps dated backups and your Autohand Code sign-in, and checks completion safely when its response is interrupted.
- Update browser checks use an isolated news feed, so remote announcement availability no longer affects their screenshots.

## [0.1.18] - 2026-11-04

### Added

- Squad can receive product announcements from the website admin, with optional images/video, walkthrough steps, and dismissal saved to your account.
- Updates settings can download new releases automatically when you opt in, with installation and restart left to you. A version notice offers Review update or Later, including while the sidebar is hidden.

### Changed

- Automatic update checks now live in Settings › Updates alongside the automatic-download switch.

### Fixed

- Existing members and new teammates can use saved project folder aliases inside your home. Workspace identity resolves the real folder while preserving your selected path and per-project permissions.

- Release checks now cover preparing a new member, restoring the same saved skills, and refusing removed members and blocked channel actions, without depending on the machine's engine sign-ins.
- Sending a message to a member now stops work it started through Keep working between messages before admitting the message. Background agenda work no longer keeps the person waiting behind itself.
- When a member changes its permitted fallback models, the editor now shows the committed change immediately. A timing race no longer leaves the old models attached to the new profile revision.
- A previous “Updated to…” result no longer hides a newer release or a failed check. Update availability compares the release with the running app even when the shared daemon runs a different version.

## [0.1.16] - 2026-11-03

### Added

- A member can ask you a question mid-reply and wait for the answer (`squad_ask`): the question shows as a card under the running reply with its options and an answer field, and your answer goes straight back to the member. In a goal, a queued follow-up or a channel turn the tool refuses and the member asks in its reply instead.
- Task-scoped local skill discovery with qualified origins and exact complete-package revisions. Member snapshots retain scripts and assets, reject unsafe or oversized packages, and remain available offline.
- When a member's tool needs permission, the chat now shows the request under the reply with Allow once, Allow for this reply and Deny, and the member continues with your answer instead of timing out as declined. In a direct conversation, tools marked Ask first in an Interactive member's Permissions now actually ask; goals, automations and channel work keep running without prompts.
- Members can propose a team from a conversation (`squad_propose_team`). The roster appears under the reply with Create team; the members are created through the same path as New team at the Edit files level, and nothing exists until you confirm.
- "Allow for this reply" on a permission card now covers every later request for that tool in the same reply, so a member writing six files asks once.
- A "Squad team tools" group in Permissions › Built-in tool rules lists every Squad team tool, so what a member may do with teammates is one decision in one place.
- Members can read one of their saved chats in full (`squad_read_chat`) when you refer to an earlier conversation, and channel threads tell teammates which tools each reply used.
- A channel thread now keeps one warm engine session across its turns on the Autohand engine, as a direct chat does, so a member's tool state and what it read carry into its next reply in that thread.
- Export conversation, in the chat menu, saves the open conversation as Markdown and JSON with each reply's tools, permission decisions and written files.
- Settings › System has Reset Squad: it moves Squad's data aside and returns to first run, keeping your Autohand Code sign-in.
- The Permissions config preview shows the member's saved config.json next to the current settings and says when they differ.
- `bun run check:cli-pin` fails when the bundled Autohand Code is behind the latest release.
- Opening a member now shows its conversation from any window: a second browser, the phone or a reinstalled app gets the turns the bridge ran, with the member's replies and Work details, merged into whatever that window already had.
- Collective memory brings the squad's saved memories, profile Markdown and isolated Autohand memories into a searchable graph and list, with source details, groups, tags, saved connections and member colors. New Memory settings choose collection sources and shared Markdown folders; Squad MCP lets agents search, read, organize, relate and explicitly share memories within their access.
- Members can use an ordered list of fallback coding engines and models when their primary engine cannot answer, with visible switching and automatic return after a cooldown. An optional setting lets a member manage its own fallbacks through Squad tools.

### Changed

- The permission ladder says that choosing a level turns Built-in tool rules on, since a level applies its whole preset.
- A run in the Execution panel's Runs tab now reads like the chat: "Work details · 2 tools · 1m 12s", the reply text, and the edits, commands and tools it used. The engine command line, the raw log count and the "status updates" rows are gone unless the diagnostic-output chat setting is on.
- The bundled Autohand Code is 0.9.9 (was 0.9.7), the same release the CLI installs on its own.
- Computer Use now runs through Autohand Computer Use, the component Autohand Code installs, so the macOS Accessibility and Screen Recording grant you gave the CLI serves Squad too. The copy bundled with Squad is that same component, built unmodified with the same identity; the Squad-branded "Squad Computer Use" host is gone. The member's Permissions page says which copy is active and can install Autohand Computer Use.
- Model overrides load names and exact IDs from the selected coding engine, with refresh and a custom-ID option, instead of requiring you to guess model names.
- GitHub Actions setup-node 7.1.0, upload-artifact 7.0.2 and download-artifact 8.0.2; the daemon's runtime dependencies and base64 0.23.

### Fixed

- Opening a previous chat no longer comes back empty and drops the chat from Previous chats when a queued follow-up had been shown twice; the follow-up is no longer shown twice either.
- Squad no longer freezes loading channels and saving members while macOS fetches an iCloud Drive folder: the workspace list scans the home folder once at a time, reuses the result for a minute, and stops at a folder that does not answer.
- Autohand members saved before the latest tool-rule defaults, or created outside the app, no longer fail every reply with "Member skill scope or permissions changed before the engine handoff"; their fallbacks take over again when the primary engine fails.
- A member named for its role, like Chief of Staff, is no longer named twice in the phone header, the member's history page and the team proposal card.
- Settings › Updates no longer says "Updated to" a version you installed by hand when it is newer than the latest public release; it reads as a preview instead.
- A member without Computer Use permission no longer reaches Autohand Code's own Computer Use, which ignored the member's grant and could fail its whole reply when macOS permissions were not yet given.
- An Autohand member's file writes are on disk the moment it makes them, so it no longer mistakes its own work for a failed tool, rewrites it through the shell, and has an earlier draft overwrite the result when the reply ends.
- A member can no longer spend a whole reply editing its work plan: after eight plan changes in one reply the team tool refuses and tells it to do the task itself.
- The sidebar no longer keeps saying "Updated to 0.1.14." with a Details button after an update has finished; Settings › Updates still shows it, the sidebar only speaks while there is something to download, install or fix.
- Work details shows one row per permission request again; a request with a multi-line command used to appear as several rows, each marked answered.
- A member whose engine stops responding mid-reply now ends the reply within the inactivity window instead of showing "Working…" for twenty minutes: the engine session is closed without waiting on requests it will never answer.
- Skill Work details now distinguish instructions supplied to an engine from instructions observed in a native provider request. Duplicate receipts coalesce and historical receipts remain labelled as past observations.
- Files an Autohand member writes now reach the repository. The engine stages edits in a preview batch and waits for a decision Squad never sent, so a member could report "Created docs/plan.md" with nothing on disk; Squad now applies the batch when the reply finishes, discards it when you stop the reply, and says what was written.
- Squad team tools (teammates, channels, memory, profile), the vault and Computer Use now work on the Autohand engine with Built-in tool rules on, at every ladder level. They were refused at the engine regardless of any Permissions setting.
- A member no longer loses the conversation when its engine session restarts (idle, Stop, a permission change, a bridge restart): the recent turns are replayed and the chat says so.
- Members no longer have questions auto-answered "Yes" on their behalf; they ask in the reply and wait. Autohand Code's own in-session teams are no longer offered as a way to create Squad members.
- New members no longer inherit the approvals from your personal Autohand Code config, and turning Built-in tool rules off removes the previous rule lists instead of leaving them in place.
- Replies no longer disappear into Autohand Code's own "automatic specialists" detour, which could hold a short answer for half an hour when the conversation mentioned teams or agents; the chat now names an engine sub-agent when one runs, and a turn that only sends keep-alive pings for ten minutes stops with that reason.
- A member's first review of a fresh repository no longer opens on the engine's own `.autohand/` folder: Squad excludes it from Git status and tells the member what it is.
- On a phone, the chat header keeps the member's name and status readable; the controls are icons and the secondary ones move out of the header.
- Quota and silent-startup failures reach the configured fallback without becoming a setup-cancellation reply. Fallbacks keep read-only work in preview mode, replace failed partial answers, and leave your primary engine and permission choices intact.
- Drag, choose or paste files into member chats, Quick Chat, channels and reply threads. Images show thumbnails; documents, spreadsheets and fonts show file previews. Upload progress, Retry and Remove keep failed files from disappearing when you send.
- Attachments now reach the member's engine as native image or document inputs and file context, including queued follow-ups, retries and remote members. Saved and reopened conversations keep their files without putting binary data into chat history.
- A Codex member's next message continues its conversation; every resume used to fail on an unsupported option and silently start over. A resumed thread also keeps the member's access and extra folders, Squad's team, vault and connector tools no longer stop for approval, a tool result shows its text instead of "[object Object]", a recovered stream retry no longer fails the reply, and the reply names the model Codex used.
- An engine that rejects one of its options says so, instead of being taken for an expired session and losing the conversation. An engine refusal is logged once per reply, not three times.
- An Autohand model's "Reflection:" note no longer opens replies or reaches teammates a reply is relayed to.
- A Claude Code reply cut short by a reloaded page no longer reads "stopped by the user".
- Routines: a run says it is the routine and carries the member's profile; a reminder whose time has already passed is refused instead of saved to never run; times like "5pm" and "7:30 PM" and "daily" are understood; a new Once schedule defaults to the next 09:00 still ahead; the routine's notification shows what the member said; only one open Squad window runs an app routine; an app-started routine no longer posts its instructions as if you had said them; only answers from the last two days appear in direct messages.
- "Schedule this?" reads "at 6.30pm" as 18:30, "every evening at 6" as 18:00 and "on the 15th" as monthly.
- Removing a member deletes its routines and declines its schedule proposals; they kept firing for a member nobody could open.
- A handoff to a busy teammate waits up to ten minutes instead of failing with "already working", and carries the members' newest memory.
- Memory: a long MEMORY.md keeps its newest entries in the prompt; a member made with starter notes still gets what it remembers; accepting a proposal that holds a password or key is refused; Accept takes the text you edited; proposals are flat rows that say who wants to remember what; Team memory clears a stale load error and says when a fact is already saved.
- Instructions a member sets for itself replace the old ones in the profile bridge-started turns read.
- Channels: a reply left typing by a reload or restart is settled from its run; a reply sent in the same millisecond as its prompt sits under it; an Auto channel still picks a responder when a message names a project; a targeted message shows its member once.
- A reply stopped by a reload no longer takes the next message's answer. A teammate's answer to squad_message appears in its History.
- Agenda runs and New Automation drafts no longer post "finished" to the desktop.
- Keep working between messages says why nothing is starting.
- A link to a member this window does not have says so, instead of opening another member's page.
- Expired schedule proposals stop showing a day after they expire.

## [0.1.14] - 2026-10-28

### Fixed

- Opening a chat warms the same Autohand Code session used to answer. Changing recall, work plans and shared memory no longer starts another agent process; profile, permission and model changes still take effect.
- Short replies show the answer and elapsed time. Work details shows real tool work without internal hooks, thoughts or a second copy of the answer; raw diagnostics require the explicit setting.
- Starting or resetting a fresh chat no longer fails before the first reply.

## [0.1.13] - 2026-10-28

### Added

- A dedicated Squad API, with its own deployment, tenant memberships, roles, workspaces, device registration, private R2 memory storage and release feed. Autohand sign-in remains the identity provider.
- Cloud sync in Settings lets you choose a team and workspace before sharing team memories between devices. Concurrent edits keep both versions for you to resolve; disconnecting keeps your local memories.

### Fixed

- Ready updates offer Install and restart directly in the sidebar. If macOS blocks automatic installation, the verified download stays available with an Open installer action and a readable error.
- Installing a current version manually clears older failed-update errors and retires the old installer. Late responses cannot bring its install button back; preview builds still offer a newer stable release correctly.
- macOS updates can recover when the system refuses an atomic app exchange. The replacement preserves the previous bundle, restores it when a later move fails, and keeps recovery diagnostics if restoration is also blocked.
- Update checks prefer Squad's dedicated release feed and keep the official installer checksum and download action. Temporary service outages can use the existing GitHub source during the transition.

## [0.1.11] - 2026-10-27

### Added

- First-run setup accepts one or more repositories and suggests teammates based on their languages and frameworks. Review and create specialists when you need them.
- Five new skins: Paper, Slate, Grove, Blueprint and Ember, with their own typography, spacing, corners and member portraits. Every skin works in light and dark mode and follows System mode.

### Fixed

- New installations start with just a Chief of Staff using Autohand Code and one #general channel. Demo teammates and channels are no longer added, setup cannot skip repository selection, and retries or reopening a window keep the same coordinator. Existing squads and preferences are preserved.
- Desktop builds copy runtime code and explicit product catalogs instead of entire working folders, keeping local state and credentials out of those packaged source trees.
- Later messages from another window now join the same queue instead of starting ahead of saved follow-ups and keeping them waiting. Works across Autohand, Codex, Claude Code and ACP engines; Send now still interrupts explicitly, and queued work keeps its selected effort and access.
- Grut now honours Light mode, and Soft supports Dark mode. Theme presets appear only with the Autohand skin; your chosen presets stay saved when you try another skin. Quick Chat and information windows inherit the same appearance. Grut's blob avatars show their eyes and fill their portrait space.
- Installing an update no longer waits for the team to go idle. Install stops running chats and runs, pauses goals so you can resume them, and keeps queued work for after the restart. Squad still refuses a second install while one is running, and never stops work for an installer that fails verification.
- Cancel a pending sign-in without waiting for the code to expire, or start over with a new code. Copy the device code as well as the link. Closing or reopening the sign-in screen clears pending authorization, and browser-opening failures show how to continue.

## [0.1.9] - 2026-10-23

### Added

- New channels ask their goal, prepare specialists for that objective, connect the team and start its work. Interrupted preparation can resume without recreating ready members.
- Reply to a message in an independent thread. Threads keep their history across reopening Squad, can work in parallel for the same member, and have a Stop control for that thread.
- Members can teach the team through Squad's MCP: save a shared lesson, send it to teammates on their own engines, and collect their answers with delivery receipts.

### Fixed

- Signing in no longer gets stuck. "Open the sign-in page" now opens your browser. Copy link lets you paste the link into a different browser profile, and Start over gets a new code without waiting for the old one to expire. Reopening Squad during sign-in shows the link and code again.
- Quick Chat follows the main app's current skin and theme as they change, without reloading the conversation or losing an unsent draft.
- Asking a member for a reminder or repeating job saves an active Automation without asking you to confirm twice. Two-minute reminders keep their requested interval; explicit review permissions and editor drafts still wait for review.
- Execution and each member's Automations show the same saved schedules. Editing, pausing and deleting them persist across reopening Squad; old browser schedules import once.
- Member work defaults to automatic execution on Autohand, Codex and Claude Code, including work started without an open chat. Explicit saved restrictions still apply.
- Your signed-in photo appears in the account footer and menu as well as messages; initials remain the fallback when a photo is unavailable.
- Reopening Squad no longer mistakes its healthy background analytics service for another app using its port. Startup and supervision use lightweight health checks, reuse the current workspace's healthy services, and recover verified stale analytics processes. Background services can choose free ports; the desktop keeps its saved address so chats and members stay visible.

## [0.1.8] - 2026-10-21

### Added

- Squad's own MCP gives members on Autohand, Claude Code, Codex and ACP engines the same tools to update their profile, manage shared/personal/project memories, ask teammates, read and post in their channels, keep a work plan and propose scheduled work. Memories can also be edited in the profile. Existing text actions keep working.
- Channels open replies in threads by default. Expand the reply summary to read the conversation or choose Settings → Show replies → In the channel to show every answer in time order. The choice survives reopening Squad.

- Forty everyday improvements, listed in `docs/reports/ux-enhancements-2026-10.md`. Copy buttons on code blocks, replies, channel messages and run output; Jump to latest in long chats and channels (with "3 new"); Up brings back your last message; Edit and resend on a failed reply; Today and Yesterday on day lines and full dates on hover; a Keyboard shortcuts sheet ("?"), ⌘1–9 for direct messages and "/" to search members; the window title names the page and the Needs you count; channels open by name; Squad search and Recent / A–Z sorting; draft markers, folded-section unread counts and Mark read in the sidebar; hide stopped work you have handled; search in Memory, History and Settings; and Reset to the level's defaults on Permissions.

### Fixed

- First-time setup prepares Autohand Code when the CLI is missing or cannot run, with download progress and Retry if the connection or verification fails. A working desktop bundle starts without installing a system CLI, and retrying keeps your folder, role and name.
- “Change your name to Viggas” updates the member's saved identity, header, sidebar and composer. Description, instructions, personality and skills follow the same saved profile; an old tab or late result cannot undo a newer change.
- Channel messages no longer mark thinking, failed or empty responses as “replied”. Summaries show completed answers, work still running and failures separately, and late replies stay with their original thread.

- Codex members forgot their instructions after the first message in a conversation: a rename, the work plan, earlier chats and anything new never reached a continued Codex thread. They now arrive on every turn.
- "Ask @Noah." in a reply did not hand the work to Noah because of the full stop, and "@Max" did not reach "Max Power". Both work now, as they already did in channels.

## [0.1.7] - 2026-10-14

This release also carries everything listed under 0.1.6, which was built for local review and never published on GitHub.

### Added

- In-app update downloads show real progress, can be cancelled, and stay ready while you keep working. On writable macOS installs, Install and restart replaces the app after work finishes, preserves your data, and keeps the previous app for recovery. Other installs open their verified system installer. Compact sidebars show new releases too.
- Settings → Runtime bridge → Sessions outside Squad: turn on recording for Claude Code or Codex and the sessions you start in a terminal appear in the Runs tab of the member on that engine and folder (and in All work), with the question, the tools used and the reply. Squad adds its own hooks to the engine's config, keeps a backup, and leaves your other hooks alone; turning it off removes only Squad's.

- Chat with a new member. The first item in the sidebar's Direct messages "+", and a button beside New member on the Squad page, creates "New member" and opens its chat, where it says "Hey! I'm New member. What can I help you with?". Tell it what it is in plain English ("you're going to be my GTM Leader", "be our release manager") and it confirms in one line, gives itself a name, a role, instructions, a personality and skills, asks up to four things it needs to start, and gets on with it. The sidebar row renames, one quiet line under the reply says "Alex is now your GTM Leader", and the profile page shows what it set; Edit profile changes any of it. Say "actually, be my QA lead" later and it changes again. Works on every engine. New member's form and New team / Templates are unchanged and remain the other ways in.
- Members can keep working between messages. Turn on "Keep working between messages" in a member's engine settings (the Runs with menu in the chat header, or the Harness page) and, when the member is idle, it picks up the next open task on its plan, or a goal a restart cut short, by itself: one at a time, at most six a day unless you change it, never within ten minutes of your last message. It shows as an ordinary run and as one quiet line above the composer with Stop, and your next message stops it. Off by default; the setting holds while the app is closed.
- Talk about repeating work and the member sets it up. Every engine (Autohand, Claude Code, Codex and ACP agents) is now told to propose a routine when you describe work that repeats or ask for the same thing a second time, to ask you one short question when the time, days, time zone, destination or folder is missing, and to record it when you say "yes" or "do it". If you said "every weekday morning", "again", "as usual" or asked the same thing twice and the reply did not propose anything, the member's next turn is reminded to propose it or ask. The "Schedule this?" line is unchanged.
- New Automation starts with one question, "What should happen, and when?". The member drafts the name, what it will do on each run and the schedule with its own engine, and shows them in the schedule editor for you to adjust and save; if something is missing it asks you first. The old fields are still there under "Fill in by hand".
- Any coding agent from the ACP registry can run a member. The Runs with chooser now has a second group, From the ACP registry, listing Pi, Autohand Code (ACP), Claude Agent, Codex, Gemini CLI, Copilot, OpenCode, Cursor, Grok Build and everything else the registry publishes, each with a one-line description and whether it is installed or fetched on first use. Installed agents are found on this machine; npx and uvx ones are downloaded the first time they answer. Access works the same way as for Claude Code and Codex: Plan only refuses edits and commands the agent asks about, Edit in folders keeps edits inside the member's folders, Full access allows everything. Previous chats, New chat and Stop work unchanged, and members on different engines can still hand work to each other. The registry is read when the chooser opens, at most once a day, and a bundled copy keeps the chooser working offline. See `docs/integration/acp.md`.
- Members keep their own plan. Tell a member what to do in plain English and it adds the work as tasks for itself, marks them done when finished and, when the work recurs ("every weekday morning send the NZ batch"), proposes the schedule as well. Ask "what are you working on" and it answers from its plan, which it now receives on every message, whichever engine it runs on: open tasks with due dates, routines with the next run and last outcome, goals and queued follow-ups. The plan lives on this computer's bridge, not in the browser.
- The Execution panel's Tasks tab shows the member's plan above launched work: each task with its status, due date, who added it and the last outcome, with Done, Start, Blocked, Edit, Remove and "Ask Alex to work on it", plus Add a task for work you want on its list.
- If you describe recurring work and the member does not set it up, the reply carries one line, "Schedule this?", with the rule read from your words (weekday mornings, twice a day, every Monday at 8am, every 2 hours, weekly, monthly). Set it up opens the schedule editor pre-filled; nothing is scheduled until you save.
- A scheduled automation keeps a task in the member's plan: each run reopens it, and the finished run marks it done with the outcome, so the Tasks tab shows the recurring item and how its last run went. Marking it done yourself, or the member doing so, is noted in the automation's run history.
- A control plane for MCP clients. `squad mcp` (or `bun run mcp` from a checkout) runs a stdio MCP server that Claude Desktop, Cursor or any MCP client can register to list members and channels, read channel threads, search, create channels, post to a channel, send work to a member and wait for the reply, and stop it. It talks only to the local bridge, never exposes approvals, deletion, credentials or computers, and replaces anything that looks like a key or token in replies with `[redacted]`. Members and their models are still created and changed in the app; those two tools say so instead of pretending. See `docs/integration/control-plane.md`.
- A mic button in the member chat, quick chat and channel composers. Speak and the words appear in the field as they are recognised; review them and press Enter when you are ready. Nothing is sent on its own. Browsers that can recognise speech on the device are asked to, so audio stays on the computer. In the desktop app the button explains how to use the Mac's own dictation (the Dictation key, or Fn twice), which types into the same field.
- Read a member's reply aloud with the speaker control on the reply, or turn on "Read replies aloud" in the member's profile so each new reply is read as it lands. Code blocks, file paths, links and tables are summarised instead of spelled out. Replies use the voices built into the computer, or an ElevenLabs voice when a key is added in Settings → Voice; the key stays with the local bridge and is never shown to the browser.
- Remote access over Telegram. Settings → Remote access takes a bot token from @BotFather, shows "Polling as @bot", and pairs exactly one Telegram account with a single-use code or an Open in Telegram link. From the phone, `/members` picks a member, a plain message runs it on this machine with one live status message and the reply formatted for Telegram, `/new` starts a fresh conversation, `/stop` interrupts, `/channels`, `/status` and `/help` do what they say. The conversation also appears in that member's chat in the app. Handoffs, workflow approvals, channel proposals and failed runs always reach the phone with a link into the app, approvals and proposals with Approve/Decline buttons; finished runs follow the Long work / Everything / Off choice. The bridge polls Telegram outward; nothing is opened to the internet and the token never leaves this machine.
- Usage shows a ledger of the last 30 days by member, by model and by day: runs, input, output and total tokens, steps when the harness reported them, and time. The same tables appear whether the analytics service or the bridge answers.
- Settings has a System section with the number of members, channels, threads, messages and memory entries on this computer, the data folder with Copy path and Show in Finder, and a "Check for updates automatically" switch. Off, the app only looks for releases when you ask; manual checks still work everywhere.
- Channel responder rules. Channel settings gain a Responder row: Everyone (every member answers, as before), Lead (one chosen member answers messages that mention nobody and hands off by mentioning others), or Auto (a quick model call picks who answers; below 60% confidence the lead answers, or everyone). `@name` and `@here` always win. If the lead leaves the channel the row says so and everyone answers until you choose another. Auto needs a provider the bridge can call directly with an API key (OpenAI, OpenRouter, DeepSeek, Z.ai, NVIDIA, Cerebras, Ollama, or Autohand AI with an API key); otherwise the row says "Auto is unavailable with this provider" and the channel falls back the same way. Threads show "Answered by Noah (auto · 80%)" or "Answered by Iris (lead)". Member-opened channels apply the same rule to their purpose. One request per un-mentioned message in an Auto channel, none for mentioned ones (`bun run check:responders`).
- Settings has a Connectors section. Add an MCP server as a command or a URL, press Test to see the tools it offers, then turn it on; members whose MCP connectors permission is set to Allow get it on their next turn, whichever harness they run on. Keys and tokens stay on this machine and are never shown back.
- A built-in Web research connector gives members `web_search` and `web_fetch` through Firecrawl, with the source address in every result so replies can cite what they read. Paste a Firecrawl key, Test checks it, and the switch turns it on.
- Follow-ups you send while a member is busy now wait in a queue that lives on the bridge: they survive reopening the app, run one at a time in order, and you can edit, reorder, remove, pause and resume them above the composer (and in Quick Chat). Stop cancels the running follow-up and pauses the queue. After a restart the interrupted follow-up says so and the queue waits for you to resume it.
- The member chat meta line shows how full the model's context is ("Context 42%") when the harness reports it, with a quiet warning above the composer past 85%. Claude Code members show it today; Codex and Autohand members show nothing until their harness reports a window.
- Settings → Vault keeps logins, cards and personal details sealed on this computer, with the key held by the macOS Keychain (Windows DPAPI, Linux Secret Service, or a private key file outside the data folder). Each item is one row with Remove; there is no way to show a saved value.
- Members can list the vault (labels and masked hints such as “Visa ···· 4242”), ask you for a secret through a secure form in the chat whose values go straight to the vault, and ask you to approve a payment: Approve with a saved card, I'll pay myself, or Decline. Requests wait in the chat and in Needs you, notify like an approval, survive a restart, and the member hears only the outcome with the item's id and hint.
- `vault_fill` is present but refuses on this Mac with the reason: filling a value needs a member workstation, which arrives with lane L3.
- Every member has the same menu on its directory row, its sidebar row and the chat header: Pin, Mark unread, Duplicate, Share as preset…, Hide and Remove. Pinned members sort first; a hidden member moves to a collapsed Hidden group under the directory list and leaves the sidebar, and can be shown again from there. Mark unread puts the reply back in Needs you and the sidebar count exactly as a new reply would. Duplicate opens New member filled in with the member's role, personality, brain card, skills and engine, and the copy is prepared like any member.
- Share team… in the Squad directory saves one `.squad-team.json` file. The dialog lists what goes in, with a tick box per member and per skill: members (name, role title, instructions and brain card, look), skills (SKILL.md text only), channels (name, visibility, section, member names), workflows (saved paused) and, only when ticked, starter notes. Never credentials, conversations, permission grants, provider or model keys, folders or computers. Anything in the text that looks like a key or password is removed and listed afterwards.
- Import team… reads a team or preset file, shows what will be created and what was dropped, and then adds it: members start on the Ask level with their skills switched off, channels get a number when the name is taken, workflows arrive paused. A file that is too large, malformed or carries fields a team file has no place for is refused with a sentence. If a workflow cannot be kept, the bridge removes the channels it just made and says so.
- Presets: every member in an imported team file, and any member shared with Share as preset…, appears under Imported presets at the top of New member's role list.
- Member automations now have a real schedule: once, weekdays, every N minutes, monthly (any day or the last day), yearly, or a custom cron expression, each in a chosen time zone. The editor shows the next three dates, and scheduled runs start on the bridge even while Squad is closed, as long as the member has chatted or run before and has a working folder; otherwise the automation says it needs Squad open and runs when you return.
- Each scheduled automation keeps a run history on the bridge: last run and outcome, next run, occurrences skipped because the previous run was still going, and runs stopped by an optional run limit.
- Ask a member in chat to schedule something and it proposes a routine; the chat shows the rule in words, the time zone and the next three dates with Confirm and Decline. Nothing is scheduled until you confirm.
- Previous chats. New chat puts the conversation away instead of discarding it. The History button beside New chat lists them, newest first, with the first question, the number of turns, the engine and when; open one and it comes back as the live conversation, and a Claude Code or Codex member continues the very same engine session. Remove deletes one. Up to 100 chats per member are kept on this computer.
- Every reply shows up in the Execution panel's Runs tab, whichever engine the member runs on: the question as the title, the engine, the model, the status, and the same activity feed as Work details. Stop there stops the reply. Goal turns, queued follow-ups, scheduled routines and Telegram messages appear the same way.
- Finished runs stay in the Runs tab after Squad restarts (the newest 200).
- Name a folder in your message ("look at ~/Documents/leads") and the member gets it: with Full access it is added to the member's folders on the spot; otherwise the message waits, the chat shows Allow and continue / Not now, the request appears under Folder access in Needs you, and you get a notification like a vault request.
- Reasoning effort is a slider, not a drop-down, in the composer settings and the member's engine settings, for every engine: Claude Code and Codex levels from the installed CLI, and for Autohand Code the moa model's thinking levels. The thumb slides, the level name fades in, and a small reset returns to the engine default.
- When a Claude Code member is refused a folder ("… is outside …; --restricted confines the file tools …"), the reply shows the folder with Allow and continue / Not now. Allow adds it to the member's folders for every later turn and asks it to carry on. Claude Code's own plans folder is allowed from the start, so plan mode can write its plan.
- Previous chats is proven in a real browser as part of the checks: New chat puts the conversation away, the list shows it, opening it brings it back.
- New team, beside New member in Squad and in the sidebar's "+". Type what the team is for ("Marketing team for our NZ launch") and Squad proposes three to five members with a name, role, one line of purpose and suggested skills, who leads, the channel they talk in and one or two routines. Untick anyone, rename, pick another lead, then Add team. The dialog closes at once: each member appears in the directory as "Preparing…" and becomes an ordinary member when ready, the channel and the routines (paused) are added after the last one, and a notification says when the team is ready or what could not be prepared, with Retry and Dismiss on the row. Duplicate names get a number.
- Templates, in the Squad overflow and the sidebar's "+": six built-in teams (Marketing campaign team, SEO growth team, Engineering team, Lead research team, Competitor watch, Inbox follow-up), each with members, instructions, brain cards, skills, a channel, routines that arrive paused and the connections it would use, which stay off until you add a key and switch them on in Settings → Connectors. Search them, open one to see who is in it and what gets created, then Add team the same way. Import opens Import team with a file; From a folder lists every team file in a folder you choose, treated like an import (Ask level, skills off).
- Team files now carry routines and connections (name and address only, never a key or token), so a team made from an objective or a template can be shared back out with Share team… and arrives the same way elsewhere: routines paused, connections off.
- Members remember. Every direct message now starts with a short "Earlier conversations" note: the chats you put away with New chat (what was asked, what was answered last), what other members were asked recently, and the latest messages in channels the member belongs to. It works the same on Autohand, Claude Code and Codex, costs a bounded slice of context, and redacts anything that looks like a key. Work details shows whether it was included; the bridge answers the exact text at `/api/members/<id>/recall`.
- Claude Code and Codex members get real controls in the composer settings: Access (Plan only / Accept edits / Full access for Claude Code; Read only / Workspace write / Full access for Codex), a model list read from the installed engine (Claude Code's fable, opus, sonnet, haiku and cached models; your Codex default), Custom… for a typed name, and Reasoning effort when the engine has one. Choosing Auto switches a plan-mode member to Accept edits. The same three fields under Advanced in the member's engine settings set the defaults.

### Changed

- Updates is a simple status, installed/public versions, and one next action. Local builds ahead of GitHub are labelled as previews. Navigation and controls no longer highlight on mouse drag; messages, errors, release notes, and input text can still be copied.
- Claude execution uses Anthropic's Agent SDK with the installed Claude CLI on compatible versions. Replies, progress, sessions and cancellation stay inside Squad; older CLIs keep their existing compatibility path.

- Needs you is about what you have to decide. The page is three plain sections in a fixed order, each with a count: **Decisions** (workflow approvals, secret and payment requests, folder access, handoffs waiting for you, channels and routines a member proposed, memory proposals, grouped by kind with the newest first, each row saying what is asked, who asks, since when, and the action word: Approve, Decide payment, Allow or decline, Review handoff, Approve channel, Confirm routine), **Unread** (replies and channels you have not read), and **Work that stopped** (one line per failed or blocked item: the member, your question, "failed · 2m ago"). A reply that failed shows "Retry in chat" and opens the conversation at that reply, where Retry already is; Replay stays on launched runs only. The command line that started a run is no longer printed on this page, and a failed reply is no longer described as a standalone run that lost its parent task. The sentence under the title says what the page holds ("2 decisions · 1 unread · 3 stopped · 1 working") and the sidebar count is the decisions plus the unread, so a failed reply you have not read is counted once, not twice.
- The Execution panel beside a member's chat now looks like the rest of the app. The title is followed by one sentence saying what is going on ("1 running · 1 handoff waiting", or "Nothing running right now."), a short Now list of open tasks only when there are any, and plain underlined Runs / Tasks / Automations tabs instead of three boxed buttons. Runs are grouped by day and each one is a single line: a small status dot, the member, your question, the time; a second muted line says "chat reply", "goal" or "launched" and names the engine or model only when it was not the member's usual one. Stop appears on a run that is still going. Tasks, handoffs and automations are plain rows too, with no pills, cards or icon tiles, and an empty tab is one sentence.
- Settings is no longer one long page. Opening it hides the sidebar and shows a list of sections on the left (Setup guide, Appearance, Language, LLM Providers, Chat, Notifications, Voice, Vault, Self-improvement, Handoff retry policy, Needs you, Runtime bridge, Relay, Remote access, Connectors, Updates, System) with only the chosen section on the right. Clicking a section slides the marker to it and fades the section in; the browser's Back and Forward move between sections, Up/Down and Enter work in the list, Escape goes back to where you came from, and every existing link such as "Settings → Vault" opens that section directly. On a narrow window the list becomes one scrolling row.

### Fixed

- A Claude member continues on another model when Claude says the current model's allowance is exhausted, preserving its conversation and showing which model answered. It remembers the exhausted model until its reset time, stops when the account itself is out of allowance, and keeps Stop working during recovery.

- A second bug-hunt pass on the installed desktop app fixed 100 more things, listed with causes in `docs/reports/bughunt-desktop-2026-10.md`. The ones you are most likely to notice: a reply cut off by a restart gets its answer back when the member had in fact finished; a task stuck on "Running" for months now shows as stopped; channels open at the newest message; Needs you opens on Needs you; member History reads as plain sentences; Skills show as installed; the Permissions guardrails show your real settings; and the member pages are plain lists instead of cards.
- A paused member's dot in the sidebar is grey and says Paused, matching the Squad list. Before, it stayed green whenever the member's session was still open.
- Adding a team keeps every member. Before, members drafted together were given the same id, replaced each other and only the last one remained.
- A new install no longer comes with someone else's work: no `clients-pie-shop-nz` channel, no tasks "running" in a folder you never opened, no pending decision in Needs you, no active "Smoke test" automation, and the four starting members no longer point at a folder on another computer or claim days of activity. Deleting `#general` or `#release-reviews` now sticks. The full list of fixes from this pass, with causes, is in `docs/reports/bughunt-2026-10.md`.
- The member page's activity calendar shows what that member actually did, ending today, instead of the same made-up year for everyone.
- Chat header: Stop appears only while something is running; Task list has its own icon; the runs button is called Runs. Suggested prompts read as sentences ("With testing strategies in mind…", "As an Operations Lead…").
- Member page: the brain card renders its lists as lists, the autonomy line counts the tools that ask first, the memory policy is shown once, the two ✕ buttons that did nothing are gone, Memory & Growth no longer says "No memory updates yet" above a memory, and empty tables say so. The page drops its nested boxes for dividers.
- A reply that was running when the page was reloaded or closed no longer spins forever: it is marked "stopped before it finished" with Retry. Retry no longer posts your question a second time. A message sent while Squad's local service is down says so in plain words instead of "Failed to fetch", and members show their initial when their picture cannot load.
- A member that does not answer now fails with what to try (sign in with `autohand login`, check the model) instead of "chat timed out waiting for Autohand".
- Channel settings open in a side panel, so Workflows, Repository, Export and Delete channel are no longer hidden below the fold. `/squad-members/<id>/chat` opens the chat, and unknown member pages open the member's Home.
- Selected tabs, error cards and other coloured borders show their colour again; a global style had turned every coloured border grey. On a phone the chat header shows the member's status in full and the Squad buttons wrap instead of running off the screen. The start-up splash follows your theme and no longer fades over the app's own start-up screen.
- The engine version no longer shows Squad's own commit ("Autohand Code 0.8.2 (865b66e)"), and the Harness page names the CLI the bridge actually runs. A reply cut off by a reload is recorded as such, not as "stopped by the user". Tasks in a member's navigation opens their tasks, the Projects page shows the folder the member really works in, and the permission counts agree between the ID card and the Permissions page.
- New member: picking a ready-made role brings the filled-in form into view, the new member's first message no longer contains a stray "- " or your bio in parentheses, and a picked portrait no longer turns into a bird after a reload. Channel names are made one word as you type ("launch-plan"), and an empty channel offers Add members. Search shows the message, not the member's name twice. Stopping a reply no longer sends you a "could not reply" notification. The account menu loses chevrons that promised submenus.
- Settings say what they do: Approval waiting names folder and secret requests too, the Vault key line is two sentences, Self-improvement shows each observation problem once with who it affects, Handoff retry stops repeating the default three times, Runtime bridge shows Squad's and Autohand Code's versions separately, Telegram's quietest option is "Only what needs me", and System counts channel messages under that name.
- New team lists skills by name rather than id. Needs you → All work says why a reply failed, once. Analytics has one name, correct plurals, and "Work handled" instead of a "Queue volume" that contradicted its own "0 queued". About, Policies and Changelog opened in a browser have a way back.
- Report a bug asks what went wrong instead of for a 1–5 rating. Removing a previous chat, a vault item or a connector asks first. Copy buttons say when they could not copy. Unsent drafts survive a reload. Member names are capped at 60 characters and kept unique (a second "Eva" becomes "Eva 2"). Disk-full and permission errors read as sentences. Run rows explain a failed Stop, say "No output" for finished runs and show hours for long runs. Permissions fits a phone screen, and the member page and forms use sentence case.
- Sidebar: a member row's tooltip no longer covers its own menu, and the ⋯ button stays visible while its menu is open.

- The Model page of a Claude Code, Codex or ACP member shows that engine, its model and its settings instead of the workspace's Autohand provider, which those members never use.

- Renaming a member in chat now updates it everywhere (header, sidebar, every reply) even when you send the rename while the member is still answering, and when it arrives from a goal, Telegram or a routine. Before, the member said its new name but kept the old one.

- Squad no longer gets stuck on "Waking the squad" after an update. Watching your members' folders under Documents waited for macOS to ask for permission, which froze the app's local service, and the new supervisor then restarted it before you could answer. Folder watching now runs on its own, and the supervisor waits a minute before restarting a service that is still running.

- A member running on Claude Code, Codex or an ACP agent no longer shows "Autohand AI / moa" as its model in the chat header, the profile preview or `/model`. It now names the engine and its model ("Claude · fable", "Codex · gpt-6.1-sol"), or "Claude default" when the engine picks; Autohand members are unchanged. Replies show the same.
- Drafting an automation never takes over the member's conversation: one-off runs no longer replace the engine session the chat resumes.
- Replies are readable again: bullets sit beside their text instead of above it, and numbered lists keep their numbers.
- Full access is the default on every engine (Claude Code, Codex, Autohand Code); Plan only / Read only are a choice per message or per member, no longer forced by the permission level.
- Changing Access or Reasoning effort in the composer now actually reaches the engine; before, the main send path dropped both.
- The app no longer opens to "Autohand Squad could not render — Cannot access uninitialized variable" after the routines update; a value was read before it was set up. The build is now opened in a browser as part of the checks so this cannot pass unnoticed again.
- A Claude Code member whose permission level is Chat only no longer stays stuck in plan mode: the composer shows that it is in plan mode and lets you switch it off for a message, and "Auto" now really writes.
- Previous chats actually keep real conversations: a chat with Work details is several megabytes and the bridge refused it silently. It is accepted now, and if keeping it ever fails the new chat says so.
- New chat with a Claude Code or Codex member now really starts a new conversation. Before, the engine was resumed with its previous session id, so the "new" chat silently carried the old context.
- A member no longer answers "Could not answer — error: An unknown error occurred (Unexpected)" when its engine fails to start. The bridge now says what happened in words (the disk is nearly full with the free space measured, the engine is not signed in, it is not installed, it rejected an option, or its runtime crashed before reading the request), writes the same line into Work details, and for a disk or runtime failure quietly tries once more before saying anything. A start failure no longer wipes the member's conversation: before, it was mistaken for a stale session and the next reply started from nothing.
- The local service is watched. If the bridge stops answering or its process dies, the daemon restarts it on its own (within about five seconds for a dead process, about fifteen for one that hangs), logs it, and backs off if it keeps failing. While it is away the app shows one quiet line instead of a dead screen, and picks up where it was once the bridge is back without a reload.
- A reply that was running when Squad restarted is no longer lost. It appears in the Execution panel's Runs tab as "interrupted by a restart" with a Retry that sends the same request again through the member's queue, continuing the engine session the member already had. Queued follow-ups, goals and routines keep recovering as before.
- A member's self-improvement review never learns from a failed reply. Before, two engine errors in a row became a memory of the error text ("Remember: error: An unknown error occurred (Unexpected)").

## [0.1.6] - 2026-10-13

Local review candidate; GitHub publication is pending user confirmation.

### Changed

- Member chat has one workspace picker. It shows the active folder, lets you switch assigned folders or choose another folder directly, and remembers the choice when you reopen the chat.
- Claude Code and Codex chat replies continue while reporting progress, with a five-minute silence limit and a separate 45-minute maximum runtime. Channel replies use the same runtime ceiling.

### Fixed

- The account gear menu stays above chat content and remains clickable across skins, collapsed sidebars, and narrow windows. Keyboard navigation and Escape work too.
- Settings has a Back action that returns to the screen you opened it from and keeps your member-chat draft, even after changing sections or reloading Settings.
- Long replies show readable durations such as “1 hour 35 min”. Large work details no longer hide the final answer or timeout and leave its timer running; failures show their cause and Retry.
- Full channel history can use a compressed local cache when device storage is full, preserving messages and making room for new member drafts and saved teammates.
- Describing a GTM or APAC market leader no longer becomes a Data Engineer because the brief mentions a sales pipeline. Custom role titles can be corrected before creation.
- Larger channel histories can be saved without hitting the individual-request size limit. Damaged saved history explains the recovery step and remains preserved.
- Quick chat on macOS no longer scrolls its whole window out of view when a goal checklist has completed items; the goal controls stay pinned above the composer.
- A goal restored from the bridge after reopening lands where it happened in the conversation instead of becoming the newest message, so Needs you previews the latest reply.
- Channel history left with a stray closing brace by an earlier version now opens again on its own: the original file is kept beside the repaired one. Other damage still blocks saving with an explanation, and channel approvals and live updates keep working instead of disappearing until restart.
- Retry checkpoint and Retry on a returned handoff error now run the saved recipient and return its result, including after restart, without rerunning completed implementation or QA. Parallel mentions share one task; busy teammates decline additional handoffs with an explicit retry path.
- Portable archives include shared workflow and member-profile runtime modules, preventing missing-module failures.
- Interrupted handoffs show a blocked checkpoint after app/bridge restart, keeping their context and history instead of continuing to appear active.
- A teammate's delegated QA and review stay connected to the original task. The initiating conversation receives the awaited verdict, and the task stays active until its handoffs finish.
- New member saves wait for preparation, keep your draft and custom personality after failure or refresh, and recover a lost response without creating another teammate. Creating someone else during setup now finishes setup and drafts the first conversation.
- Damaged or unwritable member config explains the failure and preserves the saved personality instead of reporting successful preparation.
- Teammates keep their personality, purpose, tools, and chosen harness when warmed or reopened. Built-in role instructions reach the agent runtime directly; deselected skills stop being discoverable and can be restored without losing their files.
- Teammates can organise work into channels within their permissions. Approval requests survive restart, revoked permissions take effect before creation, and a saved purpose reaches its teammates without duplicate prompts on retry.
- Background runs use the same channel permissions and proposals as chat. Failed SDK runs show failure, Stop prevents late channel creation, and channel purposes show the teammate who opened them.
- Saved channel threads remain visible when their messages are unavailable on this device, with a clear explanation of the missing content.
- First-run setup keeps your chosen teammate and name after refresh. Invalid folders and unavailable prerequisites block Start; failed preparation explains the error and can be retried without losing your choices or creating another member.
- Creating channels works repeatedly from the sidebar. Failed saves retain the draft and explain how to retry; successful creation waits for persistence.
- Channel project folders and sidebar sections survive reloads. Concurrent changes use atomic writes, repeated submissions reuse the channel, and stale caches cannot revive a deleted channel.

### Added
- Channel proposals show the purpose and invited teammates with Approve and Decline controls. Failed decisions explain how to retry.
- Channel settings let you change the channel name, visibility, and sidebar section, with failed edits kept for retry.
- **Needs you in the Dock**: the macOS app icon shows the same attention count as the sidebar, clearing when there is nothing waiting.
- **Proactive project observation**: idle members check assigned folders and send concrete improvement suggestions with file evidence. Checks pause for active work and breaks, with daily review limits and an off switch in Self-improvement.
- Autohand providers that cannot authorize background model review continue with local TODO/FIXME checks, labeled with file and line evidence, without sending project code to a provider.
- **Built-in Computer Use**: a bundled engine and permission host let permitted members inspect and control apps, retaining screenshots and action annotations as work evidence.
- **Quick chat on macOS**: choose a teammate from the menu bar, or press ⌘⇧K, to open one small chat popover beside the status-bar icon. A horizontal avatar carousel with live presence and a simple message field keep it focused; switching members preserves drafts.
- **Native macOS notifications**: allow notifications for Squad, send a test, and open the relevant conversation from a notification.
- **About Squad**: a dedicated window with version, source commit, build details, and the installed app executable checksum, plus Policies, Changelog, and Third-party licenses windows.
- **Update available** appears above your account with Download when a newer release is available. Manual checks remain in the native menu, About, and Settings.
- **Task progress in DMs** shows the member's reported checklist as they work, crossing off completed items and giving a concise final update.
- **Goals across harnesses**: use `/goal <objective>` with Autohand Code, Codex, or Claude Code, and pause, resume, inspect, or cancel it without losing the goal when navigating.
- **Real breaks**: `/break` stops ongoing work and declines new requests and handoffs; `/break off` returns the member without automatically restarting a goal.
- **Product usage telemetry** records signed-in sessions, member creation and use, and feature actions through the shared PostHog setup.
- **Upgrade from Settings**: check our GitHub releases and open a verified installer for your computer, with clear download, failure, and installation states.
- **Member preview**: click a teammate’s name or photo in a DM to see their role, live status, and details in a small card, with a direct link to their profile.
- **Workflows in channels**: automations that trigger on a message, a
  reaction, a schedule, or a webhook, run their steps through squad members,
  and pause at approval gates you clear with a button or an emoji.
- **Git as a channel object**: bind a repository folder to a channel and its
  commits, pull requests, and CI results land in the stream as one-line rows.
  Members can open a pull request once their autonomy ladder allows it.
- **Canvases**: Markdown documents in a channel or a member chat that you and
  the members edit together. Every save is an attributed revision with a diff
  and Revert; mention `@canvas:<slug>` to hand one to a member.
- **Media with anchored comments**: images and video render inline in
  channels, and a comment can anchor to a region, a moment, or both. The
  member receives the path, the region, and an extracted frame.
- **Cross-surface search**: one index over messages, channels, members, runs,
  tasks, handoffs, canvases, and workflow runs, grouped by type, with recent
  searches and deep links that highlight the record in place.
- **Activity feed**: agent replies and run output now show a semantic feed of
  what happened (read, search, edit, shell, status) with a Raw toggle, in
  member chat, channel replies, and the Execution panel.
- **Notifications**: native alerts for finished and failed runs, waiting
  handoffs and approvals, and mentions, suppressed while that conversation is
  on screen. A bell beside search carries the unread feed.
- **Member history**: a durable per-member record of every run, reply, edit,
  shell command, handoff, and approval, filterable by kind and exportable.
- **Remote members**: run a member on another machine's bridge. Chat, streams,
  and runs are forwarded with a bearer token and replies stream back marked
  with the bridge that ran them.
- **Multi-user relay**: a relay you host yourself, so a team shares channels
  and messages. The sidebar gains a workspace switcher and Settings a Relay
  section.
- **Presence and stop**: live per-member state with a stop control.
- **Members that introduce themselves**: a new member's first message says
  what it is, where it works, what it is set up for, and when it will stop and
  ask, composed from its own configuration rather than asked of a model
  (ADR-0034).
- **Describe a member and the page fills itself in**: one sentence designs the
  whole member, with the wait naming how long it has been, when it will stop,
  and a Stop that leaves your sentence intact. The instructions and the brain
  card are editable behind a disclosure (ADR-0031, ADR-0035).
- **Members take breaks, brief you, and improve themselves**: a member can
  decline work in its own voice, opening its chat leads with what changed
  since your last visit, and a chief-of-staff pass proposes skills and rules
  it needs (ADR-0027, ADR-0028, ADR-0029).
- **Boot screen**: the window paints the mark and one line before the bundle
  parses, then real start-up checks replace it (ADR-0033).

### Changed
- **Needs you** combines Inbox and Work into one place, with Needs you, In progress, and All work filters. Decisions and blockers come first, followed by unread replies and channel updates.

### Fixed
- The status-bar menu says **About**. Members without a photo show a profile placeholder icon.
- Quick Chat no longer repeats the main startup checklist or full DM controls. Interrupted replies remove the old thinking placeholder and show one inline Retry state.
- Interrupted requests no longer keep spinning after a restart; their history and unfinished task states remain, with a clear retry message.
- The sign-in screen includes the Squad logo and fills the window without a lower gray bar. Account authorization identifies Squad through the shared device sign-in contract.
- Local Mac builds sign the complete app bundle so notification permission can recognize Squad.
- Failed update checks no longer claim the app is up to date. Installer selection matches your platform and verifies the release checksum; Windows runtime executables are excluded.
- Opening a member profile keeps the top-left logo below the window controls.
- The attention count includes waiting approvals; marking updates read clears DM and channel unread state while keeping unresolved decisions visible. Handoff reviews open the selected task.
- Route plug-ins could load twice on a cold bridge, which made every feature
  handle each event twice (duplicate notifications and audit rows).
- Tailwind only scanned four component directories, so styles used by newer
  features were never generated.
- The form-control font reset was unlayered and overrode every utility, so
  fonts and sizes never applied to inputs and textareas.
- A local `tauri build` bundled whatever runtime happened to be staged, so a
  desktop build could ship the previous release's server.
- CI's release dry run never fetched the vendored Autohand CLI and failed on
  every platform.
- Designing a member always timed out, so every custom role came back from the
  deterministic fallback with generic skills however good the description.
  The designer was waiting on MCP servers it cannot use; it now gets none, is
  warmed when the screen opens, and starts each draft with a clean
  conversation (ADR-0036).
- The draft asked a model for a brain-card field the app has no place for and
  never asked for three it does, so three of a designed member's seven fields
  were boilerplate.
- A new member introduced itself and then told you what *you* do, because the
  brain card is written to the member as "you" and was quoted verbatim.
- Designing a member was dead in the installed desktop app: the route imported
  a file the app does not ship, so the loader skipped it silently. A check now
  walks the bridge's import graph.
- The Work page (formerly Mission Control) forced a light palette in dark
  mode, so it rendered white inside a dark app.
- Skill installs and failures were filed as memory proposals needing a
  decision, which buried the Inbox under rows that needed none.
- The new-member page scrolled itself away from the answer, so the line saying
  whether a model or your description designed the member was never seen.
- A deleted member came back on the next launch. Deleting removed it from
  storage, and the seed list read "missing from storage" as "never seen" and
  added it again (ADR-0038).
- **Onboarding knows about git.** Picking a folder now says whether it is
  tracked and who commits there will be from. An untracked folder offers to
  start tracking, so nothing a teammate changes is unrecoverable (ADR-0050).
- **Replay actually replays.** Every action on a Work row was a link that
  added a query parameter and did nothing. Replay re-runs the failed work; the
  rest say where they go (ADR-0049).
- **A member remembers what it learns.** Memory entries were stringified on
  save, so a member proposed the same lesson every hour forever (ADR-0048).
- **The start-up screen wears the product.** The window you see while the app
  boots now carries the mark and the Autohand typeface on the same background
  as the app, so nothing flashes at the handover, and it says how long it has
  been waiting and when it gives up (ADR-0047).
- **Squad is the roster, Work is the log.** The Squad page spent more than
  half the first screen before showing a member; it now takes the Work page's
  layout, fits one screen, and reads the same at every width. The recent-task
  lines moved off it, because Work already owns them, and Work drops its
  duplicate roster in return (ADR-0045).
- Green now means state and nothing else. Buttons are neutral, so a colour on
  screen carries one meaning instead of three (ADR-0044).
- The setup guide moved out of the account menu into Settings, where you can
  run it again whenever you like (ADR-0043).
- Right-clicking no longer offers the webview's Back and Reload. Text fields
  keep their menu.
- The Save button on a new member is neutral while there is nothing to save,
  instead of a bright accent you cannot press.
- A tool permission you changed no longer snaps back. Opening a member's chat
  posted a warm-up that named the member but described nothing about it, and
  the bridge used that to rewrite the member's permissions with empty allow,
  ask and block lists. Editing the member's config.json by hand had the same
  fate, because that file is generated from the app's record (ADR-0041).
- The `skill`, `find_agent_skills` and `install_agent_skill` tools were
  blocked at every autonomy level, so no member could use a skill it had.
  Using and finding skills is now allowed, and installing one asks (ADR-0041).
- The window can be dragged from anywhere along the top band, on every page.
  Dragging used to depend on whichever header a page rendered, so it worked
  only on slivers and not at all on a member's Permissions page. Content also
  no longer starts under the traffic lights (ADR-0040).
- Skills you already have in `~/.autohand/skills`, `~/.claude/skills` or
  `~/.agents/skills`, and the same folders in your workspace, are now found
  and installed. They used to be invisible, so a member asking for one failed
  with "not found in Skilled catalog" (ADR-0039).

## [0.1.5] - 2026-09-24

### Added
- First run ends in a conversation: point at a folder, meet a teammate
  suggested from what the folder contains, and open the chat with the first
  message already drafted.
- Squad recruiting: when a channel's project needs a role nobody in it covers,
  that member asks to join. Only you see the request; Add or Not now. On by
  default (Settings → Chat → Squad suggestions).
- Folder profiles (`POST /api/workspaces/profile`): languages, frameworks,
  and needs detected from marker files and dependencies.

- Native desktop app (Tauri 2): system-webview window, menu bar (File › New ›
  Agent / Channel, View › Inbox / Agents / Channels / Mission Control), tray
  with account, plan usage gauges, members, and service controls.
- Installers for macOS (Apple Silicon and Intel), Windows x64, and Linux x64
  (Debian and AppImage), each bundling Node, the daemon, analytics, the
  `squad` CLI, and the pinned Autohand Code CLI.
- Nightly builds from `main` on the canary channel; Settings → Updates and the
  tray check GitHub Releases for the selected channel.
- Autohand account sign-in from the app (`squad login`), Codex OAuth and
  Claude Code sign-in from the member harness settings, real sign-out.
- Bird-of-Aotearoa member portraits, channel projects, native folder picker,
  member-to-member delegation, channels created by members.
- Composer syntax: `/` commands, `$` skills, `!` shell, `@` mentions with
  presence; queued follow-ups can steer a running reply.
- Warm Autohand Code sessions (follow-ups answer in seconds), OpenTelemetry
  log format for every runtime component.

### Changed

- Channel presence is one living line under the composer ("Iris, Noah and 2
  others are thinking…"); replies appear when they start instead of as
  placeholder rows.
- A member that keeps producing events is never cut off: the chat timeout is
  an inactivity window with a 45-minute ceiling.
- Autohand Sans and Autohand Mono ship with the app; no font CDN.
- Chat, channel, execution panel, and inbox surfaces redesigned; the inbox
  badge clears with "Mark all read".
- The device sign-in page names the product "Autohand Desktop".

### Fixed

- Fresh desktop installs no longer require the legacy tray binary.
- The desktop title bar no longer shows the window behind the app.
- Channel composer send button is no longer covered by the feedback button.

## [0.1.4] - 2026-08-31

- Release pipeline fixes for the Windows installer smoke test; runtime
  binaries, portable archives, and installer manifests for all four targets.

## [0.1.3] - 2026-08-31

- Upload macOS installer assets from the release workflow.

## [0.1.2] - 2026-08-31

- Installable desktop release pipeline with signed and notarised builds when
  credentials are present.

[Unreleased]: https://github.com/autohandai/squad/compare/v0.1.29...HEAD
[0.1.29]: https://github.com/autohandai/squad/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/autohandai/squad/compare/v0.1.26...v0.1.28
[0.1.27]: https://github.com/autohandai/squad/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/autohandai/squad/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/autohandai/squad/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/autohandai/squad/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/autohandai/squad/compare/v0.1.21...v0.1.23
[0.1.7]: https://github.com/autohandai/squad/compare/v0.1.5...v0.1.7
[0.1.5]: https://github.com/autohandai/squad/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/autohandai/squad/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/autohandai/squad/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/autohandai/squad/releases/tag/v0.1.2
