# A file an agent makes opens on the phone [IMPLEMENTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/open-made-files

## Objective

"Make me an Excel file with my rent", "write this declaration as a PDF": the answer shows the file, a tap opens it, and
it can be shared from there, on iPhone, Mac and Android. Nothing is published.

## What happens today

On a clean made-up Life a real model made both files well. The answers linked them by their path on the computer
(`[Rent 2026.xlsx](/…/Downloads/Rent 2026.xlsx)`), which a phone can't open. An agent can show only pictures
(`keep_picture`, a `pictures` block). A card can carry a PDF or a picture (`reviewFiles`), a plain result nothing else.
The owner meets this too.

What exists: bytes kept beside his ask files and served to his own apps alone (`GET /files/<id>`, live while an entry
names them, gone with it), and a file page on each phone that shows PDFs and Office documents and shares them.

## Change

- One tool, `keep_file`, replaces `keep_picture` everywhere: any regular file the agent can read (never a folder or a pipe), with no
  size limit beyond the disk's, as today. An image gives back the `pictures` block as today; anything else a new `files` block. Same
  rules: full turns only, his own Life only, ownership recorded for cards.
- `life:files` (catalog 8): 1 to 10 of `{file: "file_…", name}`. Life adds the size and type when it sends the answer, and drops a
  file whose bytes are gone. An app that can't draw the block, or a block with no file left, gives the names in words.
- An entry's `refs` holds each file, so serving while it streams, deletion and the hourly sweep work as for a made picture. The
  phones keep a downloaded copy only while an answer shows it, so both read the new block there too.
- Drawn with the chip his own attached files already have (`SentFiles` on iPhone, Mac and Android), one row per file; a tap opens
  the existing file page.
- The tool's own help and the standing words on made files say when to use it. No prompt version changes.

Plan review (31 Dec 2026, reshape) taken: names in words, serving any type, regular files only, the phones' holds, the catalog
bump. Not taken: an ownership check on the block. A made picture has none, the id is the hash of the bytes, and only his own app
is ever served.

Rejected: publishing a page for each file (leaves the Mac); making path links open (any path in any text would become readable);
mailing it (needs an account).

## Guard

`scripts/e2e/everyday-asks.ts`: a clean made-up Life in a macOS sandbox, a real model, made-up asks of the kinds the owner makes most,
each with what must be true at the end. It shows this change working and is run before each release from the owner's
Mac (hosted runners hold no key). The parts that need no model stay in `everyday-requests.test.ts`.

## Milestones

- [ ] An answer carries a document his own apps can fetch · F01
- [ ] iPhone, Mac and Android draw it and open it · F02
- [ ] The everyday asks run before a release · F03
