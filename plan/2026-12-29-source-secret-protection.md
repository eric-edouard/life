# Protect secrets in existing sources [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/life-vault-protection
PRs: pending

Protect already authorized source text locally before model and agent reads. No scans, extra permissions, prompts, edits to originals, live data or deploy. Synthetic baseline at b2aabbe6: door, safe, verification, Wi-Fi QR, environment API and private key assignments passed unchanged. Plain prose (86 kB) took about 0.55 ms per call. Existing filters remove even benign token and pin lines. Keep their protection. Avoid applying this to serialized requests or instructions.

## Milestones

- [x] Audit existing paths and establish synthetic baselines · D1
- [x] Get independent review of the protection and retrieval plan · D2
- [x] Implement and prove source redaction and safe provenance · D3
- [ ] Verify custody, owner retrieval and cross-platform lifecycle before enabling · D4
- [ ] Review, run hosted checks, land cleared outcomes and report holds · D5

D3 is independently useful. Keep core/redact.ts pure. Extend high-signal credential assignments, prefixed tokens, Wi-Fi, access and one-time codes, recovery and private key labels (including multiline), without returning matches. Preserve surrounding lines, ordinary code discussion, IDs and date/source references. Keep existing card, IBAN and sign-in paths. Protect source titles and quotes before clipping in memory units and search. Check mail header/body splits. Do not change original IDs or alter payment parsing. No new data shape or backfill. Verify allowed and rejected examples, truncation, repeated calls, large inputs, and synthetic source-to-consumer output including title, body and provenance. Compare timings. No claim for unlabeled secrets, split records, historical copies or complete transport coverage. Outbound and agent owners have separate coverage. Revert code to roll back, which loses added protections and cannot restore prior disclosures.

D4 held by agreement. Existing SavedLogins device storage and 1Password sign-in do not give the host authenticated device-only sealing. Evaluate existing platform keys and enrollment first. Before a separate reviewed activation prove seal-only ingestion, owner authentication and biometric reveal on iPhone, Mac and Android, key substitution resistance, lost last device, rotation, replacement, revocation and explicit recovery on both hosts. No host fallback. Original host sources and prior backups remain exposed independently. Only then allow one-time opt-in copies, separate consent for keys and recovery phrases, never OTPs. Use authorized current source refs, dates and safe local categories only, verified service/expiry if available. Recheck deletion, hidden source, revision and expiry on every retrieval, deny stale access. No snippets, logs, exports or agent tools. No durable reference index or UI claims until custody and lifecycle tests pass.

Next: independent review, then synthetic proof and strict PR review with hosted static checks.

Review revision 2. Keep original titles for local unit rules (including Life mail and the 1,500-character OTP rule), mask only at presentation and model boundaries. Test a long verification mail with a standalone code, Life mail exclusion, raw chat, imported and fetch titles (chat-hits, words, open-by-id), quotes, and phone snippets. Redact before excerpting and embedding. Check a synthetic Unicode cut with secrets before, inside and after it on search and model reads, including after passage rebuild. Never rewrite source coordinates before digest checks. Keep passage cache migration separate and held for independent review. Current raw source cache and backups are outside this read-side guarantee. Test with synthetic stores only.

Review revision 3. The outbound owner needs a pure redactSpokenSecrets(text: string): string for new speech boundaries only, before JSON encoding. Keep existing stricter redact callers intact. Share credential recognition, mask bounded inline codes and prefixed tokens while keeping adjacent speech, URLs without credentials, order IDs, "pin this message" and "token budget". Mask ambiguous multiword credentials conservatively. Test mixed speech, ordinary IDs and URLs, multiple values, multiline keys, false positives and idempotence. No routing changes here. The outbound owner tests actual payloads and transport after this lands.

Review revision 4. Also expose redactSpokenTurns(texts: readonly string[]): string[] with 1:1 output, run over the complete authorized sequence before windowing. Carry a bare label to the next value, protect a key block across turns through its end (or remaining turns if unterminated), preserve empty turns, do not flatten or mutate. Test OTP across a window with following speech, password, recovery, empty turns, key blocks, safe control and array parity. No cross-request state or lookup.

Review resolutions for speech. Match inline spans only for numeric PIN, passcode, OTP, 2FA, CVV/CVC, verification, door, safe and French access labels, prefixed tokens and Wi-Fi QR through its unescaped terminator. Keep neighboring sentences. Require assignment or is/est for password, passphrase, mdp, mot de passe, seed/recovery phrase, token and API key, then mask to line end and protect recovery continuations. Test these boundaries and conservative loss. No document-wide numeric scrub in speech. Require a payment label or validation (Luhn card, mod-97 IBAN) for number runs, keep ordinary long and hyphenated order IDs and invalid tracking numbers. Test each. An incomplete first window cannot infer an absent prior label, so require intact ordered input.

Adjacent turn resolution. Carry a trailing code prompt (even without punctuation) through silent turns and mask only leading digits including separated digits. Aborted prompts preserve non-code speech. Carry assignments including is/est for freeform credentials (also Wi-Fi and recovery keys) to the next nonempty line, masking it whole. Continue explicit recovery lists across consecutive lowercase word groups. Preserve empty and whitespace turns exactly through all states, including open key blocks. Preserve speech before BEGIN and after END. Test each, including slicing the result after the label.

Read-side outcome. The shared filter now protects additional credential formats, source titles, excerpts, reaction quotes and local embeddings. Speech callers can protect an ordered sequence before windowing. The existing voice unit reader also retains its strict filter. Focused synthetic proof: 108 tests across nine individual files, including Unicode cuts and rebuild, and changed-file lint passed. About 0.92 ms for the 86 kB prose sample. Scope is recognized formats on these paths. Speech cannot identify every freeform value or an omitted label. Caches, old records and originals are unchanged. No migration or destructive action. Custody and retrieval remain blocked. Next: independent review and hosted checks.

## Release migration matrix, 2026-12-30

Scope covers source redaction, voice memory and recording lookup on macOS and Windows hosts. No new durable shape, settings, key, permission, endpoint, startup job or migration. New derived titles, quotes and model inputs can contain redactions. Keep every supported forward converter and the standard backup and restore checks.

| Starting point or order | Expected behavior and recovery |
| --- | --- |
| Fresh | Start with the normal empty stores. Protection runs on covered host reads without setup. No Vault copies. |
| v1.7.0 through v1.7.5 (production at review) and supported earlier installations or restores | Run existing forward migrations, then the same reads as fresh. Preserve source bytes, corrections, hidden spans, labels, marks, references, saved logins and recovery keys. No cache purge or rewrite. Old indexes, snapshots and previously generated answers can retain sensitive text. A restore can bring that text back. |
| Host first, older iPhone, Mac or Android | Same client contract. Updated host masks covered output. An older voice service without capture timings yields the existing omission for a timed read. |
| Client or voice service first | Same contract. An old host still has the old exposure until updated. Do not claim protection from the client update. |
| Interrupted or retried | Retry the read against current visibility and corrections. No Vault checkpoint or partial copy to recover. Existing migrations retain their own backup and retry rules. |
| Rollback | Reverting these reads loses protection. Previously masked derived text stays masked. Use a release compatible with the stored shape or the tested matching backup path. Never regenerate missing keys or assume a downgrade reverses other migrations. |

Synthetic evidence on 716f9c09e2. Source and unit record definitions and the transcript reader have identical Git blobs at every release from v1.7.0 (same commit as v1.6.2) through v1.7.5 and this revision. Four focused data migration checks passed (128 assertions) covering rollback inventory, frozen v0.14 records and voice marks, and v0.10 transcripts. Phone memory fixtures cover Unicode deletion coordinates and search and model reads before and after rebuild. Recording fixtures cover missing timing, bounded pagination, interrupted visibility and cuts. These checks do not exercise installed upgrades, both mixed binary orders, credential recovery or Windows runtime.

Block release for source mutation, lost corrections or keys, exposed covered values, or a failed supported upgrade or restore. Keep preservation and reveal out of this release pending authenticated enrollment, owner presence, revocation and lost-device recovery proof. No host fallback.

## Voice memory follow-up, 2026-12-30

On c8493d8616 and before #6594, voiceLines drops entire benign pin requests and token sentences. Keep the ordered speech pass before filtering and the strict second pass for memory. Share a pure memory-turn array helper between voiceLines and conversationSummaryPart quote verification. Preserve indices, deletion handling, source refs, and all existing visibility checks. No change to generic callers, voice search, paging scope or outbound speech.

Revision 2. Only when spoken output equals the original, let complete unambiguous English utterances through strict label masking. Use closed grammatical forms with no free text slots. Accept requests to pin ordinary UI objects (imperative or polite modal, article or demonstrative, optional courtesy), transit subjects using or accepting a token, and token budget noun phrases with optional possessive and qualitative status. No arbitrary subject, object, modifier or suffix, even alphabetic. Case, spaces and terminal sentence punctuation are harmless. All other turns use unchanged strict filtering of spoken output. This deliberately sacrifices numeric budgets, arbitrary long IDs, mixed sentences, unfamiliar wording and other languages to preserve existing protections. No vocabulary-based guessing of secret values.

Test through voiceLines with map and message requests, transit and budget variants, short and long orders, genuine numeric and spoken-word PINs, opaque tokens before and after labels including ‘Use huntertwo as a token.’ and ‘alpha bravo is a token.’, mixed labels and masked credentials, multiline carry, split codes, identity and source immutability. Check quote reread matches benign lines and still refuses hidden values. Page boundaries lacking a prior label remain a separate limitation. No changes to permissions, storage, original turns or clients. Revert the code to roll back. Independent review, focused tests and hosted static before landing.
