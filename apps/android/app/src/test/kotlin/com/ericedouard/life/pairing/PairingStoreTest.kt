package com.ericedouard.life.pairing

import com.ericedouard.life.connector.voiceHttp
import com.ericedouard.life.dictation.DictationAPI
import com.ericedouard.life.dictation.DictationRecoveryStore
import com.ericedouard.life.location.LocationRecorder
import com.ericedouard.life.pendant.LimitlessClock
import com.ericedouard.life.pendant.Outbox
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.press.Presses
import com.ericedouard.life.pendant.Uploader
import com.ericedouard.life.pendant.record
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.location.FixStore
import com.ericedouard.life.location.PlaceFix
import com.ericedouard.life.heylife.PendingWakeCancel
import com.ericedouard.life.voice.QuietRangeEntry
import com.ericedouard.life.voice.FileQuietRangeOutbox
import com.ericedouard.life.maclink.Seal
import com.ericedouard.life.settings.SettingsReminders
import com.ericedouard.life.settings.SettingsStore
import com.ericedouard.life.thread.ToldStore
import java.time.ZoneOffset
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingStoreTest {
    private val prefs = FakePreferences()
    private val seal = FlipSeal()
    private val store = PairingStore(prefs, seal, left = {})
    private val home = Pairing("https://home.example", "home-token-1234567", MacLinkAddress("a".repeat(52), "https://relay.example"))
    private fun credentials(id: String = "one", access: String = "access-1") = LifeCredentials(
        LifeEndpoint("https://home.example", "client", "https://home.example/token", "https://home.example/mcp"),
        LifeTokens(access, "refresh", 1), id,
    )

    private fun restarted(seal: Seal = this.seal) = PairingStore(prefs, seal, left = {})

    @Test fun repairingOnlyTheSameComputerKeepsWaitingAndHeldPressesAndFencesOldCallbacks() {
        val voice = home.copy(server = home.server + "/voice")
        for (next in listOf(voice.copy(localId = "new"), voice.copy(server = "https://away.example/voice"),
            voice.copy(macLink = MacLinkAddress("b".repeat(52), "https://relay.example")), voice.copy(macLink = null))) {
            val disk = FakePreferences()
            val presses = Presses(disk, now = { 50_000L })
            val computer = PairingStore(disk, seal, left = presses::disconnect, moved = presses::disconnect)
            computer.save(credentials())
            computer.pairing = voice
            val generation = presses.generation
            val key = com.ericedouard.life.voicePairingKey(voice)
            val report = com.ericedouard.life.press.ButtonReport("test", 40_000, elapsedMs = 10_000)
            val first = presses.receive(report, key, null)!!
            val held = presses.receive(report.copy(elapsedMs = 14_000, at = 44_000), key, 42_000, 43_000)!!
            disk.edit().putLong("lastUpload", 42).commit()
            computer.forget(Half.Life)
            computer.forget(Half.Voice)
            assertNull(presses.receive(report, key, null, expectedGeneration = generation))
            val fresh = credentials("new")
            computer.save(fresh.copy(endpoint = fresh.endpoint.copy(origin = next.server.removeSuffix("/voice"), macLink = next.macLink)))
            if (!voice.isSameComputer(next)) assertTrue(presses.waiting.isEmpty())
            computer.pairing = next
            val restarted = Presses(disk, now = { 50_000L })
            val id = com.ericedouard.life.voicePairingKey(next)
            assertTrue(restarted.waitingFor(id).isEmpty())
            restarted.reconnect(id, newGrant = true)
            assertTrue(restarted.waitingFor(key).isEmpty())
            if (voice.isSameComputer(next)) {
                assertEquals(listOf(first.press), restarted.waitingFor(id))
                assertEquals(listOf(held), restarted.unmarked(id))
            } else {
                assertTrue(restarted.waiting.isEmpty())
                assertTrue(restarted.unmarked(id).isEmpty())
                assertTrue(restarted.unmarked(key).isEmpty())
            }
            assertEquals(42L, disk.getLong("lastUpload", 0))
        }
    }

    @Test fun unknownComputerCannotInheritPressesEvenAtTheSameAddress() {
        val presses = Presses(prefs)
        val key = com.ericedouard.life.voicePairingKey(home.copy(macLink = null))
        presses.receive(com.ericedouard.life.press.ButtonReport("test", 40_000), key, null)!!
        presses.reconnect(key, newGrant = true)
        assertTrue(presses.waiting.isEmpty())
    }

    @Test fun bothPairingsSurviveARestartAndNoTokenIsReadableOnDisk() {
        store.pairing = home
        store.save(credentials())
        assertEquals(home, restarted().pairing)
        assertEquals(credentials(), restarted().load())
        assertEquals(PairingStatus("home.example", "home.example", pairingId = "one"), restarted().status.value)
        assertFalse(prefs.all.toString(), "token" in prefs.all.values.toString() || "access-1" in prefs.all.values.toString())
    }

    /** A phone paired before the pairings were sealed stays paired, and its plain tokens go. */
    @Test fun pairingWithTheVoiceServerIsToldOnceItIsKept() {
        var told = 0
        val store = PairingStore(prefs, seal, paired = { told++ }, left = {})
        store.save(credentials())
        assertEquals("Life's half sends no recordings", 0, told)
        store.pairing = home
        store.pairing = home
        assertEquals("the same computer again, with a new token", 2, told)
        store.pairing = null
        assertEquals(2, told)
    }

    /** Only a committed change resets computer caches. */
    @Test fun leavingAComputerIsTold() {
        val told = mutableListOf<String?>()
        lateinit var store: PairingStore
        store = PairingStore(prefs, seal, moved = { told += store.pairing?.server }, left = {})
        store.pairing = home
        told.clear()
        store.pairing = home.copy(localId = "another-token-1234567")
        assertEquals("the same computer, a new token", emptyList<String?>(), told)
        val elsewhere = home.copy(server = "https://elsewhere.example")
        prefs.isFull = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = elsewhere }
        assertTrue(told.isEmpty())
        assertEquals(home.server, restarted().pairing?.server)
        prefs.isFull = false
        store.pairing = elsewhere
        assertEquals(listOf(elsewhere.server), told)
        told.clear()
        store.pairing = elsewhere.copy(macLink = MacLinkAddress("b".repeat(52), "https://relay.example"))
        assertEquals("another computer's key at one address", 1, told.size)
        told.clear()
        store.pairing = null
        assertEquals(listOf<String?>(null), told)
    }

    @Test fun refusedGrantRepairAndComputerChangeKeepEveryCapture() = runBlocking {
        val dir = java.nio.file.Files.createTempDirectory("waiting").toFile()
        try {
            val fixes = FixStore(dir.resolve("locations"))
            val fix = PlaceFix(5.0, 0.0, 0.0, "2026-01-02T03:04:05Z")
            fixes.add(fix)
            val recovery = DictationRecoveryStore(dir.resolve("recovery"))
            val recording = recovery.begin("thread", System.currentTimeMillis())
            val audio = byteArrayOf(1, 2, 3)
            recording.pcmFile.writeBytes(audio)
            val quiet = FileQuietRangeOutbox(dir.resolve("quiet"))
            assertTrue(quiet.save(QuietRangeEntry("q", "previous", 1000, 6000, true, "previous")))
            Outbox(dir).apply { append(Uploader.SHARED_SOURCE, listOf(1L to record(1))); close() }
            suspend fun waiting() {
                assertEquals(listOf(fix), fixes.waiting())
                assertEquals(1L, Outbox(dir).count)
                assertEquals("q", quiet.all().single().id)
                assertTrue(audio.contentEquals(recovery.loadPcm(recording.recording.id)))
            }
            FakeLife().use { old ->
                val address = Pairing(old.origin + "/voice", "phone")
                val held = old.pair()
                store.save(held)
                store.pairing = address
                old.voice { it.answer(401) }
                old.token = { exchange, _ -> exchange.answer(400, """{"error":"invalid_grant"}""") }
                val http = MCPClient(store).voiceHttp(address, held, okhttp3.OkHttpClient())
                assertTrue(runCatching { LocationRecorder.sendFixes(fixes, address, http) }.isFailure)
                assertEquals(held, restarted().load())
                waiting()

                Kept(prefs, seal).put("sealedVoicePairing", """{"server":"${address.server}","token":"old"}""")
                val repair = PairingStore(prefs, seal, rekey = { _, _ -> throw java.io.IOException() }, left = {})
                assertNull(repair.pairing)
                repair.save(held)
                repair.pairing = address
                assertEquals(address, restarted().pairing)
                waiting()
            }
            FakeLife().use { next ->
                val repaired = restarted()
                val address = Pairing(next.origin + "/voice", "phone")
                val held = next.pair()
                prefs.isFull = true
                assertThrows(Kept.NotKept::class.java) { repaired.save(held) }
                prefs.isFull = false
                waiting()
                repaired.save(held)
                repaired.pairing = address
                waiting()
                val paths = java.util.Collections.synchronizedList(mutableListOf<String>())
                next.voice { exchange ->
                    val path = exchange.requestURI.path
                    paths.add(path)
                    exchange.requestBody.readBytes()
                    exchange.answer(200, when {
                        path.endsWith("/composer") -> """{"text":"draft"}"""
                        path.contains("/pages/") -> """{"highestPage":99,"labeledUntil":null}"""
                        else -> "{}"
                    })
                }
                val http = MCPClient(repaired).voiceHttp(address, held, okhttp3.OkHttpClient())
                LocationRecorder.sendFixes(fixes, address, http)
                assertTrue(fixes.waiting().isEmpty())
                val bytes = recovery.loadPcm(recording.recording.id)
                assertEquals("draft", DictationAPI(address, http).sendComposer(bytes, false).text)
                assertTrue(recording.pcmFile.exists()) // Draft insertion still needs confirmation.
                val uploader = Uploader(address, Outbox(dir), dir, http, LimitlessClock(PendantStore(prefs)),
                    Presses(prefs), quietOutbox = quiet, quietPairingId = "current") { error("Unexpected reband") }
                assertTrue(uploader.upload())
                assertTrue(quiet.all().isEmpty())
                assertEquals(0L, Outbox(dir).count)
                assertEquals(listOf("/voice/location-history", "/voice/dictation/composer", "/voice/quiet-ranges"), paths.take(3))
                assertTrue(paths.last().contains("/pages/"))
            }
        } finally { dir.deleteRecursively() }
    }

    @Test fun interruptedUpgradeRetriesBeforePublishingTheNewAddress() {
        store.save(credentials())
        val key = "sealedVoicePairing"
        val old = """{"server":"https://home.example/voice","token":"old"}"""
        Kept(prefs, seal).put(key, old)
        val dir = java.nio.file.Files.createTempDirectory("pairing").toFile()
        try {
            val queues = listOf("quiet", "cancel").map { dir.resolve(it) }
            val fixes = dir.resolve("fixes")
            val fix = PlaceFix(5.0, 0.0, 0.0, "2026-01-02T03:04:05Z")
            FixStore(fixes).add(fix)
            val oldKey = "https://home.example/voice||old"
            val newKey = "https://home.example/voice||phone"
            val quiet = QuietRangeEntry("q", oldKey, 17, 29, true, "session")
            val cancel = PendingWakeCancel(oldKey, 17, 29)
            queues.first().writeText(Json.encodeToString(listOf(quiet)))
            queues.last().writeText(Json.encodeToString(listOf(cancel)))
            var interrupted = true
            fun start() = PairingStore(prefs, seal, paired = { error("paired") }, moved = { error("moved") }, rekey = { from, to ->
                com.ericedouard.life.connector.rekeyVoiceQueues(if (interrupted) queues.take(1) else queues,
                    com.ericedouard.life.voicePairingKey(from), com.ericedouard.life.voicePairingKey(to))
                if (interrupted) throw java.io.IOException()
            }, left = { error("left") })
            assertNull(start().pairing)
            assertEquals(old, Kept(prefs, seal)[key])
            interrupted = false
            repeat(2) {
                val upgraded = start()
                assertEquals(credentials(), upgraded.load())
                assertEquals(Pairing("https://home.example/voice", "phone"), upgraded.pairing)
                assertFalse(Kept(prefs, seal)[key]!!.contains("old"))
                assertEquals(listOf(fix), FixStore(fixes).waiting())
                assertEquals(listOf(quiet.copy(pairingId = newKey)), runBlocking { FileQuietRangeOutbox(queues.first()).all() })
                assertEquals(listOf(cancel.copy(pairingId = newKey)), Json.decodeFromString<List<PendingWakeCancel>>(queues.last().readText()))
            }
        } finally { dir.deleteRecursively() }
    }

    @Test fun aPlainPairingIsSealedOnce() {
        prefs.edit().putString("server", home.server).putString("token", home.localId)
            .putString("lifeCredentials", Json.encodeToString(credentials())).commit()
        // The Keystore does not answer at first: nothing is lost, and the next start does it.
        restarted(FlipSeal(isBusy = true))
        assertEquals(home.localId, prefs.getString("token", null))
        assertNull(restarted(FlipSeal(isBusy = true)).pairing)
        val sealed = restarted()
        assertEquals(home.copy(macLink = null, localId = "phone"), sealed.pairing)
        assertEquals(credentials(), sealed.load())
        assertEquals(setOf("sealedVoicePairing", "sealedLifePairing"), prefs.all.keys)
    }

    /** The Keystore fails at the first start after the update, then he pairs again: the old values never come back. */
    @Test fun plainValuesNeverReplaceANewerPairing() {
        prefs.edit().putString("server", "https://old.example").putString("token", "old-token-1234567").putString("mac", "a")
            .putString("relay", "b").putString("lifeCredentials", Json.encodeToString(credentials("old"))).commit()
        val late = FlipSeal(isBusy = true)
        val first = restarted(late)
        late.isBusy = false
        first.pairing = home
        assertEquals("the other half is not written yet", setOf("sealedVoicePairing", "lifeCredentials"), prefs.all.keys)
        first.save(credentials("new"))
        assertEquals(setOf("sealedVoicePairing", "sealedLifePairing"), prefs.all.keys)
        assertEquals(home, restarted().pairing)
        assertEquals("new", restarted().load()?.pairingId)
    }

    @Test fun forgettingAHalfNotYetSealedForgetsItsPlainValues() {
        prefs.edit().putString("server", home.server).putString("token", home.localId).commit()
        restarted(FlipSeal(isBusy = true)).forget(Half.Voice)
        assertTrue(prefs.all.isEmpty())
        assertNull(restarted().pairing)
    }

    /** What the pairing leaves is dropped as it ends, on what stands then: kept pages of one that could not be read too. */
    @Test fun whatAPairingLeavesGoesOnceItIsNoLongerHeld() {
        store.save(credentials())
        val seen = mutableListOf<PairingStatus>()
        lateinit var late: PairingStore
        late = PairingStore(prefs, FlipSeal(isBusy = true)) { seen += late.status.value }
        assertTrue("unread is still paired", late.status.value.isPairedWithLife)
        late.forget(Half.Life)
        assertEquals(listOf(PairingStatus()), seen)
        assertFalse(late.status.value.isPairedWithLife)
        assertFalse(PairingStatus(server = "home.example").isPairedWithLife)
        assertTrue(PairingStatus(life = "home.example").isPairedWithLife)
    }

    /** Every encrypted link reads the same: only the id tells a screen that the pairing is another. A token renewed is not. */
    @Test fun anotherPairingIsAnotherStatusOverTheSameWords() {
        fun encrypted(id: String, mac: String) = credentials(id).let {
            it.copy(endpoint = it.endpoint.copy(origin = "http://127.0.0.1:1", macLink = MacLinkAddress(mac.repeat(52), "https://relay.example")))
        }
        store.save(encrypted("one", "a"))
        val first = store.status.value
        store.swap("one", encrypted("one", "a").copy(tokens = LifeTokens("access-2", "refresh-2", 2)))
        store.look()
        assertEquals(first, store.status.value)
        store.save(encrypted("two", "b"))
        assertEquals(first.life, store.status.value.life)
        assertEquals("two", store.status.value.pairingId)
    }

    /** Stored and unreadable is not "Not paired", and he is paired again as soon as it reads. */
    @Test fun aPairingThatCannotBeReadSaysSoUntilItCan() {
        store.pairing = home
        store.save(credentials())
        val late = FlipSeal(isBusy = true)
        val started = restarted(late)
        assertEquals(PairingStatus(unread = Half.entries.toSet()), started.status.value)
        assertEquals("Can’t be read right now", started.status.value.words(Half.Life))
        assertEquals("Not paired", PairingStatus().words(Half.Life))
        started.look()
        assertEquals(Half.entries.toSet(), started.status.value.unread)
        late.isBusy = false
        started.look()
        assertEquals(PairingStatus("home.example", "home.example", pairingId = "one"), started.status.value)
        late.isBusy = true
        started.look()
        assertEquals("once read it stays read", emptySet<Half>(), started.status.value.unread)
    }

    /** Another version of the app wrote it, in a shape this one does not know: no crash, nothing erased, never "Not paired". */
    @Test fun aPairingInAnotherShapeIsUnreadAndStays() {
        val noHost = listOf("not an address", "https://", "home").map { Json.encodeToString(home.copy(server = it)) } +
            Json.encodeToString(credentials().let { it.copy(endpoint = it.endpoint.copy(origin = "not an address")) })
        val other = listOf("not json", """{"later":1}""", "[]") + noHost
        for (value in other) {
            val stored = Base64.getEncoder().encodeToString(seal.close(value.toByteArray()))
            prefs.edit().putString("sealedVoicePairing", stored).putString("sealedLifePairing", stored).commit()
            val started = restarted()
            assertNull(started.pairing)
            assertNull(started.load())
            val both = Half.entries.toSet()
            assertEquals(PairingStatus(unread = both, unknown = both), started.status.value)
            assertFalse("a restart changes nothing", "restart" in started.status.value.unreadWords(Half.Life))
            assertFalse(started.swap("one", credentials()))
            assertEquals(setOf(stored), prefs.all.values.toSet())
        }
        restarted().save(credentials())
        assertEquals("pairing again replaces it", credentials(), restarted().load())
    }

    /** One key seals both halves: replacing it as he pairs one keeps the other. */
    @Test fun aReplacedKeySealsTheOtherHalfAgain() {
        // Told apart by what each key adds: a new key opens nothing of the last one's.
        var key = 1.toByte()
        var isBroken = false
        val keyed = object : Seal {
            override fun close(open: ByteArray) = byteArrayOf(key) + open.also { check(!isBroken) }
            override fun open(sealed: ByteArray): ByteArray {
                check(!isBroken)
                if (sealed.first() != key) throw Seal.Unopenable()
                return sealed.drop(1).toByteArray()
            }
            override fun drop() { key++; isBroken = false }
            override fun doesAnotherWork() = true
        }
        val phone = restarted(keyed)
        phone.save(credentials())
        isBroken = true
        phone.renewIfBroken()
        phone.pairing = home
        assertEquals(credentials(), restarted(keyed).load())
        assertEquals(home, restarted(keyed).pairing)
    }

    @Test fun aPairingThePhoneCannotKeepLeavesTheOneBefore() {
        store.pairing = home
        store.save(credentials())
        prefs.isFull = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home.copy(localId = "work-token-1234567") }
        prefs.isFull = false
        seal.isBusy = true
        assertThrows(Kept.NotKept::class.java) { store.save(credentials("two")) }
        assertEquals(home, store.pairing)
        assertEquals("one", store.load()?.pairingId)
        // Cannot be opened now: not paired for now, and what is stored stays.
        assertNull(restarted().load())
        seal.isBusy = false
        assertEquals(credentials(), restarted().load())
    }

    @Test fun twoFailedSavesAndARestartNeverSpendAnUnsavedRefresh() = runBlocking {
        FakeLife().use { life ->
            val initial = life.pair()
            store.save(initial)
            val client = MCPClient(store)
            seal.isBusy = true
            assertEquals("access-2", client.bearer(initial.pairingId, "access-1"))
            assertEquals("access-2", client.bearer(initial.pairingId, null))
            assertEquals(1, life.refreshes)
            assertFalse(store.swap("another", credentials("another")))
            seal.isBusy = false
            prefs.isFull = true
            assertEquals("access-2", client.bearer(initial.pairingId, "access-2"))
            assertEquals(initial.tokens.refresh, store.load()?.tokens?.refresh)
            prefs.isFull = false
            val afterDeath = restarted()
            assertEquals(initial, afterDeath.load())
            assertEquals("access-2", MCPClient(afterDeath).bearer(initial.pairingId, "access-1"))
            assertEquals(3, life.refreshes)
            assertEquals("refresh-2", restarted().load()?.tokens?.refresh)
        }
    }

    @Test fun forgettingAHalfLeavesTheOther() {
        prefs.edit().putString("${AnswerStore.PREFIX}one/dec/send", "key").commit()
        store.pairing = home
        store.save(credentials())
        store.forget(Half.Voice)
        assertNull(restarted().pairing)
        assertEquals(credentials(), restarted().load())
        store.forget(Half.Life)
        assertNull(restarted().load())
        assertEquals(PairingStatus(), store.status.value)
        assertTrue(prefs.all.isEmpty())
    }

    @Test fun whatBelongsToAPairingGoesWithIt() {
        val mine = listOf(AnswerStore.PREFIX + "answer_taps", ToldStore.NAME, SettingsStore.REMINDERS, "omi")
        for (name in mine + "answerKey/dec_1") prefs.edit().putString(name, "x").apply()
        val pairing = restarted()
        // The last app's tap keys go as soon as this one starts.
        assertEquals(mine.toSet(), prefs.all.keys)
        pairing.save(credentials())
        assertEquals(setOf("omi", "sealedLifePairing"), prefs.all.keys)
    }

    /** "Never" was about the last computer's backup: the next one's stopped backup shows, now and after a restart. */
    @Test fun whatHePutAwayEndsWithItsPairing() {
        val settings = SettingsStore(prefs)
        val pairing = PairingStore(prefs, seal, left = settings::forgetReminders)
        pairing.save(credentials())
        settings.changeReminders { it.putAway("backup", SettingsReminders.Choice.Never, 1_000, ZoneOffset.UTC) }
        pairing.swap("one", credentials(access = "access-2"))
        assertTrue("a refresh is the same pairing", SettingsStore(prefs).reminders.value.isAway("backup", 1_000))
        pairing.save(credentials("two"))
        assertFalse(settings.reminders.value.isAway("backup", 1_000))
        assertFalse(SettingsStore(prefs).reminders.value.isAway("backup", 1_000))
    }

    /** Android shows a write that failed to every later read: a first pairing not kept must not look kept. */
    @Test fun aFirstPairingThatFailsOnAFullDiskLeavesNone() {
        prefs.edit().putString("${AnswerStore.PREFIX}one/dec/send", "key").commit()
        prefs.isFull = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home }
        assertThrows(Kept.NotKept::class.java) { store.save(credentials()) }
        assertNull(store.pairing)
        assertNull(store.load())
        assertEquals("what goes with a pairing stays with it", setOf("${AnswerStore.PREFIX}one/dec/send"), prefs.all.keys)
    }

    /** Life refused the refresh and the disk is full: the call says unknown phone, keeps the pairing, and nothing crashes. */
    @Test fun aRefusedPairingKeepsItsPairingOnAFullDisk() = FakeLife().use { life ->
        val held = life.pair()
        val saved = held.copy(tokens = held.tokens.copy(refresh = "unknown", expiresAt = 0))
        store.save(saved)
        life.token = { exchange, _ -> exchange.answer(400, """{"error":"invalid_grant"}""") }
        prefs.isFull = true
        val failure = runBlocking { runCatching { MCPClient(store).call(held.pairingId, "read_life_conversation") }.exceptionOrNull() }
        assertEquals(LifeError.UnknownPhone, failure)
        prefs.isFull = false
        assertEquals(saved, restarted().load())
    }

    @Test fun aBrokenKeyIsReplacedAsHePairsAndABusyOneIsKept() {
        store.pairing = home
        seal.isBroken = true
        assertThrows(Kept.NotKept::class.java) { store.pairing = home.copy(localId = "work-token-1234567") }
        store.renewIfBroken()
        store.pairing = home.copy(localId = "work-token-1234567")
        assertEquals("work-token-1234567", restarted().pairing?.localId)
        seal.isBusy = true
        seal.isBroken = true
        store.renewIfBroken()
        assertTrue("a failure that may pass drops nothing", seal.isBroken)
    }

    @Test fun aLinkElsewhereIsToldFromTheSamePlace() {
        val mac = home.macLink!!
        val other = mac.copy(mac = "b".repeat(52))
        assertFalse("nothing to replace", store.isElsewhere(PairLink(null, home)))
        store.pairing = home
        store.save(credentials())
        assertFalse(store.isElsewhere(PairLink(LifePairing("https://home.example", "ABC234"), home.copy(localId = "another-token-123"))))
        assertTrue(store.isElsewhere(PairLink(null, home.copy(server = "https://work.example"))))
        assertTrue(store.isElsewhere(PairLink(LifePairing("https://work.example", "ABC234"), null)))
        assertTrue("the same loopback address, another computer", store.isElsewhere(PairLink(null, home.copy(macLink = other))))
        store.forget(Half.Life)
        val unread = restarted(FlipSeal(isBusy = true))
        assertTrue("where an unread one leads is not known", unread.isElsewhere(PairLink(null, home)))
        assertFalse("the half not paired replaces nothing", unread.isElsewhere(PairLink(LifePairing("https://home.example", "ABC234"), null)))
    }

    @Test fun ofPairingMatchesFeatureStorePrefixes() {
        val expected = listOf(
            AnswerStore.PREFIX,
            ToldStore.NAME,
            com.ericedouard.life.cards.CardsTold.NAME,
            com.ericedouard.life.connection.ReachStore.NAME,
            com.ericedouard.life.connection.HostMoveState.NAME,
            SettingsStore.REMINDERS,
            com.ericedouard.life.update.HostUpdates.NAME,
            com.ericedouard.life.push.NotificationWordingStore.KEY,
            com.ericedouard.life.push.NotificationSounds.KEY,
            com.ericedouard.life.thread.ReplyStore.KEY,
            com.ericedouard.life.onboarding.SetupWalkCursor.KEY,
            com.ericedouard.life.thread.ReminderRingerStore.PLAN_KEY,
            com.ericedouard.life.thread.ReminderRingerStore.PAST_KEY,
            com.ericedouard.life.thread.ReminderRingerStore.ALARMS_KEY,
            com.ericedouard.life.thread.ReminderRingerStore.WARNED_INEXACT_KEY,
            com.ericedouard.life.unlock.UnlockStore.PREFIX,
            com.ericedouard.life.health.HealthCursorStore.PREFIX,
            com.ericedouard.life.connection.WebAddressProver.PREFIX,
            com.ericedouard.life.livevoice.LiveVoicePresenceStore.PREFIX,
            com.ericedouard.life.signin.VaultKeyRetention.PREFIX,
        )
        assertEquals(expected, PairingStore.OF_PAIRING)
    }
}
