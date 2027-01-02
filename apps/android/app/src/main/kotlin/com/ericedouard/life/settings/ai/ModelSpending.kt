package com.ericedouard.life.settings.ai

import com.ericedouard.life.settings.PAY_AS_YOU_GO
import com.ericedouard.life.settings.priceOf

import com.ericedouard.life.answers.HisClock
import java.time.Duration
import java.time.Instant
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Currency
import java.util.Locale
import kotlinx.serialization.Serializable
import com.ericedouard.life.settings.amount

/** The part of `read_model_spending` that AI usage draws. */
@Serializable data class ModelSpending(
    /** Null when nothing of his runs on OpenRouter. */
    val openRouter: OpenRouter? = null,
    val byKind: List<Kind>? = null,
    /** Dollars charged this month, what the spending limit counts. */
    val month: Money? = null,
) {
    @Serializable data class OpenRouter(
        val agents: Agents? = null,
        val creditLeft: Money? = null,
        val totalMonthly: Money? = null,
        val memoryAndVoice: MemoryAndVoice,
    ) {
        @Serializable data class Agents(
            val meteredUsageCost: Money? = null,
            val tokens: Long = 0,
        )

        @Serializable data class MemoryAndVoice(
            val meteredUsageCost: Money,
            /** About what the month ends at; null in its first days. */
            val monthEnd: Money? = null,
            /** False: a charge came without its amount. */
            val hasCompleteCostData: Boolean = true,
        )
    }

    /** `night` and `daytime` build the memory, `agents` are Ask Life and the others. `tokens` null: none were counted. */
    @Serializable data class Kind(val kind: String, val tokens: Long? = null)
}

@Serializable data class Money(val amount: Double, val currency: String = "USD") {
    /** "$5.80". */
    val words: String get() = words(2)
    /** "$20", its cents only when it has some. */
    val short: String get() = words(if (amount % 1.0 == 0.0) 0 else 2)

    private fun words(digits: Int): String {
        val symbol = runCatching { Currency.getInstance(currency).getSymbol(Locale.US) }.getOrDefault(currency)
        return symbol + "%,.${digits}f".format(Locale.US, amount)
    }
}

/** One month of Life's own use, the memory's and the agents' apart. Null: unknown. */
data class AiMonth(val month: YearMonth, val memory: Long?, val agents: Long?) {
    companion object {
        fun of(month: YearMonth, spending: ModelSpending?) = AiMonth(month, tokens(spending, "night", "daytime"), tokens(spending, "agents"))

        /** No row: nothing ran. A row without a count: unknown. */
        private fun tokens(spending: ModelSpending?, vararg kinds: String): Long? {
            val rows = (spending?.byKind ?: return null).filter { it.kind in kinds }
            val counted = rows.mapNotNull { it.tokens }
            return if (rows.isEmpty()) 0 else if (counted.isEmpty()) null else counted.sum()
        }

        /** Oldest first, from the first month Life was used. */
        fun shown(months: List<AiMonth>): List<AiMonth> = months.sortedBy { it.month }.dropWhile { (it.memory ?: 0) + (it.agents ?: 0) == 0L }

        /** "21 million tokens". */
        fun words(tokens: Long?): String {
            val (count, unit) = when {
                tokens == null -> return "Unknown"
                tokens >= 1_000_000 -> tokens / 1_000_000.0 to " million"
                tokens >= 1000 -> tokens / 1000.0 to " thousand"
                else -> tokens.toDouble() to ""
            }
            val digits = if (count < 9.95 && Math.round(count * 10) % 10 != 0L) 1 else 0
            return "${"%.${digits}f".format(Locale.US, count)}$unit tokens"
        }
    }
}

/** "Resets at 18:00" today, "Resets Friday" this week, else "Resets 6 January". Null when it isn't known, or has passed. */
fun HisClock.reset(at: Instant?, now: Instant): String? = when {
    at == null || at <= now -> null
    at.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate() -> "Resets at ${time(at)}"
    Duration.between(now, at) < Duration.ofDays(6) -> "Resets ${DateTimeFormatter.ofPattern("EEEE", Locale.ENGLISH).withZone(zone).format(at)}"
    else -> "Resets ${wholeDay(at)}"
}

/** "6 January". */
fun HisClock.wholeDay(at: Instant): String = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH).withZone(zone).format(at)

/** Whether Life pays by use now, so a spending limit counts something: null when what it was charged is unknown. */
fun isPaidByUse(providers: List<String?>, spending: ModelSpending?): Boolean? =
    if (providers.any { priceOf(it) == PAY_AS_YOU_GO }) true else spending?.month?.amount?.let { it > 0 }

/** "$5.80 of $20 this month"; `limit` null: none. */
fun spendingWords(spent: Money?, limit: Double?): String {
    val cap = limit?.let { Money(it).short }
    return when {
        cap == null -> spent?.let { "${it.words} this month, no limit" } ?: "No limit"
        spent == null -> "$cap a month"
        else -> "${spent.words} of $cap this month"
    }
}
