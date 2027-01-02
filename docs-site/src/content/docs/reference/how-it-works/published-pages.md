---
title: "Published pages"
description: "An agent makes a web page, the owner asks to publish it, and the owner's own computer serves it at a stable link."
code:
  - docs/SECURITY.md
  - apps/ios/Kit/Sources/LifeWebPreview/ArtifactPreviewWebKit.swift
  - apps/ios/Life/Items/ArtifactPreviewPage.swift
  - apps/ios/LifeWire/Sources/LifeWire/Models/Memory/ArtifactPreview.swift
  - apps/server/src/agent-service/registered-agent-tools/artifact-tools.ts
  - apps/server/src/agent-service/store/forwarded-ask-reads.ts
  - apps/server/src/host/artifacts/artifact-publication.ts
  - apps/server/src/host/artifacts/artifact-render.ts
  - apps/server/src/host/artifacts/artifact-store.ts
  - apps/server/src/host/http/artifact-routes.ts
  - apps/server/src/wire/artifact-wire.ts
  - apps/web-relay/WIRE.md
  - apps/web-relay/relay.ts
  - apps/web-relay/sni.ts
  - assets/default-skills/frontend-design/SKILL.md
---

The owner can ask an agent to build a report, a game, or a small tool and publish it at a stable web link. In the codebase, these pages are called artifacts. Every page starts as a private draft on the owner's computer, and when published, the owner's own computer serves it directly rather than uploading a copy to a hosting service.

Two constraints shape the design. First, an agent-written HTML page can contain arbitrary scripts while sharing a domain with the computer that holds the owner's memory, so the visitor's browser is instructed to isolate the page as a separate origin with no network access. Second, because agents read messages from strangers, the publishing tool requires proof that the request came from the owner.

Public pages are unlisted and have no password: anyone with the link can open them while the owner's computer is on and online. Publishing requires the computer's web address and the connector to be enabled; private preview requires the iPhone app.

## Limits at a glance

| Item | Limit |
| --- | --- |
| Source size | 512 KB |
| Embedded images | Up to 16 images, 512 KB each |
| Finished page size | 2 MB |
| Link token entropy | 128 random bits |
| Reachability check timeout | 10 seconds |

## Steps

1. **Request for a page** (Owner): The owner asks for a page in conversation, such as a game or a shareable report.

   Asking for a shareable page also counts as approval to publish it, with no second confirmation by default. A connected assistant can send the same request in the owner's name, and Life cannot distinguish who typed the words. If a page contains private details the owner did not clearly intend to make public, the agent is instructed to show a preview and ask first—a model judgment, not a code check.

   The owner can set global defaults for published pages: Life's look or a neutral look, the footer text, and a light/dark switch in the preview. See [Question answering](answer.md).

2. **Agent writes the page** (Computer): An agent writes Markdown for a report, or self-contained HTML with scripts for a game or tool.

   Because building a page takes minutes, Ask Life usually delegates it to another agent. Before writing HTML, the agent is instructed to load a design skill unless the owner asked for another look.

   All styles, scripts, and images must be inlined into the page, within the size limits above. A published page cannot store state between visits. See [Agent turns and waits](agent-work.md).

3. **Check and assembly** (Computer): The host inlines images, verifies size limits, and lists any external resources that will not load.

   The host prepends its own content policy, the page title, and base styles before the agent's content. It does not strip HTML elements or scripts; because sanitization filters can be bypassed, browser isolation is the security boundary.

   Because the visitor's browser blocks all network requests from the page, the check flags external references (such as remote fonts) in advance so the agent can inline them. Pages that exceed the size limits are rejected.

4. **Private revision** (Stored locally): Each draft is stored as a new immutable version with SHA-256 fingerprints, preserving earlier versions.

   Before displaying or serving a version, the host recomputes the fingerprints of the page, its images, and its description. Any mismatch blocks display.

   Drafts are stored in Life's own folder on the computer, outside memory. Saving a new draft does not alter a page that is already public.

5. **Proof of the owner's request** (Computer): The publishing tool refuses unless the agent cites a request from the owner or a connected assistant in the conversation.

   Ask Life must quote words from the current request, and code verifies the quote. Another agent must reference the request forwarded to it from the conversation. A read-only agent—the highest access granted to work started by a stranger's message—cannot publish.

   > **Note:** As documented in `docs/SECURITY.md`, an agent with full access runs under the owner's computer account and could edit the public-pages list outside this tool. This check stops prompt injection from strangers and accidental publishes, not a hostile local program. See [Agent permissions](agent-limits.md).

6. **List of public pages** (Stored locally): A small file maps each public link to one page and the exact version it serves.

   Each link ends in 128 random bits so it cannot be guessed. Republishing the same page keeps its existing link and points it to the new version (the newest draft by default, unless the agent specifies an older one), so a link shared earlier serves the updated report. If the list cannot be read, Life serves no pages and refuses to overwrite the file.

7. **Link reachability check** (Computer): The host opens the new public link once and compares its fingerprint, waiting up to 10 seconds.

   If the check fails, the agent is instructed not to tell the owner the page is live. The page remains published and becomes reachable once the connection returns.

8. **Visitor with the link** (Outside service): Anyone with the link opens the page in a standard browser without an account.

   The visitor sees the page and its footer ("Hosted by me with Life" by default, which the owner can edit or remove). The page provides no access to the owner's memory, drafts, or conversations. The URL includes the hostname the owner chose or was assigned.

   Life sends headers asking search engines not to index or archive the page, though search engines can ignore that request. Life does not track or display visitor counts.

9. **Web relay** (Outside service): The web relay routes the connection by hostname and forwards the encrypted traffic unopened.

   Because home computers are usually not directly reachable from the internet, the web relay (run by Life's developer) reads only the requested hostname and forwards the encrypted stream. Only the owner's computer holds the encryption key, so the relay never sees the page content or the secret part of the link.

   The relay does see IP addresses, timestamps, and data volume. It stores no pages and cannot respond when the computer is off. See [Assistant access](assistant-access.md).

10. **Page served by the computer** (Computer): The host resolves the link, re-verifies the stored version's fingerprints, and sends the page with strict browser headers.

    Unknown, invalid, removed, and damaged links all return the same "not found" response so nothing is leaked. Caching is disabled so updated versions and takedowns take effect on the next visit.

11. **Browser isolation** (Outside service): Strict sandbox headers give the page an isolated origin with no storage, cookies, or network access.

    Even though the page shares a domain with Life's connector, the sandbox policy makes the browser treat it as an unrelated site. Scripts in an HTML page can draw, play audio, and compute, but cannot call Life or load external resources.

    Scripts do not run in Markdown reports, and other websites cannot embed the page in a frame. The page can still contain outbound links like any web page, so isolation does not make its content trustworthy.

## Other paths

- **Preview on the iPhone** (Phone): The paired iPhone downloads one draft version over the encrypted phone link and renders it with no network access. Only the owner's phone or Mac app can download drafts; connected assistants are refused. The phone re-verifies the fingerprint before opening the page in a separate web view that stores nothing, blocks all network requests, runs scripts only inside an inner frame, and blocks outbound links. If any check or barrier fails, the phone shows an error instead. See [Encrypted phone connection](private-connection.md).
- **Page takedown** (Owner): When the owner asks to take a page down, the host requires the same proof of the owner's request, removes the entry from the public list, and keeps the draft private on the computer. The link stops working on the next request and never works again; republishing later generates a new link. Turning off the connector makes all public pages unreachable immediately. Neither action recalls copies a visitor already saved.

## Next steps

- [Publish a web page (Privacy and security)](../../agents-and-ai/publish-a-web-page.md#privacy-and-security): what data is read, stored, and shared when publishing pages
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
