---
title: "Published pages"
description: "An agent makes a web page, the owner asks to publish it, and the owner's own computer serves it at a stable link."
code:
  - docs/SECURITY.md
  - apps/ios/Kit/Sources/LifeNavigation/Navigation/ArtifactPreviewWebKit.swift
  - apps/ios/Life/Items/ArtifactPreviewPage.swift
  - apps/ios/LifeWire/Sources/LifeWire/Models/ArtifactPreview.swift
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

An agent makes a web page, the owner asks to publish it, and the owner's own computer serves it at a stable link.

The owner can ask for a report, a game or a small tool and get a link that anyone can open. In the code these pages are called artifacts.

Two things make this delicate. A page written by an agent can contain any script, and its address belongs to the same computer that holds the owner's memory. Therefore the visitor's browser is told to treat the page as an isolated site that may load nothing from the network. And because an agent reads messages of strangers, its publishing tool demands a request that came from the owner.

Every page starts as a private draft. A public page is not listed anywhere, but it has no password: whoever has the link can open it. There is no copy on a hosting service, so the link works only while the owner's computer is on and online.

Publishing needs the computer's web address and the connector to be on. The private preview needs the iPhone app.

## Steps

1. **Request for a page** (You): The owner asks for a page in the conversation, for example a game or a report to share.

   Asking for a page to share is also the approval to publish it: there is no second confirmation by default. A connected assistant can also ask to publish in the owner's name, and Life cannot tell who typed the words. If the page contains private details that the owner did not clearly mean to make public, the agent is told to show the preview and ask first. This is a judgment of the model, not a check in code.

   The owner can also set defaults for all pages: Life's look or a neutral one, the footer, and a light and dark switch in the preview. See [Question answering](answer.md).

2. **Agent writes the page** (Computer): An agent writes the page as Markdown for a report, or as HTML with scripts for a game or a tool.

   Making a page takes minutes, so Ask Life usually passes it to another agent. Before writing HTML, the agent is told to load a design skill, unless the owner asked for another look.

   Everything must be inside the page: styles, scripts and pictures. The source can have 512 KB, with up to 16 pictures of 512 KB each, and 2 MB for the finished result. The page cannot store state between visits. See [Agent turns and waits](agent-work.md).

3. **Check and assembly** (Computer): Code puts the pictures into the page, checks the sizes, and lists every file that will not load.

   Code places its own content policy before the agent's content, then the title and basic styles. It removes nothing from an HTML page. Filters for dangerous code can be bypassed, so the protection is the isolation in the browser.

   The browser will block every file from the network. The check names those files in advance, for example a font from another website, so that the agent can put them inside the page. A page that is too large is refused.

4. **Private revision** (Stored on your computer): Each draft is stored as a new version with SHA-256 fingerprints. Earlier versions are kept.

   A version is not rewritten after it is stored. Before it is shown, code calculates the fingerprints of the page, its pictures and its description again. If one differs, the page is not shown.

   Drafts are in Life's own folder on the computer, outside memory. A new draft does not change a page that is already public.

5. **Proof of the owner's request** (Computer): The publishing tool refuses unless the agent cites a request from the owner or a connected assistant in the conversation.

   Ask Life must quote words from the current request, and code compares the quote; a connected assistant can also send that request in the owner's name, and Life cannot tell who typed it. Another agent must name the request handed to it from the conversation. An agent with read-only access, which is what work started by a stranger's message gets at most, cannot publish.

   The limit is stated in docs/SECURITY.md: an agent with full access runs as the owner on the computer and could change the list of public pages without this tool. The check stops strangers' words and honest mistakes, not a hostile program. See [Agent permissions](agent-limits.md).

6. **List of public pages** (Stored on your computer): A small file connects each public link to one page and to the exact version it shows.

   The link ends in 128 random bits, so it cannot be guessed. Publishing the same page again keeps the link and changes the version behind it. A link sent last week then shows the corrected report.

   The newest version is used unless the agent names an older one. If the list cannot be read, Life shows no page and refuses to overwrite the list.

7. **Link reachability check** (Computer): The computer opens the new public link once and compares the fingerprint, waiting at most 10 seconds.

   The agent is told not to call the page live if the test fails. The page is published all the same, and can start to work when the connection returns.

8. **Visitor with the link** (Outside service): Anyone with the link opens it in a normal browser, without an account.

   The visitor sees the page and its footer, “Hosted by me with Life” by default, which the owner can change or remove. The page itself gives no way into the owner's memory, drafts or conversation. The address contains the name the owner chose or was given.

   Life asks search engines not to index or archive the page. This is a request that they can ignore. Life shows the owner no visitor count.

9. **Web relay** (Outside service): A relay finds the computer by the name in the address and passes on the encrypted connection unopened.

   A home computer usually cannot be reached directly from the internet. The relay, run by Life's developer, reads only the name of the requested address. The key for the encryption is on the owner's computer, so the relay sees neither the page nor the secret part of the link.

   It does see IP addresses, times and amounts of data. It stores no page, so it cannot answer when the computer is off. See [Assistant access](assistant-access.md).

10. **Page served by the computer** (Computer): The host looks up the link, checks the stored version again and sends the page with strict browser rules.

   An unknown, wrong or removed link gets the same “not found” answer, so it reveals nothing. A damaged version does too. The browser is told not to keep a copy, so a new version or a removal takes effect at the next visit.

11. **Browser isolation** (Outside service): The visitor's browser gives the page an identity of its own, without storage, cookies or network requests.

   The page shares a web address with Life's connector. The sandbox rule makes the browser treat it as a different site all the same. A script in the page can draw, play sound and calculate, but it cannot call Life or load anything.

   In a Markdown report, scripts do not run at all. Other websites cannot show the page inside a frame. The page can still contain links to other sites, as any web page can, so the isolation does not make its content trustworthy.

## Other paths

- **Preview on the iPhone** (Phone): The paired iPhone downloads one version over its private connection and shows it without network access.

   Only the owner's phone or Mac app may download a draft; assistants connected to Life are refused. The phone checks the fingerprint again before it opens the page.

   The page runs in a separate web view that stores nothing and blocks all network requests. Scripts run only inside an inner frame, and links to other sites do not open. If a check or a barrier fails, the phone shows an error instead of the page. See [Encrypted phone connection](private-connection.md).

- **Page takedown** (You): The owner asks to take the page down. Its link stops at the next request and never works again.

   The same proof of the owner's words is needed. The entry is removed from the list, and the draft stays private on the computer. Publishing it again later creates a new link.

   Turning off the connector makes all public pages unreachable at once. Neither can recall a copy that a visitor saved.

Privacy and security: [Publish a web page](../../agents-and-ai/publish-a-web-page.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
