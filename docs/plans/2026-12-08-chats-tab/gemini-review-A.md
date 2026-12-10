# Gemini plan review: PR A (9 Dec 2026), PLAN BLOCKED (7): apply all

Blocking
1. networkIntegrationsOf skips iMessage (no `bridge`, not in NETWORKS): compute network_reach in chat-sync over enabledSources().filter(d => d.messaging && appHere(d)) with integrationFactsOf + integrationHealthOf.
2. phoneSource.callsWith must stay raw (sources may import only core, records): apply deletedReadOf / chatMessagesShownOf in host/chat-page.ts; pass Boolean(source.hasPhoneHandles) to writtenContactKeyOf.
3. core/chat-file-token.ts can't import sources/shared/contract.ts: define FilePart in core and import it into sources/contract.ts.
4. memory/who.ts is at the 800-line cap: put peopleStampOf in its own file (memory/people-stamp.ts).
5. Bridged page/chatList: query `messages` directly (select m.eventId, use messages_by_chat_at; chatList finds each chat's newest row first), not LATEST_VERSIONS.
6. WhatsApp window sqlOf: use ?1 for both `at >= ?1` bounds (or pass bindings) so `before` binds right.
7. Add "change_chat_marks" to CONNECTOR_WRITES (core/names.ts), PR A step 11 and SECURITY.md:77.

Should
- portal-joins.json path and reader/writer in a leaf module (host/portal-joins.ts) to avoid a bridges.ts ↔ chat-sync.ts cycle.
- Push the newsletter/broadcast filters into WhatsApp's `touched` CTE.
- host/archive.ts:447 prints `.messages` once copyWhatsapp returns {messages, chatRows}.
- scripts/imports.test.ts:205 `importers(["matrixSend"], "matrix")` re-pinned with step 1.
- PERSON_PICTURES_INDEX (not PERSON_PICTURES) in §3.5/§3.7; person-pictures.ts keeps chat picture files without the isPersonNow filter.
- change_chat_marks `allowedBy`: resolve clientId to client_name or log clientId explicitly.
- m.reaction / m.sticker routing keeps `e.sender !== ctx.bot` and `ctx.isChat(e.room)`.
