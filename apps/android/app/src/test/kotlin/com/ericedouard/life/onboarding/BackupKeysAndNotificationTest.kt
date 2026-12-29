package com.ericedouard.life.onboarding

import android.content.SharedPreferences
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.settings.privacy.BackupKeys
import com.ericedouard.life.settings.privacy.HostBackup
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for S1b: HostBackup wire, BackupKeys sealing/healing/commit check/unpair survival, and notifications.test. */
class BackupKeysAndNotificationTest {
    private fun creds(id: String) = LifeCredentials(
        LifeEndpoint("https://home.example", "client", "https://home.example/token", "https://home.example/mcp"),
        LifeTokens("access-$id", "refresh-$id", 1),
        id,
    )

    private class FailingCommitPreferences(private val delegate: FakePreferences) : SharedPreferences by delegate {
        var failCommit = false
        override fun edit(): SharedPreferences.Editor {
            val inner = delegate.edit()
            return object : SharedPreferences.Editor by inner {
                override fun putString(key: String?, value: String?): SharedPreferences.Editor = apply { inner.putString(key, value) }
                override fun remove(key: String?): SharedPreferences.Editor = apply { inner.remove(key) }
                override fun commit(): Boolean = if (failCommit) false else inner.commit()
            }
        }
    }

    @Test fun decodesHostBackupFixture() {
        val text = File("../../../fixtures/wire/life/backup.json").readText()
        val parsed = LifeAPI.json.decodeFromString<HostBackup>(text)
        assertFalse(parsed.isKeyUnsaved)
        assertTrue(LifeAPI.json.decodeFromString<HostBackup>(text.replace("false", "true")).isKeyUnsaved)
        assertEquals(1, parsed.folders.size)
        assertEquals("iCloud Drive", parsed.folders[0].name)
        assertEquals("/made-up/iCloud", parsed.folders[0].path)
        assertEquals("80 GB free", parsed.folders[0].free)
    }

    @Test fun backupKeysSealsVerifiesDuplicateSafeAndSurvivesUnpair() {
        val prefs = FakePreferences()
        val seal = FlipSeal()
        var clock = 100L
        val keys = BackupKeys(prefs, seal, nowMillis = { ++clock })
        val pairing = PairingStore(prefs, seal, left = {})
        pairing.save(creds("pair-1"))

        assertTrue(keys.keep("recovery-key-alpha", "iCloud Drive"))
        assertTrue(keys.keep("recovery-key-beta", "Google Drive"))
        // Duplicate keep is idempotent and never replaces order or value.
        assertTrue(keys.keep("recovery-key-alpha", "Renamed"))

        val listed = keys.list()
        assertEquals(2, listed.size)
        assertEquals("Google Drive", listed[0].place)
        assertEquals("iCloud Drive", listed[1].place)
        // Stored values are sealed: plaintext key never appears in preferences.
        assertFalse(prefs.all.values.toString().contains("recovery-key-alpha"))
        assertEquals("recovery-key-alpha", keys.read(listed[1].id))
        assertEquals("recovery-key-beta", keys.read(listed[0].id))

        // Recovery keys intentionally survive unpairing & re-pairing a new computer (B238).
        pairing.forget(Half.Life)
        pairing.save(creds("pair-2"))
        assertEquals(2, keys.list().size)
        assertEquals("recovery-key-alpha", keys.read(BackupKeys.idOf("recovery-key-alpha")))
        assertNull(keys.read("missing"))

        // Busy/failing Keystore refuses to report keep as succeeded.
        val brokenKeys = BackupKeys(FakePreferences(), FlipSeal(isBusy = true))
        assertFalse(brokenKeys.keep("recovery-key-gamma", "Drive"))
    }

    @Test fun backupKeysHealsCorruptedSlotAndHandlesFailedCommit() {
        val base = FakePreferences()
        val prefs = FailingCommitPreferences(base)
        val seal = FlipSeal()
        val keys = BackupKeys(prefs, seal)

        // Failed commit returns false and leaves store clean.
        prefs.failCommit = true
        assertFalse(keys.keep("recovery-key-heal", "iCloud Drive"))
        assertTrue(keys.list().isEmpty())

        // Normal keep succeeds, then corrupt the sealed value in prefs; retry heals the slot.
        prefs.failCommit = false
        assertTrue(keys.keep("recovery-key-heal", "iCloud Drive"))
        val id = BackupKeys.idOf("recovery-key-heal")
        base.edit().putString("backupKeys.val.$id", "corrupted-ciphertext").commit()
        assertNull(keys.read(id))
        assertTrue(keys.keep("recovery-key-heal", "iCloud Drive"))
        assertEquals("recovery-key-heal", keys.read(id))
        assertEquals(1, keys.list().size)
    }

    @Test fun notificationsTestPushWordingAndFirstNotificationRunner() = runBlocking {
        val push = Push.of(mapOf("kind" to "notifications.test"))
        assertNotNull(push)
        assertEquals(PushKind.NOTIFICATIONS_TEST, push?.kind)
        assertEquals("Notifications work", push?.kind?.title)
        assertEquals("This is how Life reaches you.", push?.kind?.body)

        var checks = 0
        var sent = 0
        val ok = runFirstNotification(
            isTokenSent = { ++checks >= 3 },
            isReachable = { true },
            send = { sent++; true },
            waitOnce = {},
            maxTries = 5,
        )
        assertTrue(ok)
        assertEquals(1, sent)

        var sentWhenUnreachable = 0
        assertFalse(
            runFirstNotification(
                isTokenSent = { true },
                isReachable = { false },
                send = { sentWhenUnreachable++; true },
                waitOnce = {},
            ),
        )
        assertEquals(0, sentWhenUnreachable)

        assertFalse(
            runFirstNotification(
                isTokenSent = { false },
                isReachable = { true },
                send = { sentWhenUnreachable++; true },
                waitOnce = {},
                maxTries = 3,
            ),
        )
        assertEquals(0, sentWhenUnreachable)
    }
}
