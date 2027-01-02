package com.ericedouard.life.dictation

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Coordinates the app's [Dictation] with [ComposerOwner] transitions (`#5342`) and pairing
 * resets so dictation survives `Matter -> Thread` while disarming pending auto-send, and never leaks across pairings.
 * A dictation begun in the thread goes on while another field has his attention: that field gets the engine
 * `newPage` makes, and the thread's words land through `landAside`.
 */
class DictationHost(
    private val main: Dictation,
    private val scope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val newPage: (() -> Dictation)? = null,
    private val landAside: (Dictation, Dictation.Landed) -> Unit = { _, _ -> },
    /** The thread's own field is not before him, whether or not what is has one. */
    private val isAwayFromThread: () -> Boolean = { false },
    private val resetUpload: suspend () -> Unit = {},
) {
    private data class Entry(
        val owner: ComposerOwner,
        val recoveryTarget: String,
        val destination: String,
    )

    /** The engine of the field he is in. */
    var dictation: Dictation by mutableStateOf(main)
        private set

    /** The thread's, wherever he is. */
    val thread: Dictation get() = main

    private var page: Dictation? = null
    init { if (newPage != null) landsAside(main) }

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
        if (next == ComposerOwner.Thread && dictation !== main) {
            returnToMain(carries = previous.continuesComposer(next))
            // What goes on there is as he left it.
            if (main.isUnfinished && main.recoveryTarget == recoveryTarget) return
            return focus(next, recoveryTarget, destination)
        }
        val other = page ?: newPage?.invoke()?.also { page = it; landsAside(it) }
        if (next != ComposerOwner.Thread && dictation === main && other != null && main.isUnfinished &&
            main.recoveryTarget == defaultEntry.recoveryTarget
        ) {
            dictation = other
            other.suspend(clearProblem = true)
            return point(next, recoveryTarget, destination)
        }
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
        point(next, recoveryTarget, destination)
    }

    private fun landsAside(engine: Dictation) {
        scope.launch {
            engine.state.collect { now ->
                if (engine !== dictation || engine === main && isAwayFromThread()) now.landed?.let { landAside(engine, it) }
            }
        }
    }

    /** The thread's recording goes on with the app away, under its notification, for as long as this host lives. */
    fun showOutside(context: Context, isAppInFront: () -> Boolean) {
        DictationService.onStopRequested = { main.pause() }
        scope.launch {
            main.state.map { DictationOutside.of(it.phase, main.recoveryTarget, main.runStartedMs) }
                .distinctUntilChanged()
                .onCompletion { DictationService.show(context, null, isAppInFront = false) }
                .collect { DictationService.show(context, it, isAppInFront()) }
        }
    }

    /** He is back in the thread: what he said on a page he `carries` with him joins it once written. */
    private fun returnToMain(carries: Boolean) {
        val page = dictation
        dictation = main
        if (carries && page.state.value.phase != Dictation.Phase.Rest) {
            page.disarmSend()
            page.recoveryTarget = defaultEntry.recoveryTarget
            page.pause()
        } else page.suspend(clearProblem = true)
    }

    /** A new recording takes the microphone: the one in the field he left is written. */
    fun yieldTo(engine: Dictation) {
        if (engine !== main) main.pause()
    }

    /** Live voice takes the microphone: every recording is written. */
    fun stop() {
        main.stop()
        page?.stop()
    }

    /** Points the field's engine at `next`. */
    private fun point(next: ComposerOwner, recoveryTarget: String, destination: String) {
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
        val restored = stack.lastOrNull() ?: defaultEntry
        _owner.value = restored.owner
        if (restored.owner == ComposerOwner.Thread && dictation !== main) {
            returnToMain(carries = false)
            if (main.isUnfinished) return
        } else dictation.suspend(clearProblem = true)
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
        val targets = listOfNotNull(target, dictation.earlierRecoveryTarget(target))
        restoreJob = scope.launch {
            val loaded = withContext(ioDispatcher) {
                val pending = targets.firstNotNullOfOrNull { recoveryStore.latestPending(it, nowMs = dictation.currentTimeMs()) }
                    ?: return@withContext null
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
        page?.onPairingChanged()
        dictation = main
        dictation.recoveryTarget = defaultEntry.recoveryTarget
        dictation.keepsRecovery = true
        dictation.liveDestination = { defaultEntry.destination }
        dictation.onPairingChanged()
        scope.launch { resetUpload() }
    }
}
