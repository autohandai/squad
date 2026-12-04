# ADR-0325: Photos and files from the phone, in sealed chunks, into the desktop's attachment store

Status: accepted on `lane/attachments`, 4 December 2026. Related: squad-mobile
ADR-0043 (the phone's half), ADR-0036 and ADR-0041 there (share extension,
outbox), ADR-0228 (routes), ADR-0163 (transcripts any window can read).
Phone contract 0.17, capability `attachments`.

## Intent

What the person wants: share a screenshot, a photo, a PDF or a text file from
any app on the iPhone (or attach one in a member or group chat) and have the
member on this Mac actually read it: images as images the model sees, PDFs
and text as files at a path it can open.

Done, from their side: the member's reply shows it saw the file; nothing is
sent twice when the network drops halfway; an old phone or an old Mac keeps
working exactly as before.

Proof planned and run: unit checks for validation and assembly; the whole
path on a real bridge (a paired phone, sealed packets on the local route,
the member's engine receiving the file) with the bytes compared by SHA-256.

## Context (what was there)

- **The phone host took text only.** `message` and `group.message` parse
  `memberID.extend({ text }).strict()` (`server/mobile/adapter.mjs`), so any
  extra key was refused.
- **The desktop already sends files to members.** `POST /api/attachments`
  (`server/routes/attachments.route.mjs`) keeps raw bytes under
  `<squadStateDir>/attachments/<id>.<ext>` with a JSON sidecar, 25 MB a file
  (`src/lib/attachments.js`). A queue item and `/api/runs` carry references
  (`{ id, name, … }`); `resolveAttachments` re-reads only files this bridge
  stored, never caller paths, and each engine gets them its way:
  Codex `--image <path>`, Claude SDK image and document blocks, Autohand
  Code `images` plus `context.files`, ACP image/resource blocks, and every
  prompt an `<uploaded_files>` block naming the paths
  (`server/attachments.mjs`). Reusing this means one store, one set of
  engine rules, and the desktop showing the same files.
- **A phone packet is at most 128 KiB on the wire, on both routes.** The
  local host refuses a larger body (`server/mobile/http.mjs`,
  `size > 128 * 1024` → 413); the relay Worker reads its body with
  `body(request, schema)`, whose default limit is also 128 KiB
  (`services/squad-api/src/http.ts`), and holds a packet 25 s at most
  (`mobile-relay.ts`). The sealed field may be 2.8 MB, but the request
  around it may not. So a photo cannot ride in one `message`.
- **Packets are handled one at a time** (`service.packet` → `serial`), at
  most 16 waiting; anything with an effect keeps a receipt (10,000 at most
  per computer).
- **The transcript didn't say what was attached.** `beginChatRun` kept the
  prompt but not the attachments, so `/api/members/:id/transcript` (what
  `conversation` reads) had no way to show a sent photo.

## Decision

1. **Three commands, capability `attachments`**, advertised with
   `snapshot.attachmentLimits = { maxBytes: 25 MB, maxFiles: 10,
   chunkBytes: 65536, kinds: [image, pdf, text] }`:
   - `attachment.begin { uploadID, name, contentType, size, sha256 }` →
     `{ uploadID, received, size, chunkBytes, attachment? }`. A zip, an
     Office file or a video is refused here, before a byte travels.
   - `attachment.chunk { uploadID, offset, data }` (base64, ≤ 64 KiB) →
     the same shape. A part already there is acknowledged and not written
     again; a part past a gap is ignored, and `received` tells the phone
     where to carry on.
   - `attachment.finish { uploadID }` → the same shape with `attachment
     { id, name, mime, kind, size }`. It checks the size and SHA-256,
     **sniffs the bytes** (PNG, JPEG, GIF, WebP, PDF; text is UTF-8 with no
     NUL byte), refuses anything else (HEIC with "update Squad on your
     iPhone", video, zip, binaries), names the file by what it is
     (`IMG_0420.HEIC` that is a JPEG becomes `IMG_0420.jpg`), and stores it
     through `POST /api/attachments`, the desktop's own route.
2. **Idempotent by the phone's upload id, not by receipts.** The three
   commands are not receipt-protected: 400 chunks of a 25 MB file would use
   4% of the 10,000-receipt store each. Each step is safe to repeat on its
   own: begin resumes, chunk acknowledges, finish answers with the same
   attachment. The staging record is kept per device (a phone can't add to
   or name another phone's upload).
3. **Staging** in `<mobile dir>/uploads/<sha256(deviceID)>/`: a `.part`
   file written at its offset and a small JSON. At most 12 unfinished
   uploads and 120 MB per phone; an unfinished upload goes after a day, a
   finished record after 14 days (its file stays in the attachment store).
4. **Messages name files by id.** `message` and `group.message` take
   `attachments: [id]` (≤ 10) with `text` now optional when there are
   files; the text is then the desktop's own `attachmentOnlyPrompt`
   ("Please review the attached file: …"). A message may only name files
   its own phone uploaded. A direct message puts the references on the
   queue item (the dispatcher already passes them to the run); a group post
   puts them on the channel message and passes the ids to every `/api/runs`
   it starts.
5. **The transcript keeps what was attached.** `beginChatRun` stores
   `attachments` (references, never bytes or paths), run history persists
   them, the transcript puts them on the person's message, and the phone's
   `conversation` and `group.conversation` show `{ id, name, mime, kind,
   size }`. No path on this computer reaches the phone.
6. **Chunk size 64 KiB.** Sealed and wrapped for the relay, with every `/`
   escaped as Swift's `JSONEncoder` does, the largest chunk is 120,788 bytes
   of 131,072 (measured below). Bigger chunks would not fit; smaller ones
   cost round trips.

## Consequences

- **Old phones and old Macs keep working.** Text-only `message` and
  `group.message` are unchanged; a phone shows the attach button only when
  the snapshot has the capability; a phone that sends ids to a computer
  without it gets "This request is invalid. Update the Squad iOS app" from
  the strict parse, which it shows as a refusal.
- **The relay was not measured.** It needs a deployed Worker, and this lane
  must not deploy. Each chunk is one round trip through Cloudflare; a 2 MB
  photo is 32 of them. No relay change was needed: 64 KiB fits its limit.
- **Files a message never named stay.** A share extension can upload and
  then fail to send the message; the file stays in the attachment store
  like a desktop attachment that was removed before Send. Nothing cleans
  the store; that is as it was.
- **Videos, Office files, zips and HEIC are refused.** The desktop accepts
  more (Office, video up to 25 MB); from a phone the allowlist is images,
  PDF and text because those are what every engine can read, and HEIC is
  converted on the phone because the engines' image inputs don't take it.
- **Member replies that make files** are not exposed: the transcript has no
  field for files a member wrote, so the phone shows the reply text only.
- **Throughput**: every packet is handled in turn with everything else the
  phone asks; a large upload makes other requests from that phone wait a
  little (each chunk takes milliseconds on the local route).
- The fixture engine in `scripts/lib/mobile-fixture.mjs` now also writes its
  arguments to `<turns>.args`, so a check can see what an engine received.

## Evidence

- `node scripts/check-mobile-attachments.mjs` (added to `check:mobile`):
  sniffing and the allowlist (HEIC, video, zip named `.md`, Mach-O, invalid
  UTF-8, NUL bytes refused; a JPEG named `.HEIC` stored as `.jpg`; no
  folders in a stored name); assembly (begin twice resumes, a retried chunk
  is not written twice, a chunk past a gap is ignored, another phone can't
  add to an upload, finish twice stores one copy, a changed SHA-256 is
  dropped, too large for what it announced, 12 open uploads per phone); the
  largest chunk is 118,885 bytes on the wire, 120,788 with Swift's escaped
  slashes, of 131,072; then on a real bridge (`startMobileFixture`, the
  local route, sealed packets): a 320×240 PNG (230,738 bytes, 4 chunks) and
  a PDF uploaded, `message` with both ids, retried with the same receipt,
  an id not uploaded by this phone refused; the fixture Codex engine ran
  with `--image <attachments>/….png` whose SHA-256 equals the phone's
  bytes, and the prompt's `<uploaded_files>` named the PDF at a path with
  the same SHA-256; `conversation` lists both by name, kind and size and no
  path; an attachment-only message is sent as "Please review the attached
  file: …"; a group post reaches both members with the PDF and shows it on
  the post. A 4 MB file took 64 chunks in 0.49 s on the local route
  (8.2 MB/s).
- `bun run check:mobile` in full: exit 0 (every earlier mobile check, then
  this one).

## What was learnt

- The packet schema allows a 2.8 MB sealed field, which reads like room for
  a photo in one `message`. The request around it is capped at 128 KiB on
  both routes, so only the body limits decide the chunk size; the schema's
  number is not the one to design to.
- Receipts looked like the obvious way to make uploads idempotent, until
  counting them: one per chunk would fill the 10,000-receipt store with a
  few dozen files. An upload id the phone keeps does the same job without
  storing every reply.
- The desktop's files reached the engine but not the transcript: the run
  kept only the prompt, so "did my photo go?" had no answer on any window
  but the one that sent it. Keeping references on the run fixed it for the
  phone and for other windows alike.
- `bridge.upload` could not send headers, and `/api/attachments` needs
  `x-file-name`; it now takes extra headers. The first real-bridge run of
  the group part failed with "Choose at least two different members": a
  group chat needs two, so the check adds a second member.

### Integration with wrist replies and scheduled jobs

The Watch and iPhone share a device ID. Adding attachment IDs to the existing
message command would also let a Watch forward a previously uploaded phone
file. Wrist replies keep their text-only contract. The mobile Watch check
covers the parameter boundary alongside its existing command allowlist.

The first integrated attachment check timed out twice while the fixture member
was still running. A traced run completed the first reply after 14.474 seconds,
past the original ten-second deadline. The check now waits up to 45 seconds
for that observable result. For group chat it counts distinct engine calls
that received the PDF. Counting occurrences of the prompt could mistake one
invocation that quoted it twice for two members receiving the file.
