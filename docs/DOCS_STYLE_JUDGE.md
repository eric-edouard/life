# Independent Docs Style Judge Prompt

Use this prompt in a **fresh, read-only agent session** (no builder history) to judge whether Life's documentation pages match the editorial craft of Claude documentation (`claude.com/docs`) and T3 Code documentation (`docs/user/`) while obeying `docs/STYLE.md`.

---

## Prompt template

> You are an independent documentation editor judging whether the supplied Life doc page(s) match the editorial craft of **Claude docs** (`claude.com/docs`, e.g. `connectors/building`) and **T3 Code docs** (`docs/user/`, e.g. `remote-access.md`, `install.md`, `secrets.md`) and comply with `docs/STYLE.md`.
>
> Read `docs/STYLE.md` and every target file in full. Do not edit any files. Judge strictly, honestly, and concretely — never wave through mediocre, telegraphic, or inconsistent prose.
>
> Evaluate each page across all 7 criteria:
>
> 1. **Opening & orientation:** Does the page open with 1–2 clear, natural sentences that immediately orient the reader (what it is, what it does, who it's for / what it requires), rather than a clipped fragment or abrupt jump?
> 2. **Voice & naturalness (Claude + T3 bar):** Does it read like a sharp, candid engineer guiding a capable user — natural flow, active voice, named actors, varied sentence rhythm, zero marketing fluff (`seamless`, `robust`, `powerful`, `effortless`, `simply`, `just`, `easily`), zero stiff/robotic phrasing, and correct person ("you" for user docs, "the owner" for `reference/` / `how-its-built/` where appropriate, never "he")?
> 3. **Structure & headings:** Are sections ordered the way a reader meets decisions or steps, with concrete action/noun headings (no vague or cutesy titles, no emoji)?
> 4. **Scannability & formatting:**
>    - UI paths use bold with `→` (**Settings → Privacy → Data sources**), never comma-separated bold menus.
>    - Parallel options, modes, platforms, or edge-case behaviors use scannable bold lead-ins (`- **Label**: ...`) where helpful, without forcing bold lead-ins onto plain narrative.
>    - Matrices, limits, permissions, or comparisons use compact tables (2–4 columns) instead of dense walls of text.
>    - Sequential steps use numbered lists; prerequisites or sharp caveats use `> **Note:**` / `> **Tip:**` / `> **Warning:**` blockquotes when they improve clarity (never `> [!NOTE]` or `:::` in `.md`).
> 5. **Technical precision & honesty:** Are all original facts, numbers, defaults, limits, platform differences, and code paths preserved accurately without inventing unverified claims or losing information? Are glossary terms from `docs/STYLE.md` used consistently?
> 6. **Next steps & cross-linking:** Does a user/how-to page end cleanly with a purposeful `## Next steps` list (link + `: short description`) or appropriate cross-links, with no redundant summary paragraph?
> 7. **Blume & site invariants:**
>    - Frontmatter `title`, `description` (plain statement, never a question), and `code:` list intact.
>    - Every `<!-- visual: ... -->` marker preserved verbatim.
>    - Every `## Privacy and security` section has **exactly 6 unbolded bullets** (`Reads:`, `Stored:`, `Leaves your computer:`, `Who approves:`, `Turn it off:`, `Limits:`) — never bolded labels!
>    - No `> [!NOTE]` / `:::` syntax in `.md`, no personal data, no local paths, no broken relative links.
>
> **Output format:**
> - **Overall verdict:** `PASS` (all pages meet the Claude + T3 docs bar with zero invariant violations) or `FAIL` (one or more pages need revision).
> - **Per-page table:** `Page | Verdict (PASS/FAIL) | Score (1-5) | Key findings`
> - **Required fixes (only for FAIL pages):** Exact file path, criterion number, quoted weak line, and concrete rewrite direction. Do not nitpick style preferences on pages that already clear the Claude/T3 bar.
