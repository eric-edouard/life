---
name: files
description: Read, make, fill in or convert documents, spreadsheets, pictures, sound and video on this computer.
---

Life ships `uv` and `ffmpeg`, so this works on a computer with no developer tools. Plain `python3` works on any Mac. On Windows it may only open the Microsoft Store: use the command below. Use a program the owner already has when it does the job better.

Python with any package, nothing installed on the computer itself:

```bash
uv run --managed-python --no-project --with pypdf python script.py
```

The first run downloads Python and the package. Packages that need nothing else on macOS and Windows:

- Read, split, merge or fill a PDF: `pypdf`. Its pages as pictures, for a scan you then look at: `pypdfium2` with `pillow`.
- Make a PDF (letter, invoice, form): `typst`, `typst.compile("in.typ", output="out.pdf")`. It uses the computer's fonts, in any language.
- Word: `python-docx`. Excel: `openpyxl`. Slides: `python-pptx`.
- Pictures: `pillow` (`pillow-heif` for an iPhone's HEIC).
- Sound and video: the `ffmpeg` command.

A message's or mail's file: `fetch` its `msg:` id gives a path to a private copy, removed after about an hour. Copy it before working on it, and never change an original the owner gave you: write a new file beside it.

Look at what you made before you say it is done: render the pages and read them. To send it, put its absolute path in a card's `draft.files`. To save it for the owner, use the folder they named, else Downloads, and say where it is.
