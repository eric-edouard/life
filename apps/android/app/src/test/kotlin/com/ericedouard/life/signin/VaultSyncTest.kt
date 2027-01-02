package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.messaging.CodeSaves
import java.io.File
import okhttp3.ResponseBody.Companion.toResponseBody
import com.ericedouard.life.signin.VaultSync.Action
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class VaultSyncTest {
    private val scope = CoroutineScope(Dispatchers.Default)
    private val prefs = FakePreferences()
    private val device = MadeUpKey()
    private var approve = true
    private var duringCheck: suspend () -> Unit = {}
    private val saved = SavedLogins(prefs, device, { true }, scope) { _, _ ->
        duringCheck()
        if (approve) passed() else Outcome.NotPassed("Cancelled")
    }
    private val key = VaultItemsKey.parse(VaultItemsKey.generate())
    private var paired = true
    private var loseReply = false
    private var host: CodeSaves? = null
    private val writes = mutableListOf<CodeSaves.Change>()
    private val sync = VaultSync(saved, key, true, { paired }, { host }) { change ->
        val records = host?.records.orEmpty()
        val deleted = host?.deleted.orEmpty()
        check(change.vault == key.vault && (change.remove == null || records.any { it.id == change.remove }))
        writes += change
        host = CodeSaves(key.vault, records.filterNot { it.id == change.remove } + checkNotNull(change.save), deleted + listOfNotNull(change.remove))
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

    @Test fun sharedFixtureOpensThroughThePairedRoute() = runBlocking {
        val body = File("../../../fixtures/vault-sync.json").readText()
        val recovery = VaultItemsKey.parse("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
        FakeLife().use { life ->
            val credentials = life.pair()
            val store = FakeLife.Memory(credentials)
            val http = LifeOAuth.defaultHttp.newBuilder().addInterceptor { chain ->
                val request = chain.request()
                assertEquals("/vault/items", request.url.encodedPath)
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
            api.changeVaultItems(CodeSaves.Change(recovery.vault, recovery.seal(login)))
            store.held = life.pair()
            refuses { api.readVaultItems() }
        }
    }

    @Test fun canonicalKeyAuthenticatedIdsAndTombstones() = runBlocking {
        val text = VaultItemsKey.generate()
        assertEquals(43, text.length)
        refuses { VaultItemsKey.parse("$text=") }
        refuses { VaultItemsKey.parse("A".repeat(42) + "B") }
        val snapshot = remote(login, card)
        refuses { VaultItemsKey.parse(text).open(snapshot) }
        val (one, two) = snapshot.records
        refuses { key.open(CodeSaves(key.vault, listOf(one.copy(id = two.id)), emptyList())) }
        refuses { key.open(CodeSaves(key.vault, listOf(one), listOf(one.id))) }
        val marker = VaultItem.Deleted(one.id)
        refuses { key.open(remote(marker)) }
        refuses { key.open(CodeSaves(key.vault, listOf(key.seal(marker), key.seal(marker)), listOf(one.id))) }
        val sealed = key.seal(marker)
        val damaged = sealed.copy(sealed = (if (sealed.sealed.first() == 'A') "B" else "A") + sealed.sealed.drop(1))
        refuses { key.open(CodeSaves(key.vault, listOf(damaged), listOf(one.id))) }
        assertFalse("remove" in Json.encodeToString(CodeSaves.Change(key.vault, one)))
    }

    @Test fun explicitBulkCopySkipsConflictsAndDoesNotPersistSecrets() = runBlocking {
        saveLocal()
        val second = ImportCandidate("other.test", "sample", "other-secret")
        saved.importBatch(listOf(second))
        host = remote(login, card)
        val shown = sync.compare()
        assertEquals(2, shown.rows.count { it.isNew })
        assertTrue(writes.isEmpty())
        assertTrue(saved.cards().isEmpty())
        val after = sync.apply(shown, Action.SyncNew)
        assertEquals(2, after.rows.count { it.synced })
        assertEquals(1, writes.size)
        val conflict = after.rows.single { !it.synced }
        assertEquals("local-secret", (conflict.phone as VaultItem.Login).password)
        assertEquals("remote-secret", (conflict.computer as VaultItem.Login).password)
        assertTrue(sync.apply(after, Action.Import, conflict).rows.all { it.synced })
        assertEquals("remote-secret", (saved.read(saved.matching("https://${login.site}").single()) as SavedLogins.Read.Password).words)
        for (secret in listOf(login.password, second.password, card.number)) {
            assertFalse(secret in prefs.all.toString())
            assertFalse(secret in Json.encodeToString(host))
        }
    }

    @Test fun replacementAndExplicitDeletionKeepThePhoneCopy() = runBlocking {
        saveLocal()
        host = remote(login)
        val shown = sync.compare()
        val replaced = sync.apply(shown, Action.Upload, shown.rows.single())
        assertEquals(shown.rows.single().revision, writes.single().remove)
        assertTrue(replaced.rows.single().synced)
        val removed = sync.apply(replaced, Action.Delete, replaced.rows.single())
        assertTrue(key.open(host).isEmpty())
        assertEquals(replaced.rows.single().revision, writes.last().remove)
        assertNotNull(removed.rows.single().phone)
        assertNull(removed.rows.single().computer)
        assertEquals(1, saved.list().size)
        sync.compare()
        assertEquals(2, writes.size)
    }

    @Test fun lostReplyReconcilesAndDuplicateFirstSavesAreNeverBulkImported() = runBlocking {
        saveLocal()
        val shown = sync.compare()
        loseReply = true
        refuses { sync.apply(shown, Action.SyncNew) }
        assertTrue(sync.compare().rows.single().synced)
        refuses { sync.apply(shown, Action.SyncNew) }
        assertEquals(1, writes.size)
        host = remote(login, VaultItem.Login(login.site, login.account, "different"))
        val duplicates = sync.compare()
        assertTrue(duplicates.rows.all { it.duplicate && !it.isNew })
        refuses { sync.apply(duplicates, Action.SyncNew) }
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
