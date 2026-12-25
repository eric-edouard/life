package com.ericedouard.life.wear

import android.content.SharedPreferences
import com.ericedouard.life.watch.ComplicationReading
import com.ericedouard.life.watch.FaceNote
import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Order W1b `:wear` module: non-queued live `PhoneCommandClient` behavior (unreachable,
 * timeout, matched reply, caller cancellation), 1-minute `FaceNote` complication override and automatic expiry
 * (`C146`/`C147`), Hidden-in-Life `clearContent()` face-note wipe, and unpair wipe.
 */
class WatchActingWearTest {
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

    @Test fun commandClientFailsImmediatelyWhenPhoneUnreachableWithoutQueueing() = runBlocking {
        val now = 100_000L
        var sendAttempts = 0
        var complicationRefreshes = 0
        val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val store = WatchSnapshotStore(MemoryPrefs(), onChanged = { complicationRefreshes += 1 })
            val client = PhoneCommandClient(
                sender = {
                    sendAttempts += 1
                    false
                },
                store = store,
                now = { now },
                timeoutMillis = 200L,
                appScope = appScope,
            )

            val reply = client.send(WatchCommand.SetRecording("cmd-1", toRecord = false), "Pausing…")
            assertFalse(reply.ok)
            assertEquals("No phone", reply.outcome)
            assertEquals(1, sendAttempts)
            assertEquals("No phone", store.faceNote.value?.text)
            assertEquals(now + FaceNote.DEFAULT_DURATION_MILLIS, store.faceNote.value?.untilMillis)
            assertTrue(complicationRefreshes >= 2)
        } finally {
            appScope.cancel()
        }
    }

    @Test fun commandClientTimesOutAndIgnoresLateReplies() = runBlocking {
        val now = 200_000L
        val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = WatchSnapshotStore(MemoryPrefs())
            val client = PhoneCommandClient(
                sender = { true },
                store = store,
                now = { now },
                timeoutMillis = 60L,
                appScope = appScope,
            )

            val reply = client.send(WatchCommand.SetRecording("cmd-timeout", toRecord = true), "Resuming…")
            assertFalse(reply.ok)
            assertEquals("No answer", reply.outcome)
            assertEquals("No answer", store.faceNote.value?.text)

            // Late reply arriving after timeout is cleanly ignored.
            val late = WatchCommandReply("cmd-timeout", ok = true, outcome = "Recording")
            assertFalse(client.deliverReply(late.encode()))
        } finally {
            appScope.cancel()
        }
    }

    @Test fun commandClientMatchesLiveReplyAndSurvivesCallerCancellation() = runBlocking {
        val now = 300_000L
        val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = WatchSnapshotStore(MemoryPrefs())
            val client = PhoneCommandClient(
                sender = { bytes ->
                    assertNotNull(WatchCommand.decode(bytes))
                    true
                },
                store = store,
                now = { now },
                timeoutMillis = 1_000L,
                appScope = appScope,
            )

            // Normal live request-reply match.
            val job = async {
                client.send(
                    WatchCommand.AnswerCard("cmd-send", "dec_1", "v1", WatchCommand.CardAction.Send),
                    "Sending…",
                )
            }
            delay(20)
            assertFalse(client.deliverReply(WatchCommandReply("other", ok = true, outcome = "Wrong").encode()))
            assertTrue(client.deliverReply(WatchCommandReply("cmd-send", ok = true, outcome = "Sent", detail = "Sent to Kit.").encode()))

            val reply = job.await()
            assertTrue(reply.ok)
            assertEquals("Sent", reply.outcome)
            assertEquals("Sent to Kit.", reply.detail)
            assertEquals("Sent", store.faceNote.value?.text)
            assertEquals(now + FaceNote.DEFAULT_DURATION_MILLIS, store.faceNote.value?.untilMillis)

            // Navigating Back (cancelling caller coroutine) mid-send still captures the reply and updates FaceNote.
            val callerJob = launch {
                client.send(
                    WatchCommand.AnswerCard("cmd-back", "dec_2", "v1", WatchCommand.CardAction.Later),
                    "Saving…",
                )
            }
            delay(20)
            callerJob.cancel()
            delay(10)
            assertTrue(client.deliverReply(WatchCommandReply("cmd-back", ok = true, outcome = "Later", detail = "Saved for later.").encode()))
            delay(30)
            assertEquals("Later", store.faceNote.value?.text)
            assertEquals("Saved for later.", store.faceNote.value?.detail)
        } finally {
            appScope.cancel()
        }
    }

    @Test fun complicationShowsFaceNoteForOneMinuteThenRevertsAndClearsOnHiddenOrUnpair() {
        val t0 = 1_000_000L
        val prefs = MemoryPrefs()
        val store = WatchSnapshotStore(prefs)
        val rec = WatchRecordingGlance(
            connected = true,
            microphone = WatchRecordingGlance.Microphone.Recording,
            reportedAtMillis = t0,
            currentUntilMillis = t0 + 300_000L,
            battery = 84,
            batteryCurrentUntilMillis = t0 + 900_000L,
        )
        val snapshot = WatchSnapshot(
            sequence = 10L,
            sentAtMillis = t0,
            recording = rec,
            cardsReadAtMillis = t0,
            waitingCount = 2,
        )
        assertTrue(store.apply(snapshot.encode()))

        // Baseline reading without face note.
        val normal = ComplicationReading.of(store.snapshot.value, store.faceNote.value, t0)
        assertEquals("Rec", normal.shortText)
        assertEquals("84%", normal.shortTitle)
        assertEquals(WatchRecordingGlance.Request.Pause, normal.toggleRequest)

        // 1-minute outcome note takes priority on the watch face.
        val note = store.showFaceNote("Paused", "Recording paused.", nowMillis = t0)
        val duringNote = ComplicationReading.of(store.snapshot.value, note, t0 + 30_000L)
        assertEquals("Paused", duringNote.shortText)
        assertEquals("Recording paused.", duringNote.longText)
        assertNull("Tap should not re-trigger pause while outcome note is showing", duringNote.toggleRequest)
        assertEquals(t0 + FaceNote.DEFAULT_DURATION_MILLIS, nextRefreshMillis(snapshot, t0 + 30_000L, note))

        // After 1 minute, complication reverts cleanly to normal status.
        val afterExpiry = ComplicationReading.of(store.snapshot.value, note, t0 + FaceNote.DEFAULT_DURATION_MILLIS)
        assertEquals("Rec", afterExpiry.shortText)
        assertEquals(WatchRecordingGlance.Request.Pause, afterExpiry.toggleRequest)

        // Hidden-in-Life clearContent() (cardsReadAtMillis non-null -> null) clears FaceNote immediately while keeping recording.
        store.showFaceNote("Sent", "Sent to Kit.", nowMillis = t0 + 1_000L)
        val hiddenCleared = WatchSnapshot(
            sequence = 11L,
            sentAtMillis = t0 + 2_000L,
            recording = rec,
            cardsReadAtMillis = null,
            waitingCount = 0,
            cards = emptyList(),
        )
        assertTrue(store.apply(hiddenCleared.encode()))
        assertNull("Hidden-in-Life clearContent() must clear FaceNote", store.faceNote.value)
        assertNull("Cleared FaceNote must not survive reload", WatchSnapshotStore(prefs).faceNote.value)
        assertNotNull(store.snapshot.value?.recording)

        // Unpair wipe clears both snapshot and any active FaceNote.
        store.showFaceNote("Paused", "Recording paused.", nowMillis = t0 + 3_000L)
        assertTrue(store.apply(WatchSnapshot.cleared(sequence = 12L, sentAtMillis = t0 + 4_000L).encode()))
        assertNull(store.snapshot.value)
        assertNull(store.faceNote.value)
        val wiped = ComplicationReading.of(store.snapshot.value, store.faceNote.value, t0 + 4_000L)
        assertEquals("Life", wiped.shortText)
        // Unpaired pendant (recording == null) shows Life's mark opening the app, with no toggle request.
        val noPendant = ComplicationReading.of(
            WatchSnapshot(sequence = 13L, sentAtMillis = t0, recording = null, cardsReadAtMillis = t0, waitingCount = 0),
            null,
            t0,
        )
        assertEquals("Life", noPendant.shortText)
        assertNull(noPendant.shortTitle)
        assertEquals("Life", noPendant.longText)
        assertNull(noPendant.batteryPercent)
        assertNull(noPendant.toggleRequest)
    }
}
