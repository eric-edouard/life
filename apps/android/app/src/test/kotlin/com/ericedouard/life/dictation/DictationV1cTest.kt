package com.ericedouard.life.dictation

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Pure JVM unit tests for Order V1c (`A245`, `A075`, `B64`):
 * `ComposerOwner.Chat` & `Naming` isolation, `DictationHost.leave` ownership safety,
 * `applyLandedText` target mismatch rejection / dedup / unsure guard, and pairing reset.
 */
class DictationV1cTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun chatAndNamingOwnersNeverCarryAcrossUnrelatedPages() {
        val chatA = ComposerOwner.Chat("chat:whatsapp|1")
        val chatB = ComposerOwner.Chat("chat:whatsapp|2")
        val draftEdit = ComposerOwner.Naming("draft-edit:dec_1:0")
        assertTrue(chatA.continuesComposer(chatA))
        assertFalse(chatA.continuesComposer(chatB))
        assertFalse(chatA.continuesComposer(ComposerOwner.Thread))
        assertFalse(chatA.continuesComposer(ComposerOwner.Matter("m1", resolved = true)))
        assertFalse(draftEdit.continuesComposer(chatA))
        assertFalse(draftEdit.continuesComposer(ComposerOwner.Naming("own-words:ins_1")))
        assertFalse(chatA.disarmsPendingSend(chatB))
    }

    @Test fun hostRestorePendingRecoverySurfacesThreadClipWithoutAutoUpload() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("v1c-restore"))
            val now = System.currentTimeMillis()
            val other = recovery.begin("chat:other", now - 1_000L, id = "rec-other")
            other.pcmFile.writeBytes(byteArrayOf(9, 8, 7))
            val threadRec = recovery.begin("thread", now, id = "rec-thread")
            threadRec.pcmFile.writeBytes(byteArrayOf(1, 2, 3, 4))

            var uploads = 0
            val engine = Dictation(
                scope = scope,
                begin = { error("should not start recording") },
                transcribe = { uploads++; Dictation.Written("Should not run", isUnsure = false) },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope)

            assertFalse(host.restorePendingRecovery(recovery, target = "missing"))
            // Reconnecting while focused in a non-thread composer never attaches a "thread" clip there.
            val chat = ComposerOwner.Chat("chat:a")
            host.focus(chat, recoveryTarget = "chat:a", destination = "chat:a")
            assertFalse(host.restorePendingRecovery(recovery, target = "thread"))
            assertNull(engine.state.value.activeRecoveryId)
            host.leave(chat)

            assertTrue(host.restorePendingRecovery(recovery, target = "thread"))
            assertEquals("rec-thread", engine.state.value.activeRecoveryId)
            assertEquals(Dictation.Phase.Rest, engine.state.value.phase)
            val problem = engine.state.value.problem as Dictation.Problem.NotWrittenRetry
            assertEquals(listOf<Byte>(1, 2, 3, 4), problem.audio.toList())
            assertEquals(0, uploads)

            // Subsequent restore does not overwrite an existing problem.
            assertFalse(host.restorePendingRecovery(recovery, target = "chat:other"))
            assertEquals("rec-thread", engine.state.value.activeRecoveryId)
        } finally {
            scope.cancel()
        }
    }

    @Test fun hostFocusSuspendsAcrossChatsAndLeaveOnlyClearsCurrentOwner() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("v1c-host"))
            var resets = 0
            val engine = Dictation(
                scope = scope,
                begin = {
                    val rec = recovery.begin(recoveryTargetForTest, System.currentTimeMillis(), id = "rec-chat")
                    rec.pcmFile.writeBytes(byteArrayOf(1, 2, 3))
                    DictationRun(level = { 0.3f }, recoveryId = rec.recording.id, finish = { byteArrayOf(1, 2, 3) })
                },
                transcribe = { Dictation.Written("On my way", isUnsure = false) },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope) { resets++ }
            val chatA = ComposerOwner.Chat("chat:a")
            val chatB = ComposerOwner.Chat("chat:b")

            host.focus(chatA, recoveryTarget = "chat:a", destination = "chat:a")
            engine.start()
            assertEquals(Dictation.Phase.Listening, engine.state.value.phase)

            // Switching chats suspends capture cleanly while preserving unlanded recovery audio.
            host.focus(chatB, recoveryTarget = "chat:b", destination = "chat:b")
            assertEquals(chatB, host.owner)
            assertEquals(Dictation.Phase.Rest, engine.state.value.phase)
            assertEquals(1, recovery.pending(recoveryTargetForTest).size)

            // Stale leave(chatA) does NOT clear chatB's ownership.
            engine.start()
            assertEquals(Dictation.Phase.Listening, engine.state.value.phase)
            host.leave(chatA)
            assertEquals(chatB, host.owner)
            assertEquals(Dictation.Phase.Listening, engine.state.value.phase)

            // leave(chatB) suspends and hands ownership back to Thread.
            host.leave(chatB)
            assertEquals(ComposerOwner.Thread, host.owner)
            assertEquals(Dictation.Phase.Rest, engine.state.value.phase)

            // Pairing change keeps recovery and resets uploader.
            host.onPairingChanged()
            assertEquals(1, resets)
            assertEquals("rec-chat", recovery.pending().single().id)
        } finally {
            scope.cancel()
        }
    }

    @Test fun applyLandedTextRejectsWrongTargetDedupsAndBlocksUnsureAutoSend() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("v1c-apply"))
            var unsure = true
            var recCounter = 0
            val engine = Dictation(
                scope = scope,
                begin = {
                    val rec = recovery.begin("chat:a", System.currentTimeMillis(), id = "r-${++recCounter}")
                    rec.pcmFile.writeBytes(byteArrayOf(9, 8))
                    DictationRun(level = { 0.5f }, recoveryId = rec.recording.id, finish = { byteArrayOf(9, 8) })
                },
                transcribe = { Dictation.Written("Meet at 8", isUnsure = unsure) },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                sampleEveryMs = Long.MAX_VALUE,
            )
            engine.configure(Dictation.Target.Composer, suspending = false)
            engine.recoveryTarget = "chat:a"
            engine.liveDestination = { "chat:a" }

            engine.start()
            engine.send("chat:a")
            val landedUnsure = engine.state.value.landed!!

            // Wrong field target MUST ignore it and keep recovery intact.
            var applied = ""
            var autoSent = 0
            assertFalse(applyLandedText(engine, landedUnsure, "chat:b", "Hi", { applied = it }, { autoSent++ }))
            assertEquals("", applied)
            assertEquals(0, autoSent)
            assertEquals(1, recovery.pending("chat:a").size)

            // Matching target inserts once, deletes recovery, and NEVER auto-sends unsure words.
            var inserted: String? = null
            assertTrue(
                applyLandedText(
                    engine, landedUnsure, "chat:a", "Hi", { applied = it }, { autoSent++ },
                    onInserted = { range, text -> inserted = text.substring(range.min, range.max) },
                ),
            )
            assertEquals("only the new words are told as new", "Meet at 8", inserted?.trim())
            assertEquals("Hi Meet at 8", applied)
            assertEquals(0, autoSent)
            assertTrue(recovery.pending("chat:a").isEmpty())

            // Duplicate delivery is blocked.
            assertFalse(applyLandedText(engine, landedUnsure, "chat:a", "Hi", { applied = "dup" }, { autoSent++ }))
            assertEquals("Hi Meet at 8", applied)

            // Confident words stopped with Send auto-send once.
            unsure = false
            engine.start()
            engine.send("chat:a")
            val landedSure = engine.state.value.landed!!
            assertTrue(applyLandedText(engine, landedSure, "chat:a", "", { applied = it }, { autoSent++ }))
            assertEquals("Meet at 8", applied)
            assertEquals(1, autoSent)
        } finally {
            scope.cancel()
        }
    }

    @Test fun focusStackRestoresNestedOwnerAndDefaultsToThread() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val engine = Dictation(
                scope = scope,
                begin = { DictationRun(level = { 0.2f }, finish = { byteArrayOf(1) }) },
                transcribe = { Dictation.Written("Hi", isUnsure = false) },
                isPermissionRefused = { false },
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope)
            val chat = ComposerOwner.Chat("chat:a")
            val naming = ComposerOwner.Naming("draft-edit:dec_1:0")

            host.focus(chat, recoveryTarget = "chat:a", destination = "chat:a")
            host.focus(naming, recoveryTarget = "draft-edit:dec_1:0", destination = "draft-edit:dec_1:0")
            assertEquals(naming, host.owner)
            assertEquals("draft-edit:dec_1:0", engine.recoveryTarget)
            assertEquals("draft-edit:dec_1:0", engine.liveDestination?.invoke())

            host.leave(naming)
            assertEquals(chat, host.owner)
            assertEquals("chat:a", engine.recoveryTarget)
            assertEquals("chat:a", engine.liveDestination?.invoke())

            host.leave(chat)
            assertEquals(ComposerOwner.Thread, host.owner)
            assertEquals("thread", engine.recoveryTarget)
            assertEquals("thread", engine.liveDestination?.invoke())
        } finally {
            scope.cancel()
        }
    }

    @Test fun switchingChatsClearsInMemoryProblemAndRejectsStaleChatALanded() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val recovery = DictationRecoveryStore(temp.newFolder("v1c-privacy"))
            var shouldFail = true
            var recCounter = 0
            val engine = Dictation(
                scope = scope,
                begin = {
                    val rec = recovery.begin("chat:a", System.currentTimeMillis(), id = "priv-${++recCounter}")
                    rec.pcmFile.writeBytes(byteArrayOf(4, 5, 6))
                    DictationRun(level = { 0.5f }, recoveryId = rec.recording.id, finish = { byteArrayOf(4, 5, 6) })
                },
                transcribe = {
                    if (shouldFail) throw DictationHostFailure(java.io.IOException("offline"))
                    Dictation.Written("Secret for A", isUnsure = false)
                },
                isPermissionRefused = { false },
                recoveryStore = recovery,
                sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope)
            val chatA = ComposerOwner.Chat("chat:a")
            val chatB = ComposerOwner.Chat("chat:b")

            // Fail in Chat A -> in-memory Problem holds audio, disk recovery saved.
            host.focus(chatA, recoveryTarget = "chat:a", destination = "chat:a")
            engine.configure(Dictation.Target.Composer, suspending = false)
            engine.start()
            engine.pause()
            assertTrue(engine.state.value.problem is Dictation.Problem.NotReached)
            assertEquals(1, recovery.pending("chat:a").size)

            // Switch to Chat B -> in-memory Problem cleared so Chat B cannot show/retry A's audio; disk kept.
            host.focus(chatB, recoveryTarget = "chat:b", destination = "chat:b")
            assertNull(engine.state.value.problem)
            assertNull(engine.state.value.activeRecoveryId)
            assertEquals(1, recovery.pending("chat:a").size)

            // Unclaimed Landed from Chat A stays stamped with chat:a and is rejected after focusing Chat B.
            shouldFail = false
            host.focus(chatA, recoveryTarget = "chat:a", destination = "chat:a")
            engine.start()
            engine.send("chat:a")
            val landedA = engine.state.value.landed!!
            assertEquals("chat:a", landedA.recoveryTarget)

            host.focus(chatB, recoveryTarget = "chat:b", destination = "chat:b")
            var applied = ""
            var autoSent = 0
            assertFalse(applyLandedText(engine, landedA, "chat:b", "", { applied = it }, { autoSent++ }))
            assertEquals("", applied)
            assertEquals(0, autoSent)
        } finally {
            scope.cancel()
        }
    }

    private companion object {
        const val recoveryTargetForTest = "chat:a"
    }
}
