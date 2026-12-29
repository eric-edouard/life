package com.ericedouard.life.dictation

import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Regression tests for Gaps 69, 70, 72, 73: Android dictation recovery parity with iPhone. */
@OptIn(ExperimentalCoroutinesApi::class)
class DictationRecoveryParityTest {

    @Test fun chatDictationRecoversOnlyInItsOwnChatAfterRepairing() {
        val dir = createTempDirectory("dictation-repair-").toFile()
        val dispatcher = UnconfinedTestDispatcher()
        val scope = CoroutineScope(dispatcher + SupervisorJob())
        try {
            val store = DictationRecoveryStore(dir)
            val pcm = ByteArray(32_000) { 0x2A }
            var attempts = 0
            val engine = Dictation(
                scope = scope,
                begin = { _ ->
                    val started = store.begin(target = "chat:1", createdAtMs = 1_000L)
                    started.pcmFile.writeBytes(pcm)
                    DictationRun(level = { 0.4f }, recoveryId = started.recording.id) { pcm }
                },
                transcribe = {
                    if (++attempts == 1) Dictation.Written("") else Dictation.Written("Back in chat 1")
                },
                isPermissionRefused = { false },
                recoveryStore = store,
                nowMs = { 1_000L },
            )
            engine.configure(Dictation.Target.Composer, suspending = false)
            val host = DictationHost(engine, scope, ioDispatcher = dispatcher)

            // Start and fail a dictation in chat:1.
            host.focus(ComposerOwner.Chat("chat:1"), recoveryTarget = "chat:1", destination = "chat:1")
            engine.start()
            engine.pause()
            assertEquals(Dictation.Problem.NotWrittenRetry(pcm), engine.state.value.problem)

            // Re-pairing resets owner to Thread and clears the in-memory chat problem (never leaking to Thread).
            host.onPairingChanged()
            assertEquals(ComposerOwner.Thread, host.owner)
            assertNull(engine.state.value.problem)
            assertNull(engine.state.value.activeRecoveryId)

            // Returning to chat:1 restores chat:1's clip for Retry and lands in chat:1.
            host.focus(ComposerOwner.Chat("chat:1"), recoveryTarget = "chat:1", destination = "chat:1")
            assertEquals(Dictation.Problem.NotWrittenRetry(pcm), engine.state.value.problem)
            engine.fix { error("unexpected settings") }
            val landed = engine.state.value.landed!!
            assertEquals("Back in chat 1", landed.words)
            assertEquals("chat:1", landed.recoveryTarget)
            engine.confirmLanded(landed.recoveryId)
            assertNull(store.latestPending("chat:1", nowMs = 1_000L))
        } finally {
            scope.cancel()
            dir.deleteRecursively()
        }
    }

    @Test fun interruptedTapPreservesEarlierSavedClipAndDeletesLateAbortedStart() {
        val dir = createTempDirectory("dictation-abort-").toFile()
        val scope = CoroutineScope(UnconfinedTestDispatcher() + SupervisorJob())
        try {
            val store = DictationRecoveryStore(dir)
            val savedPcm = ByteArray(32_000) { 0x11 }
            val earlier = store.begin(target = "thread", createdAtMs = 1_000L)
            earlier.pcmFile.writeBytes(savedPcm)
            val beginGate = CompletableDeferred<DictationRun>()

            val engine = Dictation(
                scope = scope,
                begin = { beginGate.await() },
                transcribe = { Dictation.Written("") },
                isPermissionRefused = { false },
                recoveryStore = store,
                recoveryTarget = "thread",
                nowMs = { 2_000L },
            )
            engine.restorePendingRecovery(earlier.recording.id, savedPcm, createdAtMs = earlier.recording.createdAtMs)
            assertEquals(Dictation.Problem.NotWrittenRetry(savedPcm), engine.state.value.problem)

            // Tap starts and is immediately taken away before begin() completes.
            engine.start()
            engine.abortInterruptedStart()
            assertEquals(Dictation.Phase.Rest, engine.state.value.phase)
            assertEquals(Dictation.Problem.NotWrittenRetry(savedPcm), engine.state.value.problem)
            assertEquals(earlier.recording.id, engine.state.value.activeRecoveryId)

            // Late-finishing begin() must delete its own aborted clip so it never shadows the earlier saved clip.
            val aborted = store.begin(target = "thread", createdAtMs = 2_000L)
            aborted.pcmFile.writeBytes(ByteArray(1_000) { 0x7F })
            beginGate.complete(DictationRun(level = { 0f }, recoveryId = aborted.recording.id) { ByteArray(0) })

            assertEquals(earlier.recording.id, store.latestPending("thread", nowMs = 2_000L)?.id)
            assertTrue(!aborted.pcmFile.exists())
        } finally {
            scope.cancel()
            dir.deleteRecursively()
        }
    }

    @Test fun sevenDayLimitHoldsInMemoryEvenAcrossRetries() {
        val dir = createTempDirectory("dictation-expiry-").toFile()
        val scope = CoroutineScope(UnconfinedTestDispatcher() + SupervisorJob())
        try {
            val store = DictationRecoveryStore(dir)
            val pcm = ByteArray(32_000) { 0x33 }
            var now = 10_000L
            var calls = 0
            val engine = Dictation(
                scope = scope,
                begin = { _ ->
                    val started = store.begin(target = "thread", createdAtMs = now)
                    started.pcmFile.writeBytes(pcm)
                    DictationRun(level = { 0.5f }, recoveryId = started.recording.id) { pcm }
                },
                transcribe = {
                    calls++
                    Dictation.Written("")
                },
                isPermissionRefused = { false },
                recoveryStore = store,
                recoveryTarget = "thread",
                nowMs = { now },
            )
            engine.configure(Dictation.Target.Composer, suspending = false)

            engine.start()
            engine.pause()
            assertEquals(1, calls)
            assertEquals(Dictation.Problem.NotWrittenRetry(pcm), engine.state.value.problem)

            // Retry on day 6 fails again; must keep original timestamp.
            now += 6L * 86_400_000L
            engine.fix { error("unexpected settings") }
            assertEquals(2, calls)
            assertEquals(Dictation.Problem.NotWrittenRetry(pcm), engine.state.value.problem)

            // Past day 7 from original recording: Retry prunes and does not transcribe.
            now = 10_000L + DictationRecoveryStore.KEPT_FOR_MILLIS + 1_000L
            engine.fix { error("unexpected settings") }
            assertEquals(2, calls)
            assertNull(engine.state.value.problem)
            assertNull(engine.state.value.activeRecoveryId)
            assertTrue(store.pending(target = "thread", nowMs = now).isEmpty())
        } finally {
            scope.cancel()
            dir.deleteRecursively()
        }
    }
}
