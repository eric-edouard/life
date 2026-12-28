---
paths:
  - "docs-site/**"
  - "docs/**"
---

# Docs

- Read `docs/STYLE.md` before writing or changing any page, title, description, diagram or label. Its "Wording on the public site" is the owner's.
- `docs-site/` is the one description of how Life works. A fact lives on one page; other pages link to it.
- Check every claim in the code before writing it. Where Life behaves worse than a reader would expect, describe what it does and tell the owner; never publish an unfixed security weakness.
- Keep the page's `code:` list matching the files it describes: the nightly docs job finds stale pages through it.
- Diagrams follow `docs-site/src/visuals/README.md`.
