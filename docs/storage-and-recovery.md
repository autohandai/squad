# Where Squad keeps your work

Squad's local service runs on the host computer. Opening the desktop window
or a paired browser reads that service. An internet connection to a cloud
backup is unnecessary for this step. Access to the local service and a
verified Squad are required. A browser cache alone cannot authorize a session
or reconstruct a missing dataset.

| Data | Authoritative copy | What the window keeps |
| --- | --- | --- |
| Theme, layout, language and sidebar choices | This device | Small browser preferences. Some apply across accounts. |
| Members | The selected Squad’s registered member in `channels.json` | An owner-scoped roster with local view choices. A new verified profile supersedes older browser fields. |
| Channels | The service’s `channels.json` | Names, settings and read positions. |
| Current direct conversations | The service’s `browser-state.json` with a revision | Messages in memory. The window may save a recovery draft while a write is outstanding. |
| Previous direct chats | The service’s saved chat records | Summaries, then the requested conversation when opened. |
| Channel messages and threads | The service’s `channels.json` | The open snapshot in memory, with pending edits available for recovery. Attachments live separately. |

The member record used to launch an engine can include local runtime details.
The registered member and its profile revision govern edits, engine and
permission choices. A stale browser cannot grant itself new access. A backup
or old runtime file is not a second settings editor.

## What affects startup

The window checks the selected account and reads the roster, channels and
current conversations together. With preferences alone, it waits for that
read before showing the roster. Keeping member view choices makes the
sidebar familiar after verification. Caching complete conversations adds
parsing and quota costs without removing the verification step. Squad now
passes the first responses directly to the window. Large histories still
take time to read. It does not fetch only the current channel.

## If the browser runs out of space

1. Squad frees replaceable history caches before displacing member data.
   A setting that still does not fit can stay in memory for this window.
   A cache eviction needs no action when the service has saved the work.
2. If the service cannot save a conversation, the window tells you. Use
   **Download local conversation draft** before closing or reloading when
   the warning says the only copy is in this window. Keep that file private.
   Settings › Backups offers a preserved draft when one was recovered.
3. A partial browser roster or missing local messages do not establish data
   loss. Older versions could run out of quota while writing the cache. One
   visible local member out of thirteen cannot tell us which write failed.
   Reopen the correct account and Squad, check the member in the directory,
   then open its conversation. Verify a backup before making changes.

To correct just one member, open its profile, choose its work folder and save
its settings. To start a fresh conversation, use **New chat** for that member.
There is no per-member browser-cache reset button. Clearing all site data or
resetting the Squad affects much more than one member and can lose a draft.
