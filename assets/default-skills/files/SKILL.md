---
name: files
description: Read, make, fill in or convert documents, spreadsheets, pictures, sound and video on this computer.
---

Life ships `uv`, `ffmpeg`, `magick` (ImageMagick) and the PDF tools `pdftotext`, `pdftoppm` and `pdfinfo`, so this works on a computer with no developer tools. Plain `python3` works on any Mac. On Windows it may only open the Microsoft Store: use the command below. Use a program the owner already has when it does the job better.

Python with any package, nothing installed on the computer itself:

```bash
uv run --managed-python --no-project --with pypdf python script.py
```

The first run downloads Python and the package. What to use, with packages that need nothing else on macOS and Windows:

- Read a PDF: `pdftotext -layout in.pdf -`. Its pages as pictures, for a scan you then look at: `pdftoppm -png -r 150 in.pdf page`. Split, merge or fill it: `pypdf`.
- Make a PDF (letter, invoice, form): `typst`, `typst.compile("in.typ", output="out.pdf")`. It uses the computer's fonts, in any language.
- Word: `python-docx`. Excel: `openpyxl`. Slides: `python-pptx`.
- Pictures: `magick` for JPEG, PNG, WebP, GIF, BMP and ICO. Life's copy refuses every other format and web addresses, as these files often come from strangers. Others: `pillow` (`pillow-heif` for an iPhone's HEIC).
- Sound and video: the `ffmpeg` command.

A message's or mail's file: `fetch` its `msg:` id gives a path to a private copy, removed after about an hour. Copy it before working on it, and never change an original the owner gave you: write a new file beside it.

Look at what you made before you say it is done: render the pages and read them. To send it, put its absolute path in a card's `draft.files`. To save it for the owner, use the folder they named, else Downloads, and say where it is.
