package com.ericedouard.life.thread

import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.ai.AskLifeReadiness
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.round
import kotlin.math.roundToInt

/** Pure display projection for the expandable main-session pill (`MainSessionPillPresentation.swift`, #5398 / #5411 / #5462). */
data class MainSessionPillPresentation(
    val driver: String?,
    val providerName: String?,
    val modelTitle: String,
    val effort: String?,
    val effortFraction: Float? = null,
    val isCompacting: Boolean,
    val context: ContextDisplay?,
    val cacheText: String,
    val pendingSwitchText: String?,
    val hasKnownModel: Boolean,
) {
    data class ContextDisplay(val usedText: String, val totalText: String?, val fraction: Float?) {
        val summary: String get() = if (totalText != null) "$usedText / $totalText" else "$usedText tokens"

        /** How full it is, else what it holds when its limit isn't known. */
        val share: String get() = fraction?.let { "${(it * 100).roundToInt()}% full" } ?: "$usedText used"
    }

    val contextText: String get() = context?.summary ?: "Unknown"

    /** Life's warmth and how full its context is, on one line. */
    val standing: String get() = listOfNotNull(cacheText, context?.share).joinToString(" · ")

    val talkBackLabel: String
        get() {
            if (isCompacting) return "Compacting conversation"
            return buildList {
                if (!providerName.isNullOrEmpty()) add(providerName)
                add(modelTitle)
                if (!effort.isNullOrEmpty()) add("$effort effort")
            }.joinToString(", ")
        }

    companion object {
        fun of(
            status: MainSessionStatus?,
            settings: SettingsView?,
            isCompacting: Boolean = status?.compacting == true,
            isWorking: Boolean = false,
            isOutOfReach: Boolean = false,
            now: Instant = Instant.now(),
        ): MainSessionPillPresentation {
            val offTitle = offTitle(settings)
            if (offTitle != null) {
                return MainSessionPillPresentation(
                    driver = null, providerName = null, effort = null, isCompacting = false,
                    modelTitle = if (isOutOfReach) "Offline" else offTitle,
                    context = null, cacheText = "", pendingSwitchText = null, hasKnownModel = false,
                )
            }
            val overview = settings?.aiOverview?.askLife
            val overviewAccount = overview?.instanceId?.let { id -> settings.aiOverview.account(id) }
            val resolvedDriver = status?.provider ?: overviewAccount?.driver
            val resolvedProviderName = (status?.providerName ?: overviewAccount?.label)?.trim()?.ifEmpty { null }

            val chosenModel = modelName(status, settings)
            val modelTitle = chosenModel ?: if (isOutOfReach) "Offline" else "Model unavailable"
            val effort = status?.effort?.trim()?.ifEmpty { null }

            val context = status?.context?.let { ctx ->
                val usedText = formatTokens(ctx.usedTokens)
                val limit = ctx.autoCompactThreshold?.takeIf { it > 0 } ?: ctx.maxTokens
                if (limit != null && limit > 0) {
                    val fraction = (ctx.usedTokens.toFloat() / limit.toFloat()).coerceIn(0f, 1f)
                    ContextDisplay(usedText, formatTokens(limit), fraction)
                } else {
                    ContextDisplay(usedText, null, null)
                }
            }

            val cacheText = formatCache(
                cache = status?.cache,
                isWorking = isWorking || status?.working == true,
                isOutOfReach = isOutOfReach,
                now = now,
            )

            val pendingSwitchText = (status?.pendingSwitch ?: overview?.switch?.let {
                MainSessionStatus.SwitchState(it.status, it.target, it.reason)
            })?.let { sw ->
                if (sw.status == "failed") "Could not switch to ${sw.target}: ${sw.reason}"
                else "Switching to ${sw.target} on next message"
            }

            val effortFraction = MainSessionPickerModel.of(status, settings).currentEffortFraction

            return MainSessionPillPresentation(
                driver = resolvedDriver,
                providerName = resolvedProviderName,
                modelTitle = modelTitle,
                effort = effort,
                effortFraction = effortFraction,
                isCompacting = isCompacting,
                context = context,
                cacheText = cacheText,
                pendingSwitchText = pendingSwitchText,
                hasKnownModel = chosenModel != null,
            )
        }

        fun needsAISetup(settings: SettingsView?): Boolean {
            val overview = settings?.aiOverview ?: return false
            overview.askLife.setup?.let { return it == "needed" }
            return overview.askLife.effective == "Off" && overview.memory.configuredProvider == null
        }

        /** What stands in place of a model while Ask Life is known to be off; null otherwise. */
        fun offTitle(settings: SettingsView?): String? = when {
            needsAISetup(settings) -> "AI not set up"
            AskLifeReadiness.of(settings) == AskLifeReadiness.Paused -> "Automatic work is off"
            else -> null
        }

        private fun modelName(status: MainSessionStatus?, settings: SettingsView?): String? {
            status?.model?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            val user = settings?.aiOverview?.askLife ?: return null
            if (user.hasNoAccount == true) return null
            val parts = user.effective.split(" · ")
            val name = (parts.getOrNull(1) ?: parts.first()).trim()
            return when (name) {
                "", "Off", "No account", "Not set", "Not set up" -> null
                else -> name
            }
        }

        fun canStartFirstConversation(
            status: MainSessionStatus?,
            settings: SettingsView?,
            isOutOfReach: Boolean = false,
        ): Boolean {
            if (isOutOfReach || settings == null || modelName(status, settings) == null) return false
            for (step in settings.setupSteps.orEmpty()) {
                if (step.id != "ai" && step.id != "agents") continue
                if (step.state != ListedSetupStep.State.Done && step.state != ListedSetupStep.State.Working) return false
            }
            val overview = settings.aiOverview
            if (overview != null && (overview.askLife.setup != null || overview.askLife.hasNoAccount == true || overview.memory.configuredProvider == null)) {
                return false
            }
            return true
        }

        /** Formats token counts concisely (`850`, `4.2k`, `48k`, `1.2M`). */
        fun formatTokens(count: Int): String {
            if (count >= 1_000_000) {
                val rounded = round((count / 1_000_000.0) * 10.0) / 10.0
                return if (rounded % 1.0 == 0.0) "${rounded.toInt()}M" else String.format(Locale.US, "%.1fM", rounded)
            }
            if (count >= 1_000) {
                val thousands = count / 1_000.0
                if (count < 10_000) {
                    val rounded = round(thousands * 10.0) / 10.0
                    return if (rounded % 1.0 == 0.0) "${rounded.toInt()}k" else String.format(Locale.US, "%.1fk", rounded)
                }
                return "${round(thousands).toInt()}k"
            }
            return max(0, count).toString()
        }

        fun formatAge(minutes: Int): String {
            if (minutes < 1) return "<1m"
            if (minutes < 60) return "${minutes}m"
            if (minutes >= 1_440) return "${minutes / 1_440}d"
            val hours = minutes / 60
            val rem = minutes % 60
            return if (rem > 0) "${hours}h ${rem}m" else "${hours}h"
        }

        fun formatCache(
            cache: MainSessionStatus.CacheStatus?,
            isWorking: Boolean,
            isOutOfReach: Boolean,
            now: Instant,
        ): String {
            if (isOutOfReach) return "Offline"
            if (isWorking) return "Working"
            if (cache == null) return "Unknown"

            val idleText = cache.completedAt?.let { completed ->
                val minutes = max(0L, floor(Duration.between(completed, now).seconds / 60.0).toLong()).toInt()
                "${formatAge(minutes)} idle"
            }

            cache.expiresAt?.let { expires ->
                val leftSeconds = Duration.between(now, expires).seconds
                if (leftSeconds <= 0) return idleText?.let { "Expired, $it" } ?: "Expired"
                val leftMinutes = max(0L, floor(leftSeconds / 60.0).toLong()).toInt()
                val warning = if (cache.ttlMs == 300_000) 1 else 5
                val label = if (leftMinutes <= warning) "Expiring" else "Warm"
                return "$label, ${formatAge(leftMinutes)} left"
            }

            val estimate = cache.completedAt?.let { completed ->
                val elapsedMinutes = Duration.between(completed, now).seconds / 60.0
                cache.forecast?.lastOrNull { elapsedMinutes >= it.minute }
            }
            return when (estimate?.state ?: cache.state) {
                MainSessionStatus.CacheState.WARM -> "Warm"
                MainSessionStatus.CacheState.EXPIRING -> "Expiring"
                MainSessionStatus.CacheState.EXPIRED -> idleText?.let { "Expired, $it" } ?: "Expired"
                MainSessionStatus.CacheState.LIKELY_WARM -> idleText?.let { "Likely warm, $it" } ?: "Likely warm"
                MainSessionStatus.CacheState.LIKELY_COLD -> idleText?.let { "Likely cold, $it" } ?: "Likely cold"
                MainSessionStatus.CacheState.UNCERTAIN -> idleText?.let { "Uncertain, $it" } ?: "Uncertain"
                MainSessionStatus.CacheState.WORKING -> "Working"
                MainSessionStatus.CacheState.FRESH -> "Fresh"
                MainSessionStatus.CacheState.SWITCHING -> "Switching"
                MainSessionStatus.CacheState.NEW -> "New"
                MainSessionStatus.CacheState.OFFLINE -> "Offline"
                MainSessionStatus.CacheState.UPDATING -> "Updating"
                MainSessionStatus.CacheState.MULTIPLE -> "Multiple"
                MainSessionStatus.CacheState.UNKNOWN -> "Unknown"
            }
        }
    }
}
