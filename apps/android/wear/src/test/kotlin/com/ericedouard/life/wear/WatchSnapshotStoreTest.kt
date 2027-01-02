package com.ericedouard.life.wear

import android.content.SharedPreferences
import com.ericedouard.life.watch.WatchCard
import com.ericedouard.life.watch.WatchEvent
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for the `:wear` module: monotonic snapshot acceptance, unpair wipe persistence across restarts
 * (blocking stale pre-unpair Data Layer resurrection), freshness boundaries, and auto-refresh scheduling.
 */
class WatchSnapshotStoreTest {
    private class MemoryPrefs : SharedPreferences {
        private val map = linkedMapOf<String, Any?>()
        override fun getAll(): MutableMap<String, *> = map.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = map[key] as? String ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = map[key] as? Int ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = map[key] as? Long ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = map[key] as? Float ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = map[key] as? Boolean ?: defValue
        override fun contains(key: String?): Boolean = key in map
        override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = linkedMapOf<String, Any?>()
            private var clearAll = false
            override fun putString(k: String?, v: String?) = apply { if (k != null) pending[k] = v }
            override fun putStringSet(k: String?, v: MutableSet<String>?) = this
            override fun putInt(k: String?, v: Int) = apply { if (k != null) pending[k] = v }
            override fun putLong(k: String?, v: Long) = apply { if (k != null) pending[k] = v }
            override fun putFloat(k: String?, v: Float) = apply { if (k != null) pending[k] = v }
            override fun putBoolean(k: String?, v: Boolean) = apply { if (k != null) pending[k] = v }
            override fun remove(k: String?) = apply { if (k != null) pending[k] = null }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean { apply(); return true }
            override fun apply() {
                if (clearAll) map.clear()
                for ((k, v) in pending) if (v == null) map.remove(k) else map[k] = v
            }
        }
    }

    @Test fun acceptsMonotonicSnapshotsAndRejectsStaleOrMalformedDeliveries() {
        val prefs = MemoryPrefs()
        val store = WatchSnapshotStore(prefs)
        assertNull(store.snapshot.value)

        assertFalse(store.apply("not json"))
        assertNull(store.snapshot.value)

        val s10 = WatchSnapshot(sequence = 10L, sentAtMillis = 1000L, waitingCount = 2)
        assertTrue(store.apply(s10.encode()))
        assertEquals(s10, store.snapshot.value)

        // Duplicate and older sequence deliveries are dropped.
        assertFalse(store.apply(s10.encode()))
        val s9 = WatchSnapshot(sequence = 9L, sentAtMillis = 2000L, waitingCount = 5)
        assertFalse(store.apply(s9.encode()))
        assertEquals(10L, store.snapshot.value?.sequence)

        // Newer sequence replaces cleanly.
        val s11 = WatchSnapshot(sequence = 11L, sentAtMillis = 2000L, waitingCount = 0)
        assertTrue(store.apply(s11.encode()))
        assertEquals(s11, store.snapshot.value)
    }

    @Test fun clearedSnapshotWipesStorageAndBlocksPreUnpairResurrectionAcrossRestart() {
        val prefs = MemoryPrefs()
        val store = WatchSnapshotStore(prefs)
        val beforeUnpair = WatchSnapshot(
            sequence = 15L,
            sentAtMillis = 5000L,
            cardsReadAtMillis = 5000L,
            waitingCount = 1,
            cards = listOf(WatchCard("c1", "Old pairing card")),
        )
        assertTrue(store.apply(beforeUnpair.encode()))
        assertEquals(1, store.snapshot.value?.waitingCount)

        // Unpair wipe arrives with sequence 20.
        val wipe = WatchSnapshot.cleared(sequence = 20L, sentAtMillis = 6000L)
        assertTrue(store.apply(wipe.encode()))
        assertNull(store.snapshot.value)
        assertFalse("Stored snapshot JSON must be removed", prefs.all.values.joinToString().contains("Old pairing card"))

        // Simulate watch app restart: stale pre-unpair Data Layer delivery (seq 15) MUST stay rejected.
        val relaunched = WatchSnapshotStore(prefs)
        assertNull(relaunched.snapshot.value)
        assertFalse(relaunched.apply(beforeUnpair.encode()))
        assertNull(relaunched.snapshot.value)

        // A new pairing pushes seq 21 and is accepted cleanly.
        val newPairing = WatchSnapshot(sequence = 21L, sentAtMillis = 7000L, waitingCount = 1, cards = listOf(WatchCard("c2", "New")))
        assertTrue(relaunched.apply(newPairing.encode()))
        assertEquals("New", relaunched.snapshot.value?.cards?.single()?.title)
    }

    @Test fun freshnessBoundariesAndNextRefreshSchedule() {
        val t0 = 10_000_000L
        val snapshot = WatchSnapshot(
            sequence = 1L,
            sentAtMillis = t0,
            recording = WatchRecordingGlance(
                connected = true,
                microphone = WatchRecordingGlance.Microphone.Recording,
                reportedAtMillis = t0,
                currentUntilMillis = t0 + 300_000L,
                battery = 75,
                batteryCurrentUntilMillis = t0 + 900_000L,
            ),
            cardsReadAtMillis = t0,
            waitingCount = 1,
            cards = listOf(WatchCard("c1", "Reply")),
            nextEventReadAtMillis = t0,
            nextEvent = WatchEvent("Call", t0 + 1_800_000L),
            workReadAtMillis = t0,
            working = listOf("Checking mail"),
        )

        // Immediately fresh.
        assertEquals(1, snapshot.visibleCards(t0).size)
        assertEquals(1, snapshot.visibleWaitingCount(t0))
        assertFalse(snapshot.isCardsStale(t0))
        assertEquals("Call", snapshot.visibleEvent(t0)?.title)
        assertEquals(listOf("Checking mail"), snapshot.visibleWork(t0))
        assertEquals(t0 + 300_000L, nextRefreshMillis(snapshot, t0))

        // At +2h: cards are stale (still shown with age), work is dropped, past event is dropped.
        val t2h = t0 + 2 * 60 * 60_000L
        assertEquals(1, snapshot.visibleCards(t2h).size)
        assertTrue(snapshot.isCardsStale(t2h))
        assertNull(snapshot.visibleEvent(t2h))
        assertTrue(snapshot.visibleWork(t2h).isEmpty())

        // At +13h: cards are dropped completely.
        val t13h = t0 + 13 * 60 * 60_000L
        assertTrue(snapshot.visibleCards(t13h).isEmpty())
        assertNull(snapshot.visibleWaitingCount(t13h))
        assertNull(nextRefreshMillis(snapshot, t13h))
    }

    @Test fun anEmptyListIsNewsButAnAgedOutOrUnreadOneIsNot() {
        val t0 = 10_000_000L
        val empty = WatchSnapshot(sequence = 1L, sentAtMillis = t0, cardsReadAtMillis = t0, waitingCount = 0)
        assertFalse(empty.hasNoNews(t0))
        assertTrue(empty.hasNoNews(t0 + WatchSnapshot.DROPPED_AFTER_MILLIS))
        assertTrue(WatchSnapshot(sequence = 1L, sentAtMillis = t0).hasNoNews(t0))
        assertTrue(WatchSnapshot.cleared(sequence = 2L, sentAtMillis = t0).hasNoNews(t0))

        // A pendant's last known status still shows; a phone with no pendant has none to show.
        val pendant = WatchRecordingGlance(connected = false)
        assertFalse(empty.copy(recording = pendant).hasNoNews(t0 + WatchSnapshot.DROPPED_AFTER_MILLIS))
        val none = pendant.copy(statusHeadline = "No pendant")
        assertTrue(empty.copy(recording = none).hasNoNews(t0 + WatchSnapshot.DROPPED_AFTER_MILLIS))
    }
}
