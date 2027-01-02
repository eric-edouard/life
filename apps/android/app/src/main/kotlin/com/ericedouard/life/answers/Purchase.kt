package com.ericedouard.life.answers

import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

@Serializable data class Purchase(
    val browser: String, val item: String, val quantity: String, val variant: String? = null,
    val total: String, val amount: Long, val currency: String, val checkout: Checkout,
) {
    @Serializable data class Checkout(
        val seller: String, val address: String, val orderLine: String, val picture: String,
        val earlierTotal: String? = null,
    ) {
        /** The shop's home page, never the signed checkout URL, its query, or a redirect in its text. */
        val origin: String? get() {
            val url = uriOf(address) ?: return null
            if (httpsHost(address)?.removeSuffix(".")?.equals(seller, ignoreCase = true) != true || url.rawUserInfo != null || url.port > 65535) return null
            return url.resolve("/").toASCIIString()
        }
    }

    val earlierPrice get() = checkout.earlierTotal?.takeUnless { it == total }
    val description get() = "$quantity $item"
}

@Serializable data class PurchaseResult(val outcome: String, val at: WireInstant? = null, val attempt: String? = null)

val RequestForOwner.isPurchase get() = needs.any { it.kind == Need.Kind.PURCHASE } || options.any { it.pays }

internal val RequestForOwner.purchaseDecline: RequestForOwner.Option?
    get() {
        val choices = options.filter { !it.pays && !it.isPutOff && it.takes == null && !it.outgoing && !it.showsComputer }
        return choices.singleOrNull { isDrop(it) } ?: choices.singleOrNull()
    }

internal fun RequestForOwner.canPay(now: Instant): Boolean {
    val purchase = needs.singleOrNull()?.purchase ?: return false
    return deadline?.isAfter(now) == true && onSilence == null && !multiSelect && draft == null &&
        options.count { it.pays } == 1 && options.none { it.purchaseReport != null } &&
        purchaseDecline != null &&
        purchase.checkout.seller.isNotBlank() && purchase.item.isNotBlank() && purchase.quantity.isNotBlank() &&
        purchase.total.isNotBlank() && purchase.amount > 0 && purchase.browser.isNotBlank()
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

/** Shared by every rendering of the same request. Persist a spent marker before releasing a single value, then its outcome.
 * A killed process or disconnected phone can read the result, never repeat the approval. */
internal class Purchases(private val records: AnswerRecords) {
    data class Status(val step: PurchaseStep, val cardName: String? = null, val at: Instant? = null)

    private val attempts = mutableMapOf<String, MutableStateFlow<Status?>>()

    fun status(key: String) = attempts.getOrPut(key) {
        MutableStateFlow(records.read(key)?.let { held -> Status(PurchaseStep.entries.find { it.name == held } ?: PurchaseStep.Unknown) })
    }

    suspend fun <T : Any> approve(
        key: String, current: () -> Boolean, read: suspend () -> T?, cardName: String? = null, post: suspend (T) -> PurchaseStep,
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
            // The thread may replace the asking card as soon as the server records the attempt.
            return withContext(NonCancellable) {
                val result = try {
                    post(value)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    PurchaseStep.Unknown
                }
                records.write(key, result.name)
                state.value = Status(result, cardName, Instant.now())
                result
            }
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
