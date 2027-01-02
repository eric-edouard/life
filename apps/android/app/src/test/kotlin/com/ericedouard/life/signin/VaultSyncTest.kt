package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.CodeSaves
import com.ericedouard.life.signin.VaultSync.Action
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class VaultSyncTest {
    private val scope = CoroutineScope(Dispatchers.Default)
    private val prefs = FakePreferences()
    private val device = MadeUpKey()
    private var approve = true
    private val asked = mutableListOf<String>()
    private var duringCheck: suspend () -> Unit = {}
    private val saved = SavedLogins(prefs, device, { true }, scope) { reason, _ ->
        asked += reason
        duringCheck()
        if (approve) passed() else Outcome.NotPassed("Cancelled")
    }
    private val key = VaultItemsKey.parse(VaultItemsKey.generate())
    private var paired = true
    private var loseReply = false
    private var host: CodeSaves? = null
    private val writes = mutableListOf<VaultReplace>()
    private val sync = VaultSync(saved, key, true, { paired }, { host }) { expected, replacement ->
        check(sameSnapshot(host, expected)) { "Stale expected snapshot" }
        check(replacement.deleted.isEmpty()) { "Replacement must not keep deletion markers" }
        writes += VaultReplace(expected, replacement)
        host = replacement
        if (loseReply) error("Offline")
    }
    private val login = VaultItem.Login("example.test:8443", "sample", "remote-secret")
    private val card = VaultItem.Card("4242424242424242", "Test", 4, 2039, "123")

    @After fun stop() = scope.cancel()

    private fun remote(vararg items: VaultItem) = CodeSaves(key.vault, items.map(key::seal), emptyList())

    private suspend fun saveLocal() {
        saved.began("test", "https://${login.site}", login.account, "local-secret")
        assertTrue(saved.save("test"))
    }

    private suspend fun refuses(step: suspend () -> Unit) {
        try {
            step()
            fail("Should refuse")
        } catch (_: Exception) {
            // No exception text is rendered with credential contents.
        }
    }

    @Test fun unsupportedDatesNeverBlockOtherUploads() {
        for (year in listOf(2001, 2100)) {
            val item = VaultItem.Card(card.number, card.holder, 4, year)
            val row = VaultRow(item, null, null, false)
            assertTrue(row.unavailable)
            assertFalse(row.isNew)
        }
    }

    @Test fun sharedV2FixtureWithBytesZeroToThirtyOne() = runBlocking {
        val raw = ByteArray(32) { it.toByte() }
        val v2 = VaultItemsKey.fromRawV2(raw)
        assertTrue(v2.isV2)
        val formatted = v2.text
        assertTrue(formatted.startsWith("LV2."))
        assertEquals(4 + 6 * 8 + 5, formatted.length)
        val parsed = VaultItemsKey.parse(formatted)
        assertEquals(v2.vault, parsed.vault)

        val body = File("../../../fixtures/vault-sync-v2.json").readText()
        val saves = requireNotNull(Json.decodeFromString<CodeSaves?>(body))
        assertEquals(saves.vault, v2.vault)
        val records = parsed.openRecords(saves)
        assertEquals(2, records.size)
        assertTrue(records.all { it.item is VaultItem.Login || it.item is VaultItem.Card })
        val reSealed = CodeSaves(v2.vault, records.map { v2.seal(it.item) }, emptyList())
        assertEquals(2, parsed.openRecords(reSealed).size)

        // Tampered checksum, format, wrong key and wrong AAD all fail closed.
        val flippedLast = formatted.dropLast(1) + if (formatted.last() == 'A') "B" else "A"
        refuses { VaultItemsKey.parse(flippedLast) }
        refuses { VaultItemsKey.parse(formatted.replace(".", "")) }
        refuses { key.open(saves) }
        val (first, second) = saves.records
        refuses { parsed.open(CodeSaves(saves.vault, listOf(first.copy(id = second.id)), emptyList())) }
        val damaged = first.copy(sealed = (if (first.sealed.first() == 'A') "B" else "A") + first.sealed.drop(1))
        refuses { parsed.open(CodeSaves(saves.vault, listOf(damaged, second), emptyList())) }
    }

    @Test fun sharedV1FixtureAndExplicitNullReplaceRoute() = runBlocking {
        val body = File("../../../fixtures/vault-sync.json").readText()
        val recovery = VaultItemsKey.parse("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
        assertFalse(recovery.isV2)
        val encodedCreate = encodeVaultReplace(null, CodeSaves(recovery.vault, emptyList(), emptyList())).decodeToString()
        assertTrue("expected must be explicit JSON null on creation", "\"expected\":null" in encodedCreate)

        FakeLife().use { life ->
            val credentials = life.pair()
            val store = FakeLife.Memory(credentials)
            val http = LifeOAuth.defaultHttp.newBuilder().addInterceptor { chain ->
                val request = chain.request()
                val expectedPath = if (request.method == "GET") "/vault/items" else "/vault/items/replace"
                assertEquals(expectedPath, request.url.encodedPath)
                assertEquals("Bearer access-1", request.header("authorization"))
                val reply = if (request.method == "GET") body else """{"ok":true}"""
                okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(200).message("Synthetic").body(reply.toResponseBody()).build()
            }.build()
            val api = LifeAPI(MCPClient(store, http = { http }), credentials.pairingId)
            val saves = requireNotNull(api.readVaultItems())
            val items = recovery.open(saves).values.toList()
            assertEquals(2, items.size)
            assertTrue(items.first().matches(VaultItem.Login("example.test", "demo@example.test", "fictional-secret")))
            assertEquals("4242", (items.last() as VaultItem.Card).payment().face.lastFour)
            refuses { key.open(saves) }
            val another = recovery.seal(VaultItem.Deleted(saves.deleted.single()))
            assertEquals(2, recovery.open(CodeSaves(saves.vault, saves.records + another, saves.deleted)).size)
            val marker = saves.records.last()
            val damaged = marker.copy(sealed = "B" + marker.sealed.drop(1))
            refuses { recovery.open(CodeSaves(saves.vault, saves.records.dropLast(1) + damaged, saves.deleted)) }
            api.replaceVaultItems(null, CodeSaves(recovery.vault, listOf(recovery.seal(login)), emptyList()))
            store.held = life.pair()
            refuses { api.readVaultItems() }
        }
    }

    @Test fun canonicalKeysAuthenticatedIdsAndTombstones() = runBlocking {
        val text = VaultItemsKey.generate()
        assertTrue(text.startsWith("LV2."))
        refuses { VaultItemsKey.parse("$text=") }
        refuses { VaultItemsKey.parse("A".repeat(42) + "B") }
        val snapshot = remote(login, card)
        refuses { VaultItemsKey.parse(text).open(snapshot) }
        val (one, two) = snapshot.records
        refuses { key.open(CodeSaves(key.vault, listOf(one.copy(id = two.id)), emptyList())) }
        refuses { key.open(CodeSaves(key.vault, listOf(one), listOf(one.id))) }
        val marker = VaultItem.Deleted(one.id)
        refuses { key.open(remote(marker)) }
        val sealed = key.seal(marker)
        refuses { key.open(CodeSaves(key.vault, listOf(sealed, sealed), listOf(one.id))) }
        val damaged = sealed.copy(sealed = (if (sealed.sealed.first() == 'A') "B" else "A") + sealed.sealed.drop(1))
        refuses { key.open(CodeSaves(key.vault, listOf(damaged), listOf(one.id))) }
    }

    @Test fun explicitBulkCopyCompactsTombstonesAndPreservesUntouchedCiphertext() = runBlocking {
        saveLocal()
        val second = ImportCandidate("other.test", "sample", "other-secret")
        saved.importBatch(listOf(second))
        val expiredCard = VaultItem.Card(card.number, card.holder, 4, 2001)
        val initialRemote = remote(login, card, expiredCard)
        val removedId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        host = CodeSaves(key.vault, initialRemote.records + key.seal(VaultItem.Deleted(removedId)), listOf(removedId))

        val shown = sync.compare()
        assertEquals(2, shown.rows.count { it.isNew })
        assertTrue(writes.isEmpty())
        assertTrue(saved.cards().isEmpty())

        val after = sync.apply(shown, Action.SyncNew)
        assertEquals(1, writes.size)
        val sent = writes.single().replacement
        assertTrue(sent.deleted.isEmpty())
        // Untouched records keep exact id + ciphertext in original order.
        assertEquals(initialRemote.records, sent.records.take(3))
        assertEquals(2, after.rows.count { it.synced })
        val conflict = after.rows.single { !it.synced && !it.unavailable }
        assertEquals("local-secret", (conflict.phone as VaultItem.Login).password)
        assertEquals("remote-secret", (conflict.computer as VaultItem.Login).password)
        assertTrue(sync.apply(after, Action.Import, conflict).rows.filterNot { it.unavailable }.all { it.synced })
        assertEquals("remote-secret", (saved.read(saved.matching("https://${login.site}").single()) as SavedLogins.Read.Password).words)
        for (secret in listOf(login.password, second.password, card.number)) {
            assertFalse(secret in prefs.all.toString())
            assertFalse(secret in Json.encodeToString(host))
        }
    }

    @Test fun replacementAndExplicitDeletionKeepThePhoneCopyAndHandleDuplicates() = runBlocking {
        saveLocal()
        val dupA = VaultItem.Login(login.site, login.account, "dup-a")
        val dupB = VaultItem.Login(login.site, login.account, "dup-b")
        host = remote(dupA, dupB)
        val duplicates = sync.compare()
        assertTrue(duplicates.rows.all { it.duplicate && !it.isNew })
        refuses { sync.apply(duplicates, Action.SyncNew) }

        // Delete only the second duplicate; first stays with unchanged ciphertext.
        val firstRecord = host!!.records.first()
        val afterDelete = sync.apply(duplicates, Action.Delete, duplicates.rows.last())
        assertEquals(listOf(firstRecord), host!!.records)
        assertTrue(host!!.deleted.isEmpty())
        assertEquals(1, afterDelete.rows.size)
        assertEquals(1, saved.list().size)

        // Upload replaces the remaining copy.
        val replaced = sync.apply(afterDelete, Action.Upload, afterDelete.rows.single())
        assertTrue(replaced.rows.single().synced)
        val removed = sync.apply(replaced, Action.Delete, replaced.rows.single())
        assertTrue(key.open(host).isEmpty())
        assertNotNull(removed.rows.single().phone)
        assertNull(removed.rows.single().computer)
        assertEquals(1, saved.list().size)
    }

    @Test fun lostReplyReconcilesRetryAndDivergence() = runBlocking {
        saveLocal()
        val shown = sync.compare()
        loseReply = true
        refuses { sync.apply(shown, Action.SyncNew) }
        assertNotNull(sync.pending)
        // Remote matches replacement -> commits cleanly.
        val committed = sync.resolvePending(shown)
        assertTrue(committed is VaultSync.PendingResolution.Committed)
        assertNull(sync.pending)
        assertTrue((committed as VaultSync.PendingResolution.Committed).comparison.rows.single().synced)

        // Simulate lost write that did not reach server -> CanRetry -> retryPending succeeds.
        val beforeDelete = committed.comparison
        val failedSync = VaultSync(saved, key, false, { true }, { host }) { _, _ -> error("Dropped") }
        refuses { failedSync.apply(beforeDelete, Action.Delete, beforeDelete.rows.single()) }
        val canRetry = failedSync.resolvePending(beforeDelete)
        assertTrue(canRetry is VaultSync.PendingResolution.CanRetry)

        // Diverged remote returns NeedsReload and preserves BOTH keys in pending until user explicitly compares again or leaves.
        host = remote(VaultItem.Login("other.test", "a", "b"))
        val diverged = failedSync.resolvePending(beforeDelete)
        assertTrue(diverged is VaultSync.PendingResolution.NeedsReload)
        assertNotNull(failedSync.pending)
        assertEquals(key.vault, failedSync.pending!!.previousKey.vault)
        assertEquals(key.vault, failedSync.pending!!.nextKey.vault)

        val retryDiverged = failedSync.retryPending(beforeDelete)
        assertTrue(retryDiverged is VaultSync.PendingResolution.NeedsReload)
        assertNotNull(failedSync.pending)
    }

    @Test fun canonicalKeyNormalizationAcceptsWhitespaceAndLineBreaksAndRefusesTampering() {
        val canonical = VaultItemsKey.generate()
        val parsed = VaultItemsKey.parse(canonical)
        val groups = canonical.removePrefix("LV2.").split('.')
        assertEquals(6, groups.size)

        // Space-separated, 2x3 line-break plate format, mixed dots + newlines, and surrounding whitespace all normalize.
        val variants = listOf(
            "  $canonical \n",
            "LV2. ${groups.joinToString(" ")}",
            "LV2.\n${groups[0]} ${groups[1]}\n${groups[2]} ${groups[3]}\n${groups[4]} ${groups[5]}",
            "LV2.${groups[0]}.${groups[1]}\n${groups[2]}.${groups[3]}\n${groups[4]}.${groups[5]}",
        )
        for (variant in variants) {
            assertEquals(canonical, VaultItemsKey.normalize(variant))
            assertEquals(parsed.vault, VaultItemsKey.parse(variant).vault)
        }

        // V1 key trims surrounding whitespace only.
        val v1 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        assertEquals(v1, VaultItemsKey.normalize("  $v1\n"))
        assertEquals(VaultItemsKey.parse(v1).vault, VaultItemsKey.parse("  $v1\n").vault)

        // Tampered character, missing separators, double dot, trailing dot all fail closed.
        val badChar = canonical.dropLast(1) + if (canonical.last() == 'A') "B" else "A"
        for (bad in listOf(
            badChar,
            "LV2.${groups.joinToString("")}",
            "LV2..${groups.joinToString(".")}",
            "$canonical.",
            "LV2.${groups.take(5).joinToString(" ")}",
        )) {
            assertTrue("Expected failure for $bad", runCatching { VaultItemsKey.parse(bad) }.isFailure)
        }
    }

    @Test fun retryRefusedAfterLostReplyReturnsToAUsableScreen() = runBlocking {
        saveLocal()
        var attempts = 0
        val retry = VaultSync(saved, key, true, { true }, { host }) { _, _ ->
            if (++attempts == 1) error("Dropped")
            throw LifeError.Failed("Payload Too Large", status = 413)
        }
        val shown = retry.compare()
        refuses { retry.apply(shown, Action.SyncNew) }
        assertTrue(retry.resolvePending(shown) is VaultSync.PendingResolution.CanRetry)
        val refusal = runCatching { retry.retryPending(shown) }.exceptionOrNull()
        assertTrue(refusal is LifeError.Failed && refusal.status == 413)
        assertNull(retry.pending)
        assertEquals(SyncStep.Review, afterPendingFailure(hasReview = true, isFull = true))
        assertEquals(SyncStep.Start, afterPendingFailure(hasReview = false, isFull = true))
        assertEquals(SyncStep.Start, afterPendingFailure(hasReview = true, isFull = false))
    }

    @Test fun http413AndFullCapClearPendingSoReviewStaysUsable() = runBlocking {
        saveLocal()
        val shown = sync.compare()

        val full413Sync = VaultSync(saved, key, true, { true }, { host }) { _, _ ->
            throw LifeError.Failed("Payload Too Large", status = 413)
        }
        val err413 = runCatching { full413Sync.apply(shown, Action.SyncNew) }.exceptionOrNull()
        assertTrue(err413 is LifeError.Failed && err413.status == 413)
        assertNull("HTTP 413 must clear pending", full413Sync.pending)

        val fullCapSync = VaultSync(saved, key, true, { true }, { host }) { _, _ ->
            throw VaultProblem(VAULT_FULL_MESSAGE)
        }
        val errCap = runCatching { fullCapSync.apply(shown, Action.SyncNew) }.exceptionOrNull()
        assertTrue(errCap is VaultProblem && errCap.words == VAULT_FULL_MESSAGE)
        assertNull("Pre-send full cap must clear pending", fullCapSync.pending)
    }

    @Test fun rotationReSealsAllLiveRecordsAndResetLeavesPhoneIntact() = runBlocking {
        saveLocal()
        val expiredCard = VaultItem.Card(card.number, card.holder, 4, 2001)
        host = remote(login, expiredCard)
        val shown = sync.compare()

        // Rotation with lost reply keeps both keys accessible until resolved.
        val rotatedKey = VaultItemsKey.parse(VaultItemsKey.generate())
        loseReply = true
        refuses { sync.rotate(shown, rotatedKey) }
        val pendingRotate = requireNotNull(sync.pending)
        assertEquals(key.vault, pendingRotate.previousKey.vault)
        assertEquals(rotatedKey.vault, pendingRotate.nextKey.vault)

        loseReply = false
        val resolution = sync.resolvePending(shown)
        assertTrue(resolution is VaultSync.PendingResolution.Committed)
        assertEquals(rotatedKey.vault, sync.activeKey.vault)
        assertEquals(2, rotatedKey.openRecords(host).size)
        refuses { key.open(host) }

        // Destructive reset replaces computer copy with empty Vault, leaves phone intact.
        val resetKey = VaultItemsKey.parse(VaultItemsKey.generate())
        val afterReset = sync.resetComputer(requireNotNull(host), resetKey)
        assertEquals(resetKey.vault, host!!.vault)
        assertTrue(host!!.records.isEmpty())
        assertTrue(host!!.deleted.isEmpty())
        assertEquals(1, saved.list().size)
        assertEquals(1, afterReset.rows.size)
        assertNull(afterReset.rows.single().computer)
    }

    @Test fun consolidationEnablesSingleUnlockSyncAndRetainsOriginalsOnFailure() = runBlocking {
        saveLocal()
        val second = ImportCandidate("other.test", "sample", "other-secret")
        saved.importBatch(listOf(second), listOf(card.payment()))
        val before = saved.snapshot()
        assertTrue(saved.needsConsolidation(before))

        // Denial keeps originals untouched.
        approve = false
        refuses { saved.consolidateForSync(before) }
        assertEquals(before, saved.snapshot())

        // Full disk keeps originals untouched.
        approve = true
        prefs.isFull = true
        refuses { saved.consolidateForSync(before) }
        assertEquals(before, saved.snapshot())
        prefs.isFull = false

        // Successful consolidation verifies every record and reduces future openForSync to 1 prompt.
        asked.clear()
        val consolidated = saved.consolidateForSync(before)
        assertFalse(saved.needsConsolidation(consolidated))
        asked.clear()
        val opened = saved.openForSync(consolidated)
        assertEquals(3, opened.size)
        assertEquals("Single unlock after consolidation", 1, asked.size)

        // Denial on the reused key asks once and writes nothing.
        asked.clear()
        approve = false
        refuses { saved.importForSync(consolidated, listOf(VaultItem.Login("third.test", "u", "p")), null) {} }
        assertEquals(1, asked.size)
        assertEquals(consolidated, saved.snapshot())
        approve = true

        // Future sync import reuses the single shared wrapped key.
        asked.clear()
        val imported = saved.importForSync(consolidated, listOf(VaultItem.Login("third.test", "u", "p")), null) {}
        assertFalse(saved.needsConsolidation(imported))
        assertEquals(1, asked.size)
    }

    @Test fun idnAndIpv6SitesNormalizeAndExpiredCardsMatchByIdentity() {
        val unicodeSite = siteOf("https://bücher.example/login")
        val punycodeSite = siteOf("https://xn--bcher-kva.example/login")
        assertNotNull(unicodeSite)
        assertEquals(unicodeSite, punycodeSite)
        assertEquals("xn--bcher-kva.example", VaultItem.Login(unicodeSite!!, "a", "p").site)

        val ipv6Upper = siteOf("https://[2001:DB8::1]:8443/login")
        val ipv6Lower = siteOf("https://[2001:db8:0:0::1]:8443/other")
        assertEquals("[2001:db8::1]:8443", ipv6Upper)
        assertEquals(ipv6Upper, ipv6Lower)
        assertEquals("[2001:db8::1]:8443", VaultItem.Login(ipv6Upper!!, "a", "p").site)

        val expiredA = VaultItem.Card(card.number, "A", 4, 2001)
        val expiredB = VaultItem.Card(card.number, "A", 4, 2001)
        assertTrue(expiredA.matches(expiredB))
        assertEquals(expiredA.identity, expiredB.identity)
        assertTrue(VaultRow(expiredA, expiredB, "1".repeat(32), false).unavailable)
    }

    @Test fun failedUnlockOrNewPairingNeverWrites() = runBlocking {
        host = remote(login)
        val shown = sync.compare()
        approve = false
        refuses { sync.apply(shown, Action.Import, shown.rows.single()) }
        assertTrue(saved.list().isEmpty())
        approve = true
        saveLocal()
        approve = false
        refuses { sync.compare() }
        approve = true
        val now = sync.compare()
        paired = false
        refuses { sync.apply(now, Action.Delete, now.rows.single()) }
        assertTrue(writes.isEmpty())
        assertEquals(1, saved.list().size)
    }

    @Test fun staleEditsOnEitherSideDuringAuthenticationStopTheWrite() = runBlocking {
        saveLocal()
        host = remote(login)
        val shown = sync.compare()
        duringCheck = { host = remote(login) }
        refuses { sync.apply(shown, Action.Import, shown.rows.single()) }
        duringCheck = {}
        val fresh = sync.compare()
        duringCheck = { saved.delete(fresh.local.logins.single()) }
        refuses { sync.apply(fresh, Action.Import, fresh.rows.single()) }
        assertTrue(saved.list().isEmpty())
        refuses { sync.apply(fresh, Action.Upload, fresh.rows.single()) }
        assertTrue(writes.isEmpty())
    }

    @Test fun missingComputerCopyOrFailedStorageNeverClearsOrReplacesLocalItems() = runBlocking {
        saveLocal()
        host = remote(login)
        val shown = sync.compare()
        val before = saved.snapshot()
        prefs.isFull = true
        refuses { sync.apply(shown, Action.Import, shown.rows.single()) }
        assertEquals(before, saved.snapshot())
        prefs.isFull = false
        device.key = null
        refuses { sync.compare() }
        assertEquals(before, saved.snapshot())
        host = null
        refuses { sync.compare() }
        assertTrue(writes.isEmpty())
    }

    @Test fun matchingCardFaceDoesNotMergeDifferentNumbers() = runBlocking {
        val other = VaultItem.Card("4000000000024242", "Other", 4, 2039)
        saved.importBatch(emptyList(), listOf(card.payment(), other.payment()))
        val next = VaultItem.Card(card.number, "Changed", card.month, card.year)
        host = remote(next, other)
        val shown = sync.compare()
        val changed = shown.rows.single { !it.synced }
        val after = sync.apply(shown, Action.Import, changed)
        assertTrue(after.rows.all { it.synced })
        assertEquals(2, saved.cards().size)
        assertTrue(sync.compare().rows.all { it.synced })
    }
}
