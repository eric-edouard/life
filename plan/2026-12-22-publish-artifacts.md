# Publish artifacts at the owner's web address [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/publish-artifacts
Work-Outcome: When the owner asks Life for a page, an agent builds it with working scripts and gives him a public link on his own hostedbyme.app address that anyone can open, and he can have it updated or taken down.

Supersedes the publication, isolation and mini-language parts of `plan/2026-12-20-artifacts.md`.

## Why

An agent asked for a playable page could only make a static draft: `<script>` was refused and public hosting was a constant `false`. That gate waited for proof that a same-user agent cannot reach the publisher, which neither macOS nor Windows can give. The owner's ruling of 22 Dec 2026 replaces it: his request for an artifact is the OK to publish it, the old gate and its code go, and the agent judges whether a page holds private details. If it does, Life shows it in the app first and asks.

## Verified

- The address already reaches the connector's public port from the internet: valid certificate, `/` 404, `/mcp` 401, 20 requests at once answered (slowest 2.5 s, sent from the Mac itself).
- A page served with `Content-Security-Policy: sandbox allow-scripts` and `connect-src 'none'` runs its scripts in WebKit and Chromium with origin `null`: cookies, storage, same-host and outside fetch, workers and outside images all failed, and the server saw no other request.
- The connector's code sets no cookie and sends no CORS header, so a page on the same hostname has no session to ride.

## Shape

**Page.** The store, the manifest and the outer wrapper keep their stored shape, so no stored record needs converting. What changes is the document inside:

- `html`: a fixed prefix (doctype, charset, viewport, CSP, the chosen theme's CSS) followed by the author's source unchanged. The parser merges the author's own `<html>` and `<body>` attributes. Scripts run.
- `markdown`: rendered as today, `script-src 'none'`.
- Both: supplied assets are inlined by path. Remote scripts, styles, fonts and images do not load; the draft's `warnings` name each one so the agent fixes it.
- The wrapper's iframe sandbox: `allow-scripts` for html, and `allow-popups allow-popups-to-escape-sandbox` for both, so an ordinary link in a report opens in a new tab.

The CSP and the sandbox do the protecting, so the tag, attribute and expression filters go.

**Publication.** `ARTIFACTS_DIR/published.json`: token → `{artifactId, revisionId, publishedAt}`, under the store's existing lock. The token is 128 random bits.

- `publish_artifact {artifactId, revisionId?, said}` publishes the latest revision by default. Published already: the same link shows the new revision. It then fetches its own link once (10 s) and returns `{url, reachable}`, so an agent never presents a dead link as live.
- `take_down_artifact {artifactId, said}` removes the entry. The next request is a 404.
- Both need a full-power turn and the owner's own words: his turn's for the main session, the words he gave the assignment for a worker (`agentToolCallerOf` → `hisWords`). Full power alone is not enough, because work Life opened on a known person's message also runs at full power.
- No web address or connector off: refused in plain words, with the private preview still there.

**Route.** `GET /p/:token`, one new `public` row in `PUBLIC_PORT_ROUTES`. It answers the wrapper bytes after the store's digest check. Anything else is the same 404. Headers: the sandboxing CSP, `nosniff`, `no-referrer`, `no-store`, `noindex`, `x-frame-options: DENY`.

**Phone preview.** Same bytes, page scripts on, still a non-persistent web view with every network load blocked, plus the WebRTC lockdown `RichVisualWebKit` already uses. The phone's own copy of the mini-language goes.

**Telling agents.** Tool help says what a page can and cannot do (inline scripts and audio yes; storage, network and remote files no), to publish when he asked for a page, and to return the private preview and ask first when it holds private details of his or anyone's that he did not clearly mean to share.

## Who can reach it

| Input | Result |
|---|---|
| Main session, his words this turn | publishes |
| Worker on an assignment holding his words | publishes |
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
- Visitors' addresses are visible to the relay as today.

## Checks

- Route: published, unknown, taken down, tampered file; exact headers; admission test lists the public row.
- Tools: every row of the table above.
- Page: a synthetic scripted game and a markdown report with an outside link, in real WebKit and Chromium against the real route: scripts run, storage, network and self-navigation fail, the link opens.
- Phone Kit: scripts run in the preview; fetch, image, WebRTC and navigation stay blocked.
- After landing: a page from another network, and sound on a real iPhone.

## Milestones

- [ ] Plan review passes · P1
- [ ] Server: page, route, tools, deletions, docs · P2
- [ ] Phone preview runs scripts · P3
- [ ] Independent security review clear and landed · P4
- [ ] Live proof on another network and an iPhone · P5
