---
title: Publish a web page
description: Previewing, publishing and taking down public web pages served from your computer, and their browser sandbox limits.
code:
  - apps/server/src/host/artifacts/*.ts
  - apps/server/src/host/http/artifact-routes.ts
  - apps/server/src/agent-service/registered-agent-tools/artifact-tools.ts
  - apps/ios/Life/Items/ArtifactPreviewPage.swift
  - apps/web-relay/relay.ts
---

Anyone with the link can open a published page without signing in. Your computer serves it at a long random address, and taking the page down ends that link permanently.

## Preview and publish

1. Ask Life to build a page from Markdown or HTML.
2. Preview it privately in your paired phone or Mac app. Private previews require your paired app and are not public.
3. Ask Life to publish it. Life creates a long random link on your web address (`<name>.hostedbyme.app`).

Republishing an already-published page updates it at the same link.

## Take a page down

Ask Life to take the page down. The link stops working permanently. Publishing the same page again later creates a new random link.

A page opens only while your computer is awake and online. Turning off **Away from home** (**Remote access** on Android) in **Settings**, **Computer**, **Connection and setup**, **Connection** makes pages unreachable. The links work again when you turn it back on.

## Sandbox rules

Life serves published pages in a strict browser sandbox:

- The page cannot make network requests, submit forms or access cookies or storage on your web address.
- Search engines are asked not to index or archive it.
- Plain links on the page still open when clicked.

## Privacy and security

- Reads: The compiled page stored on your computer.
- Stored: Page revisions and active link mappings stay on your computer.
- Leaves your computer: Published pages go through Life's web relay to anyone who opens the link. Traffic is encrypted to your computer; the relay sees your web address name, IP addresses and volume. See [Remote access and public links](../privacy-and-security/remote-access-and-public-links.md).
- Who approves: You, by asking Life to publish or take down a page. An assistant you connected can ask in your name.
- Turn it off: Ask Life to take the page down, or turn off **Away from home** (**Remote access** on Android).
- Limits: No password protects a published link. Life can publish without showing you the page first. Ask for a preview if it may contain private information.

Next: [Overview](../privacy-and-security/overview.md).
