package com.ericedouard.life.answers

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.screen.ComputerScreen
import com.ericedouard.life.screen.parts
import com.ericedouard.life.signin.PaymentCard
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.Serializable

@Serializable data class Purchase(
    val browser: String, val item: String, val quantity: String, val variant: String? = null,
    val total: String, val amount: Long, val currency: String, val checkout: Checkout,
) {
    @Serializable data class Checkout(
        val seller: String, val address: String, val orderLine: String, val picture: String,
        val amounts: List<String>, val button: String, val earlierTotal: String? = null,
    )

    val description get() = "$quantity $item"
}

@Serializable data class PurchaseResult(val outcome: String, val at: WireInstant? = null, val attempt: String? = null)

val RequestForOwner.isPurchase get() = needs.any { it.kind == Need.Kind.PURCHASE } || options.any { it.pays }

internal fun RequestForOwner.canPay(now: Instant): Boolean {
    val purchase = needs.singleOrNull()?.purchase ?: return false
    return deadline?.isAfter(now) == true && onSilence == null && !multiSelect && draft == null &&
        options.count { it.pays } == 1 && options.none { it.purchaseReport != null } &&
        purchase.checkout.seller.isNotBlank() && purchase.item.isNotBlank() && purchase.quantity.isNotBlank() &&
        purchase.total.isNotBlank() && purchase.amount > 0 && purchase.browser.isNotBlank()
}

@Serializable private class Approval(val ref: String, val cardVersion: String, val parts: List<ComputerScreen.CardPart>)

internal suspend fun LifeAPI.pay(card: RequestForOwner, value: PaymentCard): PurchaseStep {
    val body = wireJson.encodeToString(Approval(card.ref, card.cardVersion, value.parts))
    val reply = exchange("/purchase", body, 100, isSecret = true)
    return purchaseReply(reply.code, reply.text, card.needs.single().purchase!!.browser)
}

internal enum class PurchaseStep { Checking, Paying, Paid, Bank, Unknown, Hand, Changed, Refused, Closed }

internal fun purchaseReply(code: Int, text: String, browser: String): PurchaseStep = when (code) {
    412 -> PurchaseStep.Changed
    400, 403, 409 -> PurchaseStep.Refused
    200 -> {
        val result = runCatching { wireJson.decodeFromString<PurchaseResult>(text) }.getOrNull()
        when (result?.outcome) {
            "paid" -> PurchaseStep.Paid
            "bankCheck" -> PurchaseStep.Bank
            "hand" -> if (result.attempt == browser) PurchaseStep.Hand else PurchaseStep.Unknown
            else -> PurchaseStep.Unknown
        }
    }
    else -> PurchaseStep.Unknown
}

/** Shared by every rendering of the same request. Persist only a spent marker before releasing a single value.
 * A killed process or disconnected phone can read the result, never repeat the approval. */
internal class Purchases(private val records: AnswerRecords) {
    data class Status(val step: PurchaseStep, val face: PaymentCard.Face? = null, val at: Instant? = null)

    private val attempts = mutableMapOf<String, MutableStateFlow<Status?>>()

    fun status(key: String) = attempts.getOrPut(key) {
        MutableStateFlow(if (records.read(key) == null) null else Status(PurchaseStep.Unknown))
    }

    suspend fun approve(
        key: String, current: () -> Boolean, read: suspend () -> PaymentCard?, post: suspend (PaymentCard) -> PurchaseStep,
    ): PurchaseStep? {
        val state = status(key)
        if (!current() || !state.compareAndSet(null, Status(PurchaseStep.Checking))) return null
        try {
            val value = read() ?: return null
            if (!current() || !records.write(key, "spent")) {
                state.value = Status(PurchaseStep.Closed)
                return PurchaseStep.Closed
            }
            state.value = Status(PurchaseStep.Paying)
            val face = value.face
            val result = try {
                post(value)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                PurchaseStep.Unknown
            }
            state.value = Status(result, face, Instant.now())
            return result
        } finally {
            when (state.value?.step) {
                PurchaseStep.Checking -> state.value = null
                PurchaseStep.Paying -> state.value = Status(PurchaseStep.Unknown)
                else -> Unit
            }
        }
    }
}

/** While the browser is working, the thread may already contain the placeholder 'unknown' without a timestamp. */
internal fun purchaseStep(result: PurchaseResult?, local: PurchaseStep?): PurchaseStep? = when {
    result?.outcome == "paid" -> PurchaseStep.Paid
    local == PurchaseStep.Hand || local == PurchaseStep.Paid -> local
    result?.outcome == "bankCheck" -> PurchaseStep.Bank
    result?.at != null -> PurchaseStep.Unknown
    else -> local ?: result?.let { PurchaseStep.Unknown }
}
