# Make and share artifacts from Life [IMPLEMENTING]

Created: 2026-12-20

Updated: 2026-12-20

Branch: t3/artifact-followup-source

PRs: #4070 (private previews, merged), #4077 (optional design preferences, merged), #4080 (automatic selection, merged)

**Superseded in part on 22 Dec 2026** by [publish artifacts](2026-12-22-publish-artifacts.md): sharing, phone approval, isolation proof, expiry and the script limits below no longer apply. The design-skill offer, its pinned source and the design-skill preference went the same day: sessions see the owner's own skills, and any wish about artifacts is a standing instruction.

An artifact is a document or interactive page the owner makes with their agent. A published version is a self-contained snapshot that visitors can open in a browser while the owner's computer is online.

## The experience

“Make a trip guide” produces a private, working preview. “Share it for the weekend” proposes an unguessable link with an exact expiry. “Keep this one up” can remove expiry without making the URL predictable. Only offer a readable public address when the owner wants discoverability. Explain that anyone with a link can forward it. No Life account required.

Start with these editable preferences. A request can override one artifact. Remember a standing change only when asked, using existing owner preferences and agent instructions. Give the agent the effective preferences, available skills and actual host capabilities before it chooses a format. Avoid a new settings screen or a keyword router.

* **Style.** Use Life's current typography, spacing and light/dark colors as a starting point. Fit the subject and audience. Respect system appearance, offer a theme switch, support small screens, keyboard navigation and reduced motion. A quiet text footer says “Hosted by me with Life”. Let the owner edit, replace or remove it. Include it in preview with no tracking, remote logo or injected script after approval.
* **Design help.** Prefer the owner's installed frontend-design skill for visual work. On first relevant full turn, if absent, offer a one-time trusted install through the existing agent workflow (docs/agent-harness.md). Identify the source, version and scope before downloading. Use a reviewed pinned source and verify integrity and license first. No artifact data in the request. Respect edits, refusal, removal, replacement and disabled skills. Remember the offer so deletion never triggers reinstallation. If offline, read-only or unavailable, use built-in styling immediately. No bundled copy or requirement to install.
* **Sharing.** Private until approved. Propose 30 days for an unspecified duration (suggested pilot default), adjustable through no expiry. Use at least 128 random bits from the OS in the path, independent of lifetime. A readable slug is a separate explicit choice. Never silently redirect an old link, recycle it or reveal secret links in an index. No expiry still depends on host availability and address ownership.

## Keep the fast parts

Borrow Markdown first, standalone HTML for custom layouts and interactions, theme tokens, tables, task lists, diagram zoom and intentional link previews from the existing artifact workflow. Leave Git pushes, shell scripts, cloud KV, remote fonts, CDN modules and public raw source behind. A shared link gets generic metadata by default. Show any proposed title, description and cover for approval before exposing them to chat preview crawlers. A crawler with the link can still fetch the page.

Use the Bun version Life already packages (currently 1.5.0, scripts/packaging/helper.ts). No developer setup. Render Markdown once locally with Bun.markdown and a restrictive output sanitizer. Disable raw HTML and unsafe URL schemes. Keep the report readable without JS. Use inline SVG for simple charts. Support diagrams through a reviewed local renderer when available, otherwise provide a readable equivalent. Use plain HTML/CSS/JS for interactive work. Include local assets in the snapshot. No project scaffold, package install, build server, Vite or framework by default.

For an interaction that benefits from TypeScript or modules, allow one browser bundle only after a real example warrants it. Restrict resolution to explicitly supplied in-memory files and approved local libraries. Reject disk imports, traversal, runtime modules, network imports, package auto-install, plugins and build scripts. Never execute generated code in the host. Cap work and output. If isolation cannot be proved, keep the single file path. Other authoring tools may produce the same validated static output.

A disposable compiled Bun 1.5.0 probe on Apple silicon rendered 100 Markdown sections with tables in 0.41 ms first call and 0.07 ms median over 30 more. A tiny browser TypeScript bundle with 1,000 numbers took 5.61 ms then 0.65 ms median. These measure only conversion, excluding startup, generation, sanitization, rendering and delivery. Windows and packaged Life remain untested. Measure request to usable preview and approval to usable link separately on both.

## From the phone, without a trip back to the computer

After normal Life setup, pairing and agent sign-in, a standard user with a locked, awake, connected computer must be able to create, preview, publish, replace and withdraw from the phone. Zero additional desktop prompts or installs, including on first use. The phone's publication decision remains explicit. No artifact setup wizard or permission delegation to generated code.

* Use the runtime compiled into Life (scripts/packaging/helper.ts and windows.ts) and ship the fallback renderer, styles and assets with it. An agent supplies content through a narrow draft operation. Do not have the agent start Bun, Vite, a server, a shell installer or a browser. Use app-owned per-user storage, never Desktop or Documents by default. Work from inputs Life already has authority to read. A new protected source is a separate access decision. Missing design tools must never delay creation.
* Send the exact private snapshot through the existing authenticated paired channel for isolated rendering on the phone. No public staging URL, desktop screenshot tool, browser automation, screen recording permission or Chrome dependency. Use generic link metadata if an optional cover cannot be produced safely. Run browser automation in development checks only.
* Reuse the running Life transport. Today host/http/mac-link.ts pipes relay TLS to the connector's loopback listener in host/http/server.ts. Add no LAN listener, port forwarding, firewall exception, administrator prompt or per-page process. Dispatch the dedicated publishing origin to the protected reader before connector routes, over a private channel. Sharing transport must never give the agent publication authority. Prove that separation with standard-user installation rights first. If it requires new privileges, stop at private preview and revisit the architecture before rollout.
* Reuse actual pairing, transport and certificate status. Verify the native iroh module loads in the installed Windows release. Pairing via an existing HTTPS origin alone does not prove hostedbyme availability. Treat missing packaged dependencies as a release defect, never ask the user to configure a tunnel. Keep setup quiet when healthy. Do not request a public name until sharing is authorized. If a necessary OS decision genuinely cannot be avoided, surface it during ordinary setup only with informed consent, never silently widen access. If blocked later, retain the draft, explain the specific limitation on the phone and allow retry. Never report success or publish later on stale approval.

## Public boundary

Conditional owner approval, 2026-12-20. Only after isolation is proved for a platform, Life may serve exact phone-approved snapshots on a separate hostedbyme.app hostname, including the necessary DNS, certificate and relay metadata. This is the entire exception to the no-page and outward traffic rules. No live provisioning before proof. No public access to drafts, no publication by an agent, no new content processor and no authorization to send a link. A platform without proof stays private. No further owner exception is needed within this scope. Keep the connector unchanged. Update the rules, privacy inventory, glossary, product and operations docs alongside implementation. No new connector write or alternate message send.

* Reuse the web relay's TLS passthrough (apps/web-relay/WIRE.md) and host-held keys. Prove a dedicated random publishing hostname per installation, separate from the connector, with the relay, DNS, CAA, certificate monitoring, signup limits, retirement and renewal. This requires new provisioning. Current aliases serve the connector and cannot be reused as-is. Validate SNI and Host together and reject unknown or mismatched routes. Route only to an isolated static reader with no connector fallback, owner files, credentials or directory listing. Disable public access when sharing or the connector is off. No cloud fallback.
* The operator sees hostname, addresses, timing and volume. Certificate names are public. Keep titles and link tokens out of DNS, logs, analytics and error reports. Normal forwarding cannot read paths or content. Domain control could allow active interception despite certificate monitoring. Anyone with the URL can read it. Never promise operator-proof secrecy. Use no-store, no-referrer and noindex. Explain that copies and cached previews cannot be withdrawn.
* Serve a trusted wrapper and isolate each untrusted document in an opaque sandbox, including private previews. Permit local interaction only. Deny same-origin privileges, remote requests, forms, popups, navigation out of the sandbox, downloads, workers and privileged bridges. Enforce restrictive headers and explicit asset types. Test self-navigation and link leaks too. If the browser cannot contain arbitrary script, restrict that format to reviewed interactive components or static output. Never expose a raw executable alternate route. Limit bytes, concurrent work and bandwidth so a popular page cannot starve the connector.
* The agent proposes. Only a trusted owner action on the exact rendered revision, metadata, audience, URL mode and lifetime publishes or replaces it. Bind approval to immutable bytes and options, reject stale or replayed actions and deny read-only or external triggers. Separate sending the link through the existing approved send flow. Keep drafts and publication state local outside memory and imports. Publish atomically after checks, retain the previous good version on failure. Enforce expiry on every request across restarts. Allow immediate withdrawal and link rotation. Retire old tokens and never restore withdrawn versions on rollback. Report local, published and externally verified states separately.

### Review correction · publication authority

Full T3 turns can write files and run commands. The sole publication authority is the owner tapping in a trusted paired phone UI. Have that UI independently verify the preview digest and authorize the exact manifest (all served bytes including assets and wrapper, address, path, expiry, version and operation) using a phone-held key unavailable to host agents. Reuse an existing device proof only if it binds these fields and requires the tap. No CLI, tool, skill or settings flag can approve.

Keep the verifier, paired key binding, current revision and revocation history outside agent write authority. The isolated reader verifies the proof and immutable content against that state independently of drafts before serving. Reject substitution, replay, stale state and missing trust. Permit emergency disable without granting reactivation. Prove the OS and routing boundary on each host before enabling this feature. A same-user file permission alone is insufficient. If a full turn can replace the reader, reroute the hostname, reset trust or roll back state, keep the pilot local on that platform. This guards Life's publication path, not arbitrary software on a compromised computer.

## Milestones

- [ ] Preview · Build a local synthetic report and interactive calculator through the actual packaged Mac and Windows paths. Verify offline rendering, no missing dependencies or console errors, light/dark and narrow screens, keyboard use, accurate calculation and useful fallback on broken input. Test default, changed and removed skills and branding across sessions. Compare total latency before adding tooling. On clean standard accounts using release packages with no dev tools, extra browser, design skill or developer PATH, complete the first preview from the paired phone while the host screen is locked. Check for pending desktop prompts after unlocking.
- [ ] Isolation · Before external exposure, prove the dedicated origin and constrained reader with synthetic fixtures. Exercise hostile Markdown, HTML, SVG, JS, CSS, imports, redirects, frames, cross-artifact reads, connector access, storage, navigation and network probes in supported browsers. Prove zero unexpected requests and no access to private data. Fail closed on unsupported content.
- [ ] Sharing · From a full agent session try local state edits, CLI and tool calls to publish, replace, extend or revive a link without a fresh tap. Verify rejection including replay after restart and restore. After permissions, test owner approval and denial, edits after preview, secret and readable links, explicit duration, no expiry, restart, clock boundaries, rotation, withdrawal, address changes and host sleep. Repeat the locked-host test through first publication, update, revocation, host restart after login and Life upgrade. Check default firewalls, blocked inbound connections and denied local network access. Record prompts, child processes, new listeners and failures separately from baseline pairing. Exercise renewal, relay limits, offline recovery and disablement. Verify one synthetic link from an independent browser through real TLS on each platform, inspect relay logs for leaks and revoke it. Keep publishing off if isolation, availability reporting or revocation fails.

Implementation authorized on 2026-12-20. Start with private preview. The owner subsequently granted the narrow exception above, conditional on platform isolation proof.

## Implementation checkpoint

The private draft tool and paired binary preview are implemented locally. The host retains revisions and bounds each snapshot. A synthetic suite verified draft creation, denied callers, digest checks, retention, styling and simulated publication policy. Public serving is disabled. Neither the simulated verifier nor same-user files establish an OS trust boundary.

The first WebKit experiment showed an empty frame when page JavaScript was disabled. A macOS WebKit probe using a fixed in-memory URL for the inner document instead of loading srcdoc directly produced 30.00 for 120 divided by four and updated to 40.00 for 160. Keep page JavaScript off. Only the reviewed declarative controls run in the phone's isolated script world. No arbitrary author scripting, remote dependencies or build step. Verify the integrated app separately.

Open checks include installed, locked macOS and Windows hosts, phone interaction, latency, protected publication state and separate origin provisioning. No public activation or deployment is claimed.


## Verification follow-up

Private creation landed on main at 7970c24c95. Local WebKit regression tests rendered Markdown and a working calculator with author scripts disabled. The full simulator build hit a pre-existing Swift closure error in HostUpdateRow. Release records did not yet include the feature. Paired device and clean locked-host acceptance remain open.

Independent verification found two gaps in optional design help. Check the native Codex skill directory and remember the one-time offer even without an answer. Keep owner preference changes separate from recording an offer. No installation or public hosting follows from previewing a draft.


## Isolation evidence before provisioning

The current verifier accepts caller-supplied trust state. A valid signature against that state alone does not establish who selected the key. Neither a different folder nor an in-process permission check separates a publisher from a full turn with the same OS identity.

First prove a protected reader and trust store with synthetic data, offline, using the actual installer and agent identity on each OS. Include initial key enrollment, replacement, rollback after restore, revocation after restart and the hostname-to-reader routing path including TLS key custody. Demonstrate a valid tapped revision and rejection of an agent-supplied replacement key, altered bytes, stale signed state and a substituted listener. Record host build and effective isolation mechanism. A simulated state machine or a successful private preview cannot pass this gate. If isolation needs elevated setup or additional egress, keep that platform private and revisit the design.

Static review found no independent publisher identity on either platform. The macOS user LaunchAgent and Windows per-user startup run the host and full-access agent under the same account. Process groups and job objects manage lifetime. The existing web relay forwards HTTP-01 challenges to the host whose iroh and TLS keys live in user state. Reusing these keys would let the same authority control routing and certificate issuance. Require the protected publisher to own its own enrollment, relay identity, challenge responses, certificate keys and retirement state before the first live name. The synthetic publication suite passed 31 assertions with supplied trust state. This is not platform isolation proof.

## Automatic selection and optional install

The owner can ask to restore automatic skill selection after opting out or naming a replacement. Preserve other defaults and prior offer decisions. Keep the pinned upstream revision, paths, license and SHA-256 digests available on every context read. Recording an offer previously hid them on the approval turn. Offer eligibility controls only whether to suggest installation. A later explicit request can use the same verified source even after a decline. Both files matched the reference installation during development. The agent must obtain explicit approval and verify the actual files before installation through the existing workflow. No automatic download or bundled skill.
