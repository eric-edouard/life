package com.ericedouard.life.connection

import android.content.SharedPreferences
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.update.HostUpdateReply
import com.ericedouard.life.update.HostUpdates
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class InMemoryPrefs : SharedPreferences {
    private val map = mutableMapOf<String, Any?>()
    override fun getAll(): MutableMap<String, *> = map.toMutableMap()
    override fun getString(key: String?, defValue: String?): String? = map[key] as? String ?: defValue
    override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
    override fun getInt(key: String?, defValue: Int): Int = map[key] as? Int ?: defValue
    override fun getLong(key: String?, defValue: Long): Long = map[key] as? Long ?: defValue
    override fun getFloat(key: String?, defValue: Float): Float = map[key] as? Float ?: defValue
    override fun getBoolean(key: String?, defValue: Boolean): Boolean = map[key] as? Boolean ?: defValue
    override fun contains(key: String?): Boolean = map.containsKey(key)
    override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
        private val pending = mutableMapOf<String, Any?>()
        private val removed = mutableSetOf<String>()
        private var clearAll = false
        override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
        override fun putStringSet(key: String?, values: MutableSet<String>?) = apply {}
        override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
        override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
        override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
        override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
        override fun remove(key: String?) = apply { if (key != null) removed += key }
        override fun clear() = apply { clearAll = true }
        override fun commit(): Boolean {
            apply()
            return true
        }
        override fun apply() {
            if (clearAll) map.clear()
            removed.forEach(map::remove)
            map.putAll(pending)
        }
    }
    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
}

class HostMoveStateTest {
    @Test fun `moving state persists across relaunch and offline outages, and brief outage never triggers it`() {
        val prefs = InMemoryPrefs()
        var currentPairing: String? = "pair-old"
        val nowMs = 1_766_750_000_000L

        val state = HostMoveState(prefs, { currentPairing }, now = { nowMs })
        assertFalse(state.isMoving)

        // Brief outage alone never triggers moving state.
        state.noteOutage()
        assertFalse(state.isMoving)

        // Explicit hostMove.started push persists moving state.
        state.markMoving(forPairingId = "pair-old", parkedAtMs = nowMs, atMs = nowMs)
        assertTrue(state.isMoving)
        assertEquals(nowMs, state.startedAtMs)

        // Outage while moving keeps moving state intact.
        state.noteOutage()
        assertTrue(state.isMoving)

        // Relaunch (new HostMoveState instance reading same prefs) restores moving state.
        val relaunched = HostMoveState(prefs, { currentPairing }, now = { nowMs + 60_000L })
        assertTrue(relaunched.isMoving)
        assertEquals(nowMs, relaunched.startedAtMs)
    }

    @Test fun `verified replacement clears moving state while failed pairing keeps old pairing moving`() {
        val prefs = InMemoryPrefs()
        var currentPairing: String? = "pair-old"

        val state = HostMoveState(prefs, { currentPairing })
        state.markMoving(forPairingId = "pair-old")
        assertTrue(state.isMoving)

        // Failed/expired replacement keeps old pairing -> moving state remains active.
        state.syncPairing("pair-old")
        assertTrue(state.isMoving)

        // Verified replacement switches pairing -> moving state clears.
        currentPairing = "pair-new"
        state.syncPairing("pair-new")
        assertFalse(state.isMoving)
    }

    @Test fun `cancellation and resume on original host clears moving state`() {
        val prefs = InMemoryPrefs()
        val state = HostMoveState(prefs, { "pair-old" })

        state.applyHostHeader("2026-12-26T12:00:00.000Z", forPairingId = "pair-old")
        assertTrue(state.isMoving)

        // Original host answers without Life-Host-Moving header -> clears moving state.
        state.applyHostHeader(null, forPairingId = "pair-old")
        assertFalse(state.isMoving)

        val relaunched = HostMoveState(prefs, { "pair-old" })
        assertFalse(relaunched.isMoving)
    }

    @Test fun `HostUpdates forwards Life-Host-Moving header and ignores network outages`() = runBlocking {
        val prefs = InMemoryPrefs()
        val moveState = HostMoveState(prefs, { "pair-old" })
        var reply: () -> HostUpdateReply = { throw LifeError.Unreachable }

        val updates = HostUpdates(
            prefs = prefs,
            pairing = { "pair-old" },
            phoneOffer = { null },
            onHostMovingStatus = { id, header -> moveState.applyHostHeader(header, id) },
            exchange = { _, _ -> reply() },
        )

        // Outage never triggers moving state.
        updates.refresh()
        assertFalse(moveState.isMoving)

        // Parked host header enters moving state.
        reply = { HostUpdateReply.Inactive(hostMovingSince = "2026-12-26T12:00:00.000Z") }
        updates.refresh()
        assertTrue(moveState.isMoving)

        // Outage while parked preserves moving state.
        reply = { throw LifeError.TimedOut }
        updates.refresh()
        assertTrue(moveState.isMoving)

        // Original host resumes active (no header) -> clears moving state.
        reply = { HostUpdateReply.Inactive(hostMovingSince = null) }
        updates.refresh()
        assertFalse(moveState.isMoving)
    }
}
