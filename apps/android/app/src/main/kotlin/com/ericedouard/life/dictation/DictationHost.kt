package com.ericedouard.life.dictation

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Coordinates the app's single shared [Dictation] instance with [ComposerOwner] transitions (`#5342`) and pairing
 * resets so dictation survives `Matter -> Thread` while disarming pending auto-send, and never leaks across pairings.
 */
class DictationHost(
    val dictation: Dictation,
    private val scope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val resetUpload: suspend () -> Unit = {},
) {
    private data class Entry(
        val owner: ComposerOwner,
        val recoveryTarget: String,
        val destination: String,
    )

    private val defaultEntry = Entry(ComposerOwner.Thread, "thread", "thread")
    private val stack = ArrayDeque<Entry>()
    private var restoreJob: Job? = null
    private val mounted = mutableMapOf<ComposerOwner, Int>()

    private val _owner = MutableStateFlow<ComposerOwner>(ComposerOwner.Thread)
    val ownerFlow: StateFlow<ComposerOwner> = _owner.asStateFlow()
    val owner: ComposerOwner get() = _owner.value

    /** Transitions focus to `next`, preserving active dictation across `resolvedInto` and `Matter -> Thread`. */
    fun focus(next: ComposerOwner, recoveryTarget: String, destination: String) {
        val previous = _owner.value
        val previousTarget = dictation.recoveryTarget
        val existing = stack.indexOfLast { it.owner == next }
        if (existing >= 0) stack.removeAt(existing)
        stack.addLast(Entry(next, recoveryTarget, destination))
        _owner.value = next
        if (previousTarget != recoveryTarget &&
            (isPinnedTarget(previousTarget) || isPinnedTarget(recoveryTarget))
        ) dictation.disarmSend()
        if (previous != next) {
            when {
                previous.disarmsPendingSend(next) -> {
                    dictation.disarmSend()
                    if (dictation.state.value.phase == Dictation.Phase.Rest && previousTarget != recoveryTarget) {
                        dictation.suspend(clearProblem = true)
                    }
                }
                !previous.continuesComposer(next) -> dictation.suspend(clearProblem = true)
            }
        }
        dictation.recoveryTarget = recoveryTarget
        dictation.keepsRecovery = next.keepsDictationRecovery
        dictation.liveDestination = { destination }
        dictation.pruneExpiredProblem()
        if (next.keepsDictationRecovery && dictation.state.value.phase == Dictation.Phase.Rest && dictation.state.value.problem == null) {
            dictation.recoveryStore?.let { scheduleRestore(it, recoveryTarget) }
        }
    }

    /** Removes `leaving` from the focus stack; if it was on top, suspends and restores the entry underneath. */
    fun leave(leaving: ComposerOwner) {
        val idx = stack.indexOfLast { it.owner == leaving }
        if (idx < 0) return
        val wasTop = idx == stack.lastIndex
        stack.removeAt(idx)
        if (!wasTop) return
        dictation.suspend(clearProblem = true)
        val restored = stack.lastOrNull() ?: defaultEntry
        _owner.value = restored.owner
        dictation.recoveryTarget = restored.recoveryTarget
        dictation.keepsRecovery = restored.owner.keepsDictationRecovery
        dictation.liveDestination = { restored.destination }
        if (restored.owner.keepsDictationRecovery) {
            dictation.recoveryStore?.let { scheduleRestore(it, restored.recoveryTarget) }
        }
    }

    /** One more composer on screen for `owner`: a chat's page and its draft's page overlap as one gives way to the other. */
    fun mount(owner: ComposerOwner) {
        mounted[owner] = (mounted[owner] ?: 0) + 1
    }

    /** One fewer; the last one leaves. */
    fun unmount(owner: ComposerOwner) {
        val left = (mounted.remove(owner) ?: return) - 1
        if (left > 0) mounted[owner] = left else leave(owner)
    }

    private fun scheduleRestore(recoveryStore: DictationRecoveryStore, target: String) {
        restoreJob?.cancel()
        restoreJob = scope.launch {
            val loaded = withContext(ioDispatcher) {
                val pending = recoveryStore.latestPending(target, nowMs = dictation.currentTimeMs()) ?: return@withContext null
                val pcm = runCatching { recoveryStore.loadPcm(pending.id) }.getOrNull()?.takeIf { it.isNotEmpty() }
                    ?: return@withContext null
                Triple(pending.id, pcm, pending.createdAtMs)
            } ?: return@launch
            if (dictation.recoveryTarget != target) return@launch
            if (target == defaultEntry.recoveryTarget && _owner.value != ComposerOwner.Thread) return@launch
            dictation.restorePendingRecovery(loaded.first, loaded.second, createdAtMs = loaded.third)
        }
    }

    /** Surfaces unlanded recovery audio for [id] without ever auto-uploading it. */
    fun restorePendingRecovery(id: String, pcm: ByteArray, target: String = defaultEntry.recoveryTarget, createdAtMs: Long? = null) {
        if (target == defaultEntry.recoveryTarget && _owner.value != ComposerOwner.Thread) return
        dictation.restorePendingRecovery(id, pcm, createdAtMs = createdAtMs)
    }

    /** Surfaces the newest unlanded recovery clip for [target] from disk (never auto-uploading it). */
    fun restorePendingRecovery(recoveryStore: DictationRecoveryStore, target: String = defaultEntry.recoveryTarget): Boolean {
        if (target == defaultEntry.recoveryTarget && _owner.value != ComposerOwner.Thread) return false
        val pending = recoveryStore.latestPending(target, nowMs = dictation.currentTimeMs()) ?: return false
        val pcm = runCatching { recoveryStore.loadPcm(pending.id) }.getOrNull()?.takeIf { it.isNotEmpty() } ?: return false
        dictation.restorePendingRecovery(pending.id, pcm, createdAtMs = pending.createdAtMs)
        return dictation.state.value.activeRecoveryId == pending.id
    }

    /** Pairing ended or switched: stops dictation, keeps recovery audio, resets incremental uploader, resets owner. */
    fun onPairingChanged() {
        restoreJob?.cancel()
        restoreJob = null
        stack.clear()
        _owner.value = ComposerOwner.Thread
        dictation.recoveryTarget = defaultEntry.recoveryTarget
        dictation.keepsRecovery = true
        dictation.liveDestination = { defaultEntry.destination }
        dictation.onPairingChanged()
        scope.launch { resetUpload() }
    }
}
