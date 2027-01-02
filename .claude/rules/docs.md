---
paths:
  - "docs-site/**"
  - "docs/**"
---

# Docs

- Read `docs/STYLE.md` before writing or changing any page, title, description, diagram or label. Its voice, formatting, and wording rules mirror Claude docs and T3 Code docs while enforcing Life's invariants.
- For substantial rewrites or new pages, verify the result against `docs/DOCS_STYLE_JUDGE.md`.
- `docs-site/` is the one description of how Life works. A fact lives on one page; other pages link to it.
- Check every claim in the code before writing it. Where Life behaves worse than a reader would expect, describe what it does and tell the owner; never publish an unfixed security weakness.
- Keep the page's `code:` list matching the files it describes: the nightly docs job finds stale pages through it.
- Diagrams follow `docs-site/src/visuals/README.md`.
