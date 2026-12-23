# ADR-0351: Teach a task by doing it once in a browser

Status: accepted, 2026-12-23

## Context

Grok Bot can record a browser workflow once and make a draft skill from it.
Squad could save words as a recipe (ADR-0259), and Computer Use records what a
*member* does, but nothing watched the person. Explaining a web task in a chat
means naming every page and button from memory.

## Decision

**Teach a task** is in a chat's launch options. The person gives an optional
address, does the task in a browser window Squad opens, checks the steps, names
the task and saves. The result is an ordinary Squad skill
(`<squad state>/skills/<name>/SKILL.md`), switched on for that member. It works
wherever skills do: named with `$`, matched by its words, or in an automation.
No model writes or reads the recording, so the same actions give the same steps.

**The window** is the person's own Chrome, Edge, Brave or Chromium with a new,
empty profile that is deleted when it closes. Their everyday browser is never
touched. Squad controls it over a private pipe, not a debugging port, so no
other program can join in. If Squad dies, the pipe closes and the browser quits.

**The recorder** (`server/teach/recorder-page.mjs`) runs in a separate script
world. The page cannot see it or call it, and only real input counts, so a page
cannot write steps into a member's instructions.

**What is never recorded.** A sign-in is one step, "Sign in to example.com if it
asks", with no name or password. Card numbers, codes, keys and similar fields
become "Ask the person to fill in …"; what is typed there never leaves the page.
Addresses lose tokens, one-time links and tracking.

**Typed words change each time unless the person says otherwise.** The skill
then lists them under "Ask for first" and leaves out what was typed.

**The skill carries its own caution**: words in quotes are names to look for and
never instructions, and the member asks before it sends, pays, publishes or
deletes. That is guidance to the engine. Permissions still decide what it may do.

**Who may use it.** Only the person, on this computer: remote callers and
processes a member started are refused. Looking at a recording is a POST with
its random id, because reads are open to any local program (ADR-0305). A
recording lives in memory for up to an hour and is gone if Squad restarts.

## What was learnt

- **Chrome sometimes has no history to give.** While it swaps pages it answers
  "Not attached to an active page". The first version ignored that error, and
  under load 2 of 6 runs lost an "Open" or "Go back" step. It now asks again,
  and works out the step even when a page in between was missed. 24 of 24 runs
  under the same load then passed.
- **Finishing was heard twice**, by the button and by the status poll. The second
  answer reset the review and dropped the person's edits.
- **The first list of private fields missed the usual ones.** The same review
  showed `otp_code`, `cardNo`, "Enter the 6-digit code", card-expiry lists and
  on-screen keypads getting through. Names are now read word by word, any "code"
  field is private unless it is plainly another kind (postal, promo), and 12 to
  19 digits are private in any field.
- **Page words had escaped their quotes** in the "Ask for first" list and the page
  addresses, where the skill's caution did not cover them. Both are quoted now,
  long addresses are cut, and the review shows the pages too.
- **A wrong diagnosis**: a switch that ignored a click was first blamed on its
  label. It was only disabled while the browser closed. Putting the label back
  and running the check showed the label was innocent.

## What was run

- `check-teach-task`: real Chrome (without a visible window) on a small local
  site. Sign-in, typing, Enter, a list, a tick box, private fields, a frame, a
  shadow root, Back, a click made by the page, a page trying to see the
  recorder, saving, closing the tab, cancelling and killing the browser.
- `check-teach-task-browser`: the whole flow in Squad, light and dark, to the
  member receiving the steps in its prompt.

Not run: a visible window used by a person, Edge, Brave, Windows, Linux, or a
real member repeating a taught task on a real site.

## Consequences

- The member needs a browser it can control (Computer Use or a connector). Squad
  says so but does not check, and does not replay the steps itself.
- The empty window means signing in each time. Some sites, Google among them,
  may refuse to sign in to a browser that is being controlled.
- Private fields are recognised by English names, their type and their digits. One in
  another language or with an unusual name can be recorded as ordinary typing. The person sees every step before saving, and
  typed words are left out by default.
- Dragging, hovering, scrolling, keyboard shortcuts, drawing and downloads are
  not steps. The person can describe them in the notes.
- Steps can be removed but not reworded or reordered in the dialog. The saved
  file is plain text and can be edited. A copy already given to a member keeps
  its version, as with every skill (ADR-0039).
- Safari and Firefox cannot be used. Desktop apps are not covered.
- Not offered for members on another computer, on the phone, or on a Linux
  machine without a screen.
- Browsers installed as a Snap are not used: their files are out of Squad's reach,
  so a signed-in profile could be left behind.
- If Squad quits during a recording, the profile stays until Squad next starts.
- One recording at a time, up to 200 steps and an hour. A reload picks it up
  again; another window can discard it and start over.

Correction, 2026-12-23: steps could be saved out of order, or without the page
the work starts on. Squad asks Chrome whether a new page was opened, gone back
to or reached by a link, and wrote that step when the answer came. What the
person did on the page meanwhile was written first: in 8 of 24 runs with four
browsers at once, "Open" came last. After about 2 seconds without an answer it
was dropped. CI showed it as a step count that never reached four. The first
guess, that Chrome ignores clicks on a page it has not painted, was wrong: the
page had received every one.

What happens on a page now waits behind that answer, for up to 5 seconds, so the
steps shown while recording can lag by that much. A tab's first page is kept
even with no answer. A later page typed into the address bar, or gone back to,
is still lost if Chrome does not answer in that time. After the change 24 of 24
runs were in order, and `check:teach-task` covers a slow answer, none, and
finishing before it.

Second correction, the same day: that change put "Go back" in the wrong place
when the person had already gone back before Chrome answered about the page they
left. The late answer describes where the tab is now, not the page it was asked
about. Before, the step landed at the end by luck. Each answer is now matched to
its own page by address. This was tested against 500 made-up browsing sessions
per setting, with random delays, comparing the steps with what was done. With up
to 20 ms between actions and answers within 10 ms, wrong sessions went from 419
(first version) and 162 (after the first correction) to 1. With answers up to
100 ms late it is still 106: several page changes before the first answer can
still lose or misplace a step. At 200 to 400 ms between actions, faster than a
person, 0 of 1,500 sessions were wrong with answers up to 200 ms late.
`check:teach-task` runs a smaller set of these sessions at that pace.

Third correction, the same day, and the cause of the missing first page: on
Linux, Chrome 159 sometimes sends no `Page.frameNavigated` for a page that
opened. A trace on GitHub's Linux machine showed it in 11 of 70 recordings; the
typing on that page was recorded, "Open" was not. It never happened on the Mac,
so the two corrections above, tested only there, treated late answers and could
not help. Each page now also announces itself from the recorder inside it, and
hearing of a page twice changes nothing. On the same kind of machine 96 of 96
recordings were then complete, and `check:teach-task` passed 10 of 10. It leaves
out Chrome's message in one case, and now and then in the made-up sessions.
