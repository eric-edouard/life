package com.ericedouard.life.settings.ai

import java.math.BigDecimal
import kotlin.math.abs
import kotlin.math.max
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.amount
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text

/** What an AI keeps of what it is given and what it costs, in one line. By a memory AI's stored value, or the driver of an agents'
 * account. A model that may keep a copy runs only once he chose it (SECURITY.md, "What leaves the Mac"). */
fun termsOf(provider: String?): String = AiCatalog.termsOf(provider)

/** The model and effort each account starts with, `agentService.instanceDefaults`: all of them in one value. */
class AccountDefaults(value: JsonElement) {
    private val all = value.parts

    val accounts: List<String> get() = all.keys.sorted()

    /** `id`'s, as a whole selection; its account alone when he chose nothing. */
    fun selection(id: String): JsonElement = JsonObject(all[id]?.parts.orEmpty() + ("instanceId" to JsonPrimitive(id)))

    /** The whole value with `id`'s replaced by `selection`; null once no account holds one. */
    fun setting(id: String, selection: JsonElement): JsonElement {
        val own = selection.parts - "instanceId"
        val next = if (own.isEmpty()) all - id else all + (id to JsonObject(own))
        return if (next.isEmpty()) JsonNull else JsonObject(next)
    }
}

/** One AI he can pick for a job. */
data class AiChoice(val id: String, val name: String, val terms: String)

/** The AIs that can build his memory: the recommended one first, one this app doesn't know last. */
fun memoryChoices(
    setting: Setting,
    openRouterRetention: OpenRouterRetention? = null,
    isRecommendedModel: Boolean = true,
): List<AiChoice> {
    val first = listOf("openrouter", "claude", "codex")
    val recommend = isRecommendedModel && openRouterRetention == OpenRouterRetention.Nothing
    return setting.choices.orEmpty().mapNotNull { choice ->
        choice.value.text?.let {
            AiChoice(it, choice.label, AiCatalog.termsOf(it, if (it == "openrouter") openRouterRetention else null))
        }
    }
        .sortedBy { choice -> first.indexOf(choice.id).let { if (it < 0) first.size else it } }
        .map { if (it.id == first[0] && recommend) it.copy(terms = "Recommended. ${it.terms}") else it }
}

/** The accounts his agents can run on, by what `choices` (Agent AI's) offers. The one in use stays when T3 no longer lists it. */
fun agentAccounts(choices: List<Setting.Choice>, overview: AiOverview?, inUse: String?): List<AiChoice> {
    val listed = choices.mapNotNull { it.agent }.distinctBy { it.instanceId }.map { it.instanceId to it.account }
    val gone = inUse?.takeIf { id -> listed.none { it.first == id } }?.let { listOf(it to (overview?.account(it)?.label ?: it)) }.orEmpty()
    return (listed + gone).map { (id, name) -> AiChoice(id, name, termsOf(overview?.account(id)?.driver)) }
}

/** What Life says stands in the way: a switch under way or failed, an account not ready. */
fun agentNotes(overview: AiOverview): List<String> {
    val moving = overview.askLife.switch?.let {
        "Ask Life ${if (it.status == "failed") "could not switch" else "is switching"} to ${it.target}: ${it.reason}"
    }
    return listOfNotNull(moving, overview.askLife.status, overview.agents.status).distinct()
}

/** What the month cost so far, and about where it ends. */
data class MonthSpending(val spent: Double, val end: Double?, private val isFloor: Boolean) {
    /** "$5.80 spent"; the least it can be while a charge came without its amount. */
    val words: String get() = "${if (isFloor) "At least " else ""}${Money(spent).words} spent"
    val endWords: String? get() = end?.let { "About ${Money(max(1.0, Math.rint(it))).short} by month end" }

    companion object {
        /** Null: not known. */
        fun of(spending: ModelSpending?): MonthSpending? {
            val month = spending?.month?.amount ?: return null
            val router = spending.openRouter?.memoryAndVoice
            // Life's own figure covers memory and voice: what else was charged so far is added as it stands.
            val end = router?.monthEnd?.let { max(month, month - router.meteredUsageCost.amount + it.amount) }
            return MonthSpending(month, end, router?.hasCompleteCostData == false)
        }
    }
}

/** The quick amounts of the spending limit, his own in place of the nearest one. */
fun spendingAmounts(own: Double?): List<Double> {
    val usual = listOf(10.0, 20.0, 40.0)
    if (own == null || own in usual) return usual
    val nearest = usual.minBy { abs(it - own) }
    return usual.map { if (it == nearest) own else it }.sorted()
}

/** A number as he types it, with a point or a comma before its cents; null when it isn't one, or could be read two ways ("1,000"). */
fun typedNumber(words: String): Double? {
    val bare = words.trim().removePrefix("$").removeSuffix("%").trim()
    if (!Regex("""\d{1,12}([.,]\d{1,2})?""").matches(bare)) return null
    return BigDecimal(bare.replace(',', '.')).toDouble()
}

/** One tap less (-1) or more (1): tenths below 1 where a value goes there, a quarter hour for minutes. */
fun stepped(value: Double, by: Int, range: ClosedFloatingPointRange<Double>): Double {
    val isFine = range.start > 0 && range.start < 1 && (if (by > 0) value < 1 else value <= 1)
    val size = if (isFine) 0.1 else if (range.endInclusive >= 1000) 15.0 else 1.0
    return (Math.round((value + by * size) * 10) / 10.0).coerceIn(range)
}
