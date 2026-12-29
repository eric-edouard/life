package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.small
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.round

/** Pure display projection for the expandable main-session pill (`MainSessionPillPresentation.swift`, #5398 / #5411 / #5462). */
data class MainSessionPillPresentation(
    val driver: String?,
    val providerName: String?,
    val modelTitle: String,
    val effort: String?,
    val isCompacting: Boolean,
    val context: ContextDisplay?,
    val cacheText: String,
    val pendingSwitchText: String?,
    val hasKnownModel: Boolean,
) {
    data class ContextDisplay(val usedText: String, val totalText: String?, val fraction: Float?) {
        val summary: String get() = if (totalText != null) "$usedText / $totalText" else "$usedText tokens"
    }

    val contextText: String get() = context?.summary ?: "Unknown"

    val detailsHeader: String
        get() = listOfNotNull(
            providerName?.trim()?.ifEmpty { null },
            modelTitle.trim().ifEmpty { null },
            effort?.trim()?.ifEmpty { null }?.let { "$it effort" },
        ).joinToString(" · ")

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
            val overview = settings?.aiOverview?.askLife
            val overviewAccount = overview?.instanceId?.let { id -> settings.aiOverview.account(id) }
            val resolvedDriver = status?.provider ?: overviewAccount?.driver
            val resolvedProviderName = (status?.providerName ?: overviewAccount?.label)?.trim()?.ifEmpty { null }

            val rawModel = status?.model?.trim()?.ifEmpty { null }
            val fallbackModel = overview?.effective
                ?.takeIf { it.isNotEmpty() && it != "Off" }
                ?.let { eff ->
                    val parts = eff.split(" · ")
                    if (parts.size > 1) parts[1] else eff
                }
            val chosenModel = rawModel ?: fallbackModel
            val modelTitle = chosenModel ?: if (isOutOfReach) "Offline" else "Model unavailable"
            val effort = status?.effort?.trim()?.ifEmpty { null }

            val context = status?.context?.let { ctx ->
                val usedText = formatTokens(ctx.usedTokens)
                val maxTokens = ctx.maxTokens
                if (maxTokens != null && maxTokens > 0) {
                    val fraction = (ctx.usedTokens.toFloat() / maxTokens.toFloat()).coerceIn(0f, 1f)
                    ContextDisplay(usedText, formatTokens(maxTokens), fraction)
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

            return MainSessionPillPresentation(
                driver = resolvedDriver,
                providerName = resolvedProviderName,
                modelTitle = modelTitle,
                effort = effort,
                isCompacting = isCompacting,
                context = context,
                cacheText = cacheText,
                pendingSwitchText = pendingSwitchText,
                hasKnownModel = chosenModel != null,
            )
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

/** Shared one-line model name with an optional quiet detail beside it (used by `MainSessionPill` and the side chat top pill). */
@Composable
internal fun ModelNameDetailRow(
    name: String,
    detail: String?,
    modifier: Modifier = Modifier,
    nameStyle: TextStyle = small(Brand.current.ink),
    detailStyle: TextStyle = small(Brand.current.muted),
) {
    val cleanDetail = detail?.trim()?.ifEmpty { null }
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(
            name,
            modifier = Modifier.weight(1f, fill = false),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = nameStyle,
        )
        if (cleanDetail != null) {
            BasicText(
                cleanDetail,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = detailStyle,
            )
        }
    }
}

/** Compact toolbar pill that stays level with Pendant & Settings while scrolling (#5411). */
@Composable
internal fun MainSessionPill(presentation: MainSessionPillPresentation, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val label = if (presentation.isCompacting) "Compacting…" else presentation.modelTitle
    val dotColor = when {
        presentation.isCompacting -> brand.ai
        !presentation.hasKnownModel -> brand.muted
        else -> brand.ok
    }
    Row(
        modifier
            .widthIn(max = 148.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.card)
            .clickable(onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = presentation.talkBackLabel
                role = Role.Button
            }
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(6.dp).background(dotColor, CircleShape))
        ModelNameDetailRow(
            name = label,
            detail = if (presentation.isCompacting) null else presentation.effort,
        )
    }
}

/** Expanded details shown cleanly below the toolbar without clipping inside `TopAppBar` (#5398). */
@Composable
internal fun MainSessionDetails(
    presentation: MainSessionPillPresentation,
    isExpanded: Boolean,
    onChangeModel: (() -> Unit)? = null,
    pluginChatName: String? = null,
    onOpenPluginChat: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    PillDetailsPanel(isExpanded, modifier) {
        BasicText(presentation.detailsHeader, style = small(brand.ink))
        PillMeterRow("Context: ${presentation.contextText}", fraction = presentation.context?.fraction)
        BasicText("Cache: ${presentation.cacheText}", style = small(brand.muted))
        presentation.pendingSwitchText?.let { BasicText(it, style = small(brand.ai)) }
        if (onChangeModel != null) {
            PillActionRow("Change model", onChangeModel)
        }
        if (!pluginChatName.isNullOrBlank() && onOpenPluginChat != null) {
            PillActionRow(pluginChatName, onOpenPluginChat)
        }
    }
}

/** What a top pill opens to, under the bar (used by `MainSessionDetails` and the side chat's budget). */
@Composable
internal fun PillDetailsPanel(isExpanded: Boolean, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val brand = Brand.current
    val panelColor = if (isSystemInDarkTheme()) brand.wash.compositeOver(brand.card) else brand.page
    AnimatedVisibility(visible = isExpanded, modifier = modifier) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            shape = RoundedCornerShape(Brand.panel),
            color = panelColor,
            shadowElevation = 10.dp,
            border = BorderStroke(1.dp, brand.glass),
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                content = content,
            )
        }
    }
}

/** One line over its bar: `value` stands at the right and is read with its label as one. No `fraction`, no bar. */
@Composable
internal fun PillMeterRow(label: String, value: String? = null, fraction: Float?) {
    val brand = Brand.current
    Column(
        if (value == null) Modifier else Modifier.clearAndSetSemantics { contentDescription = "$label, $value" },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            BasicText(label, style = small(brand.muted))
            if (value != null) {
                BasicText(value, Modifier.weight(1f), style = small(brand.ink).copy(textAlign = TextAlign.End))
            }
        }
        if (fraction != null) {
            Box(Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(50)).background(brand.tint)) {
                Box(Modifier.fillMaxWidth(fraction).height(3.dp).background(brand.ai))
            }
        }
    }
}

@Composable
internal fun PillActionRow(label: String, onClick: () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.tint)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}
