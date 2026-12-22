# Publish artifacts at the owner's web address [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/publish-artifacts
Work-Outcome: When the owner asks Life for a page, an agent builds it with working scripts and gives him a public link on his own hostedbyme.app address that anyone can open, and he can have it updated or taken down.

Supersedes the publication, isolation and mini-language parts of `plan/2026-12-20-artifacts.md`.

## Why

An agent asked for a playable page could only make a static draft: `<script>` was refused and public hosting was a constant `false`. That gate waited for proof that a same-user agent cannot reach the publisher, which neither macOS nor Windows can give. The owner's ruling of 22 Dec 2026 replaces it: his request for an artifact is the OK to publish it, the old gate and its code go, and the agent judges whether a page holds private details. If it does, Life shows it in the app first and asks.

## Verified

- The address already reaches the connector's public port from the internet: valid certificate, `/` 404, `/mcp` 401, 20 requests at once answered (slowest 2.5 s, sent from the Mac itself).
- Measured on 22 Dec 2026 against a local server with the exact header below, in WebKit and Chromium, same result in both: scripts, canvas and Web Audio run; origin is `null`; storage, cookies, outside and same-host fetch and service workers fail; the server saw no request. In-page, plain and new-tab links all work, and the page a link opens is an ordinary one with no opener.
- Serving today's wrapper (the page inside a `srcdoc` iframe) was measured too and rejected: in Chromium a click on `href="#section"` replaces the page with an error, because the link resolves to the wrapper's own address and `frame-src` blocks it.
- An assignment's own `said` is not proof of the owner's words: a normal handoff leaves it empty, and a tapped Start can fill it with Life's own goal text. The words handed to a worker are the `ask.told` ones that `readForwardedOwnerAsk` checks.
- The connector's code sets no cookie and sends no CORS header, so a page on the same hostname has no session to ride.

## Shape

**Page.** The store, the manifest, `wrapper.html` and its sandbox tokens keep their stored shape, so no stored record needs converting, and older phone apps and a rolled-back host still open new drafts (an older phone app shows them with scripts off). `sharePreview: { mode: "generic" }` is still written. What changes is `document.html`:

- `html`: a fixed prefix (doctype, charset, viewport, CSP, the chosen theme's CSS) followed by the author's source. The parser merges the author's own `<html>` and `<body>` attributes. Scripts run.
- `markdown`: rendered as today, `script-src 'none'`.
- Both go through one small `HTMLRewriter` pass that inlines supplied assets into `img[src]` by path, and adds a warning for each remote `script[src]`, `link[href]`, `img[src]` and CSS `url()` or `@import`, which the CSP will block. It removes nothing.

The CSP and the sandbox do the protecting, so the tag, attribute and expression filters go.

**Publication.** `ARTIFACTS_DIR/published.json`: token → `{artifactId, revisionId, publishedAt}`, written whole under the store's existing lock, read without it. The token is 128 random bits (32 hex).

- `publish_artifact {artifactId, revisionId?, said | ask}` publishes the latest revision by default. Published already: the same link shows the new revision. With the lock released it fetches its own link once (10 s) and returns `{url, isReachable}`, true only when the answer carries that revision's digest, so an agent never presents a dead link, or another page, as live.
- `take_down_artifact {artifactId, said | ask}` removes the entry. The next request is a 404.
- Both need a full-power turn and the owner's own words, by role:
  - main session: `said` quoted from this very turn, neither stopped nor a tap (`requireFullMainTurn` and `hasCurrentTurnQuote`, already in `artifact-tools.ts`);
  - worker: `ask`, the id of an ask the main session handed to this assignment on its current subject, checked by `readForwardedOwnerAsk`, and only one that came from his thread (`entry` present). A tapped Start on work already held also arrives as a told ask, with Life's goal as its words and no entry: refused. The worker already has the id in its packet.
- The address is the web address's own (`web-address/state.json`), never a custom connector origin. None yet, or connector off: refused in plain words, with the private preview still there.
- `read_artifact_context` replaces its blocked-publishing fields with the address and, on each recent draft, its live `url` and published revision, so a later turn can update or take down.

**Route.** `GET /p/:token`, one new `public` row in `PUBLIC_PORT_ROUTES`. It answers `document.html` itself, no frame, after the store's digest check, with the owner's footer added after it when he has one. Anything else is the same 404. Headers: `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;` (no `allow-scripts` for markdown) ` frame-ancestors 'none';` plus the document's own CSP (`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`, or `'none'` for markdown; `img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`), `nosniff`, `no-referrer`, `no-store`, `noindex`, `x-frame-options: DENY`, and `x-life-artifact-digest`, which the self-fetch compares. No `cross-origin-opener-policy`: an opened link already gets no opener (measured). The wrapper's light/dark switch is not on the public page, which follows the visitor's device.

**Phone preview.** Page scripts on for `html` drafts only, still a non-persistent web view with every network load blocked, plus the WebRTC lockdown `RichVisualWebKit` already uses. The phone's own copy of the mini-language goes.

**Telling agents.** Tool help says what a page can and cannot do (inline scripts, canvas and Web Audio yes; storage, network, media files and anything remote no), to publish when he asked for a page, and to return the private preview and ask first when it holds private details of his or anyone's that he did not clearly mean to share.

## Who can reach it

| Input | Result |
|---|---|
| Main session, quoting this turn | publishes |
| Main session on a stopped or tap turn, or quoting an earlier ask | refused |
| Worker, with an ask of his handed to it | publishes |
| Worker, with an ask handed to another assignment | refused |
| Worker moved to another Matter, with an ask of his from before the move | publishes: he said it, to this worker. Where work counts only from a date he set, an ask from an older subject is refused as everywhere else |
| Worker on work he only tapped Start on, new or already held | refused: the goal is Life's text, not his words |
| Worker on work Life opened (known person's message, observer) | refused: no words of his |
| `reads` turn (a stranger's message) | tool not offered; refused |
| Paired agent app, connector, phone tap | no such tool |
| Visitor with the link | the page, sandboxed |
| Visitor guessing or after a take-down | 404 |

## Deleted

`artifact-publication.ts`, `artifact-static-reader.ts`, `artifact-interactive.ts`, `artifact-sanitize.ts`, `artifact-allowed-markup.ts`, their tests, the publication and signed-authorization schemas in `artifact-wire.ts`, `PUBLIC_ARTIFACT_HOSTING_ENABLED` and its reason, `ArtifactInteractiveRuntime.swift` and its tests. `defaultShareDays` and `sharePreview` stop being offered to agents and stay readable in stored files (step 1 of the two-step sunset in `.claude/rules/memory.md`).

Docs changed with it: `SECURITY.md`, `AGENTS.md` ("Life serves no page"), `.claude/rules/acts-and-sends.md`, glossary, product, operations.

## Not building

Expiry, readable addresses, link-preview cards, visit counts, a publish screen, saved data on pages, a private-detail detector. None was asked for.

## Accepted limits

- A link works only while the computer is awake, online and its connector is on.
- The quote proves the owner spoke, not that he asked to publish. The agent judges that, as with `sendNow`. A rogue same-user agent could publish.
- A page shares its hostname with the connector's sign-in pages, and can send its visitor to any other site, as any web page can.
- Visitors' addresses are visible to the relay as today.

## Checks

- Route: published, unknown, malformed token, taken down, tampered file; exact headers; admission test lists the public row.
- Tools: every row of the table above, the worker rows through a real `forward_owner_ask_to_agent` handoff; reachable and unreachable self-fetch; no address.
- Page, in real WebKit and Chromium against the real route: a synthetic scripted game and a markdown report. Scripts and audio run; storage and network fail; `#section`, `[plain](https://…)` and new-tab links work; each kind of remote file gives its warning.
- Phone Kit: scripts run for `html` and not for `markdown` or the outer page; fetch, image, WebRTC and navigation stay blocked.
- After landing: a page from another network, and sound on a real iPhone.

## Milestones

- [x] Plan review passes · P1
- [x] Server: page, route, tools, deletions, docs · P2
- [ ] Phone preview runs scripts · P3
- [ ] Independent security review clear and landed · P4
- [ ] Live proof on another network and an iPhone · P5
