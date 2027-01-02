---
title: Publish a web page
description: Preview, publish, and take down public web pages served from your computer, and review their browser sandbox limits.
code:
  - apps/server/src/host/artifacts/*.ts
  - apps/server/src/host/http/artifact-routes.ts
  - apps/server/src/agent-service/registered-agent-tools/artifact-tools.ts
  - apps/ios/Life/Items/ArtifactPreviewPage.swift
  - apps/web-relay/relay.ts
---

Life can build a Markdown or HTML page and serve it from your computer at a long random address on `<name>.hostedbyme.app`. Anyone with the link can open a published page without signing in, and taking the page down ends that link permanently.

## Preview and publish

1. Ask Life to build a page from Markdown or HTML.
2. Preview the page privately in your paired phone or Mac app. Private previews require your paired app and are not public.
3. Ask Life to publish it. Life generates a long random link on your web address (`<name>.hostedbyme.app`).

Republishing an already-published page updates its content at the same link.

## Take a page down

Ask Life to take the page down. Its link stops working permanently, and publishing the same page again later creates a new random link.

> **Note:** A published page opens only while your computer is awake and online. Turning off **Away from home** (**Remote access** on Android) in **Settings → Computer → Connection and setup → Connection** makes published pages unreachable; existing links work again when you turn it back on.

## Browser sandbox rules

Life serves every published page inside a strict browser sandbox:

- **No network or storage**: the page cannot make network requests, submit forms, or access cookies or storage on your web address.
- **No search indexing**: search engines are asked not to index or archive the page.
- **Plain links work**: standard links on the page still open when clicked.

## Privacy and security

- Reads: The compiled page stored on your computer.
- Stored: Page revisions and active link mappings stay on your computer.
- Leaves your computer: Published pages go through Life's web relay to anyone who opens the link. Traffic is encrypted to your computer; the relay sees your web address name, IP addresses and volume. See [Remote access and public links](../privacy-and-security/remote-access-and-public-links.md).
- Who approves: You, by asking Life to publish or take down a page. An assistant you connected can ask in your name.
- Turn it off: Ask Life to take the page down, or turn off **Away from home** (**Remote access** on Android).
- Limits: No password protects a published link. Life can publish without showing you the page first. Ask for a preview if it may contain private information.

## Next steps

- [Privacy and security overview](../privacy-and-security/overview.md): review how Life protects your data across devices and services
- [Remote access and public links](../privacy-and-security/remote-access-and-public-links.md): see what passes through Life's web relay when you publish or connect remotely
