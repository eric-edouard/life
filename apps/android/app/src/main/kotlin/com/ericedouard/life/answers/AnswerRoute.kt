package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.Option.Role
import kotlinx.serialization.Serializable
import java.security.MessageDigest
import java.util.UUID

/** Whether a tap may wait for Life to be back, or must be tried live. */
enum class DeliveryMode { SEND_NOW, QUEUE_IF_OUT_OF_REACH }

/** How one of his answers goes, decided as he gives it. Never two answers of one card at once: one running there is
 * never replaced or queued over. */
sealed interface AnswerRoute {
    /** No Life paired and nothing running on the card: refused on the card, before anything leaves. */
    data object Refused : AnswerRoute
    /** Decided for no Life while one runs on the card, or for a pairing that is gone: the card stays as it is. */
    data object NotPaired : AnswerRoute
    /** The same answer already runs on the card. */
    data object SameAnswerRunning : AnswerRoute
    data object AnotherAnswerRunning : AnswerRoute
    /** Life out of reach: kept for pairing `pairingId`, sent when it is back. */
    data class Queued(val pairingId: String) : AnswerRoute
    data class SendNow(val pairingId: String) : AnswerRoute

    companion object {
        /** The route of `request`, decided for the pairing `target` (null: none) while `pairing` holds. `running` is the
         * answer known to run on its card (`isRunning`). An Undo is never kept. */
        fun of(
            request: AnswerRequest, target: String?, pairing: String?, isRunning: Boolean, running: AnswerRequest?,
            delivery: DeliveryMode, isOutOfReach: Boolean,
        ): AnswerRoute = when {
            target == null -> if (isRunning) NotPaired else Refused
            target != pairing -> NotPaired
            isRunning -> if (running == request) SameAnswerRunning else AnotherAnswerRunning
            delivery == DeliveryMode.QUEUE_IF_OUT_OF_REACH && isOutOfReach && !request.isUndo -> Queued(target)
            else -> SendNow(target)
        }
    }
}

/** Which taps act outside Life: off with a plain reason while it is out of reach, never kept for later. */
object SendTap {
    /** Why `option` is off while Life is out of reach; null for his word about himself, which waits instead. */
    fun outOfReachReason(option: Option, card: RequestForOwner): String? = when {
        option.pays -> "Paying needs your computer."
        option.outgoing -> "Sending needs your computer."
        option.signsIn -> "Signing in needs your computer."
        option.runsAdmin -> "Running it needs your computer."
        option.showsComputer -> "Seeing it needs your computer."
        option.unlocksHost -> "Unlocking needs your computer."
        option.verifiesOwner -> "Confirming needs your computer."
        option.adds -> "Adding to Calendar needs your computer."
        option.role == Role.RUN_CHECK -> "Checking this needs your computer."
        option.role == Role.SHOW_ON_COMPUTER -> "Needs your computer to answer."
        card.doneSeenBy == DoneSeenBy.ACCESS && option.looks -> "Checking this needs your computer."
        else -> null
    }

    fun isOutwardAction(option: Option, card: RequestForOwner): Boolean = outOfReachReason(option, card) != null

    /** Never an outward act, nor a change of a draft, which is of the words he sees now. With no card to tell what an
     * option does, only Later waits. */
    fun delivery(request: AnswerRequest, card: RequestForOwner?): DeliveryMode {
        val mayWait = when {
            request.changesDraft || request.ownerVerified != null -> false
            card == null -> request.options == listOf(AnswerRequest.LATER)
            else -> card.picked(request).none { isOutwardAction(it, card) }
        }
        return if (mayWait) DeliveryMode.QUEUE_IF_OUT_OF_REACH else DeliveryMode.SEND_NOW
    }
}

/** Where the phone keeps what must outlive the app (`answer_taps`, `queued_answers`): on the phone's own private storage,
 * and on disk before `write` returns, since a call leaves right after. False: it could not be put there. */
interface AnswerRecords {
    fun read(name: String): String?
    fun write(name: String, text: String): Boolean
}

/**
 * The key of each card's answer in flight: made at his tap, kept while the same tap repeats after a failed connection or
 * after the app was stopped (the call may have run, and Life then returns its first result), and new after any result Life
 * gave or for any other answer to the card, since Life returns the first result to whatever carries a key it knows.
 */
class AnswerTaps(private val records: AnswerRecords, private val make: () -> String = { UUID.randomUUID().toString() }) {
    /** `answer`: the answer's digest, never his words. `mayBeLost`: an attempt under this key may have reached Life. */
    @Serializable private data class Tap(val pairingId: String, val ref: String, val answer: String, val key: String, val mayBeLost: Boolean = false)

    private var held: List<Tap> = records.read(NAME)?.let { runCatching { wireJson.decodeFromString<List<Tap>>(it) }.getOrNull() }.orEmpty()

    private fun save(next: List<Tap>): Boolean {
        if (next == held) return true
        if (!records.write(NAME, wireJson.encodeToString(next))) return false
        held = next
        return true
    }

    fun key(request: AnswerRequest, pairingId: String): String {
        val answer = digest(request)
        held.firstOrNull { it.pairingId == pairingId && it.ref == request.ref && it.answer == answer }?.let { return it.key }
        val tap = Tap(pairingId, request.ref, answer, make())
        val next = held.filterNot { it.ref == request.ref } + tap
        held = next
        records.write(NAME, wireJson.encodeToString(next))
        return tap.key
    }

    /** Returns an existing tap key or creates and durably persists a new one; null if persistence failed. */
    fun durableKey(request: AnswerRequest, pairingId: String): String? {
        val answer = digest(request)
        held.firstOrNull { it.pairingId == pairingId && it.ref == request.ref && it.answer == answer }?.let { return it.key }
        val tap = Tap(pairingId, request.ref, answer, make())
        val next = held.filterNot { it.ref == request.ref } + tap
        if (!save(next)) return null
        return tap.key
    }

    /** The tap ended as `state`: only a failure of the connection keeps its key, remembering if it may have been lost. */
    fun ended(request: AnswerRequest, state: ActionState) {
        val failure = (state as? ActionState.Failed)?.failure
        if (failure?.isSameTap == true) {
            if (failure.mayBeLost) markMayBeLost(request)
            return
        }
        save(held.filterNot { it.ref == request.ref })
    }

    fun markMayBeLost(request: AnswerRequest) {
        val answer = digest(request)
        save(held.map { if (it.ref == request.ref && it.answer == answer) it.copy(mayBeLost = true) else it })
    }

    fun isMayBeLost(request: AnswerRequest, pairingId: String?): Boolean =
        pairingId != null && held.any { it.pairingId == pairingId && it.ref == request.ref && it.answer == digest(request) && it.mayBeLost }

    /** Another Life, or none: only the taps of `pairingId` stay. */
    fun startOver(pairingId: String?) { save(held.filter { it.pairingId == pairingId }) }

    private fun digest(request: AnswerRequest): String = sha256(request.arguments.toString())

    private companion object { const val NAME = "answer_taps" }
}

internal fun sha256(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
