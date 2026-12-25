package com.ericedouard.life.answers

import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Matter hold lease while editing a draft by hand (`MatterHoldLease.swift`, A162):
 * holds the matter (`hold(matter, true)`) so Life does not redraft under the owner's hands, and hands it back
 * (`hold(matter, false)`) on every exit. Guarantees at most one take and one hand-back per matter at a time;
 * a new take waits for any in-flight hand-back.
 */
class MatterHoldLease(
    private val scope: CoroutineScope,
    private val hold: suspend (matter: String, isHis: Boolean) -> Boolean = { _, _ -> false },
    private val pairing: () -> String? = { null },
) {
    data class Take(val token: String, val pairing: String?, val task: Deferred<Boolean>)

    private class PendingRelease(val token: String, val job: Job)
    private class ActiveHandBack(val token: String, val done: CompletableDeferred<Unit> = CompletableDeferred())

    private val takes = mutableMapOf<String, Take>()
    private val releases = mutableMapOf<String, PendingRelease>()
    private val handBacks = mutableMapOf<String, ActiveHandBack>()

    /** Whether a take of `matter` is in flight or holds it. */
    fun isTaking(matter: String): Boolean = matter in takes

    /** Reuses an active take of `matter` under `pairing`, cancelling any pending hand-back. */
    fun reuse(matter: String, pairing: String?): Take? {
        val existing = takes[matter] ?: return null
        if (existing.pairing != pairing) return null
        releases.remove(matter)?.job?.cancel()
        return existing
    }

    /** Takes `matter` under `pairing`, waiting for any in-flight hand-back first and checking `isStillWanted`. */
    fun take(matter: String, pairing: String?, isStillWanted: (String) -> Boolean): Take {
        val inFlightHandBack = handBacks[matter]
        val token = UUID.randomUUID().toString()
        val task = scope.async {
            if (inFlightHandBack != null) {
                inFlightHandBack.done.await()
                if (!isStillWanted(token)) {
                    if (takes[matter]?.token == token) takes.remove(matter)
                    return@async false
                }
            }
            if (pairing != this@MatterHoldLease.pairing()) {
                if (takes[matter]?.token == token) takes.remove(matter)
                return@async false
            }
            val held = hold(matter, true)
            if (!held && takes[matter]?.token == token) takes.remove(matter)
            held
        }
        return Take(token, pairing, task).also { takes[matter] = it }
    }

    /** Hands `matter` back after `take` finishes, unless failed, re-paired, cancelled, or taken over by a newer edit. */
    fun release(take: Take, matter: String, isTakenOver: () -> Boolean) {
        val releaseToken = UUID.randomUUID().toString()
        val job = scope.launch {
            val acquired = try {
                take.task.await()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                false
            }
            if (!coroutineContext.isActive) return@launch
            if (releases[matter]?.token == releaseToken) releases.remove(matter)
            if (!isTakenOver() && takes[matter]?.token == take.token) takes.remove(matter)
            if (!acquired || isTakenOver() || take.pairing != pairing()) return@launch
            handBack(matter)
        }
        releases[matter] = PendingRelease(releaseToken, job)
    }

    /** Hands `matter` back now unless a hand-back is already in flight; new takes wait for completion. */
    suspend fun handBack(matter: String) {
        if (matter in handBacks) return
        val token = UUID.randomUUID().toString()
        val active = ActiveHandBack(token)
        handBacks[matter] = active
        try {
            hold(matter, false).let { }
        } finally {
            if (handBacks[matter]?.token == token) {
                handBacks.remove(matter)
            }
            active.done.complete(Unit)
        }
    }

    /** A sent edit keeps the matter with the owner: clear the take without handing back. */
    fun keep(matter: String, token: String) {
        if (takes[matter]?.token == token) takes.remove(matter)
    }

    /** Waits for any in-flight hand-back of `matter` so the server never applies it after a sent edit. */
    suspend fun waitForHandBack(matter: String?) {
        if (matter == null) return
        handBacks[matter]?.done?.await()
    }

    /** New pairing or unpair: cancel all takes and releases and wake every waiter. */
    fun startOver() {
        takes.values.forEach { it.task.cancel() }
        takes.clear()
        releases.values.forEach { it.job.cancel() }
        releases.clear()
        val waiters = handBacks.values.toList()
        handBacks.clear()
        waiters.forEach { it.done.complete(Unit) }
    }
}
