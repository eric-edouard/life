package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.expandIn
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.progressSemantics
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.settings.AGENT_DISC
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WorkRing
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.providerShortLabel
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.round
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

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

/** Compact toolbar pill, level with Pendant and Settings while scrolling (#5411): the model, and while agents run a second,
 * quiet row for them (the owner's pick B, "One list", 29 Dec 2026). */
@Composable
internal fun MainSessionPill(presentation: MainSessionPillPresentation, work: AgentWork?, isOpen: Boolean, onClick: () -> Unit) {
    val brand = Brand.current
    val label = if (presentation.isCompacting) "Compacting…" else presentation.modelTitle
    val working = work?.label
    val dotColor = when {
        presentation.isCompacting -> brand.ai
        !presentation.hasKnownModel -> brand.muted
        else -> brand.ok
    }
    // Two rows are as tall as the buttons beside them, whatever his text size; the open pill holds the same words at full size.
    val density = LocalDensity.current
    val scale = if (working == null) density.fontScale else density.fontScale.coerceAtMost(1.15f)
    CompositionLocalProvider(LocalDensity provides Density(density.density, scale)) {
        Column(
            // Open, the list takes its place: it stays only to hold that place in the bar.
            (if (isOpen) Modifier.alpha(0f) else Modifier)
                .widthIn(max = if (working == null) 148.dp else 188.dp)
                .heightIn(min = if (working == null) 32.dp else 44.dp)
                .clip(RoundedCornerShape(22.dp))
                .background(brand.card)
                .clickable(enabled = !isOpen, onClick = onClick)
                .clearAndSetSemantics {
                    if (isOpen) return@clearAndSetSemantics
                    contentDescription = listOfNotNull(presentation.talkBackLabel, working).joinToString(", ")
                    role = Role.Button
                }
                .animateContentSize(Motion.finiteSpec(Motion.toastSpec(), isReducedMotion))
                .padding(horizontal = if (working == null) 10.dp else 14.dp, vertical = 5.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).background(dotColor, CircleShape))
                ModelNameDetailRow(name = label, detail = if (presentation.isCompacting) null else presentation.effort)
            }
            if (work != null && working != null) {
                RunningAgentsRow(work, working)
            }
        }
    }
}

/**
 * The open pill, grown in place from the toolbar's over the buttons beside it: Life first (its warmth and how full its context is, and Change), then each agent,
 * then the plugin's chat. The agents scroll once they would pass the field; Life and the plugin stay in sight.
 */
@Composable
internal fun MainSessionDetails(
    presentation: MainSessionPillPresentation,
    isExpanded: Boolean,
    onClose: () -> Unit,
    onChangeModel: () -> Unit,
    pluginChatName: String?,
    pluginChatId: String?,
    blocks: List<AgentWork.PillBlock>,
    pluginChatNote: String?,
    onOpenPluginChat: () -> Unit,
    modifier: Modifier = Modifier,
    agents: @Composable ColumnScope.() -> Unit,
) {
    val brand = Brand.current
    val panelColor = pillPanelColor()
    val still = isReducedMotion
    PillDetailsPanel(
        isExpanded, modifier, PaddingValues(horizontal = 14.dp, vertical = 8.dp), spacing = 0.dp,
        enter = if (still) fadeIn() else fadeIn() + expandIn(Motion.toastSpec(), expandFrom = Alignment.TopEnd),
        exit = if (still) fadeOut() else fadeOut() + shrinkOut(Motion.toastSpec(), shrinkTowards = Alignment.TopEnd),
    ) {
        LifeRow(presentation, onClose, onChangeModel)
        presentation.pendingSwitchText?.let {
            BasicText(it, Modifier.padding(start = AGENT_DISC + 12.dp, bottom = 8.dp), style = small(brand.muted).copy(fontSize = 13.sp))
        }
        val chatRow: @Composable () -> Unit = {
            if (!pluginChatName.isNullOrBlank()) {
                Row(
                    Modifier.fillMaxWidth().padding(top = 12.dp).heightIn(min = 52.dp).clickable(role = Role.Button, onClick = onOpenPluginChat),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Disc { Icon(painterResource(R.drawable.ic_chat), contentDescription = null, Modifier.size(16.dp), tint = brand.ink) }
                    Column {
                        BasicText(pluginChatName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = rowTitle(brand.ink))
                        if (pluginChatNote != null) BasicText(pluginChatNote, style = small(brand.muted).copy(fontSize = 13.sp))
                    }
                }
            }
        }
        val scroll = rememberScrollState()
        Box(Modifier.weight(1f, fill = false)) {
            Column(Modifier.verticalScroll(scroll).animateContentSize(Motion.finiteSpec(Motion.toastSpec(), isReducedMotion))) {
                agents()
                if (blocks.isNotEmpty()) {
                    chatRow()
                    blocks.forEach { block ->
                        key(block.pluginId) {
                            PillBlockView(block, if (block.opensChat(pluginChatId)) onOpenPluginChat else null)
                        }
                    }
                }
            }
            // What leaves softens out at both edges.
            val clear = panelColor.copy(alpha = 0f)
            if (scroll.canScrollBackward) {
                Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().height(24.dp).background(Brush.verticalGradient(listOf(panelColor, clear))))
            }
            if (scroll.canScrollForward) {
                Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(24.dp).background(Brush.verticalGradient(listOf(clear, panelColor))))
            }
        }
        if (blocks.isEmpty()) chatRow()
    }
}

@Composable
private fun PillBlockView(block: AgentWork.PillBlock, openChat: (() -> Unit)?) {
    val brand = Brand.current
    val accent = when (block.accent) {
        "ok" -> brand.ok
        "ai" -> brand.ai
        "flag" -> brand.flag
        else -> brand.ink
    }
    Column(
        Modifier.fillMaxWidth().padding(top = 8.dp).clip(RoundedCornerShape(18.dp)).background(brand.wash)
            .then(if (openChat == null) Modifier else Modifier.clickable(role = Role.Button, onClickLabel = "Open chat", onClick = openChat))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(block.headline, style = rowTitle(accent).copy(fontSize = 26.sp, lineHeight = 30.sp))
        block.detail?.let { BasicText(it, style = small(brand.muted).copy(fontSize = 13.sp)) }
        block.progress?.let { progress ->
            Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(brand.wash).progressSemantics(progress)) {
                Box(Modifier.fillMaxWidth(progress).height(4.dp).background(accent))
            }
        }
    }
}

/** What a top pill opens to, under the bar (used by `MainSessionDetails` and the side chat's budget). */
@Composable
internal fun PillDetailsPanel(
    isExpanded: Boolean,
    modifier: Modifier = Modifier,
    padding: PaddingValues = PaddingValues(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 16.dp),
    spacing: Dp = 8.dp,
    enter: EnterTransition = fadeIn() + expandIn(),
    exit: ExitTransition = shrinkOut() + fadeOut(),
    content: @Composable ColumnScope.() -> Unit,
) {
    val brand = Brand.current
    AnimatedVisibility(visible = isExpanded, modifier = modifier, enter = enter, exit = exit) {
        Surface(
            modifier = Modifier
                .widthIn(max = 420.dp)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            shape = RoundedCornerShape(Brand.panel),
            color = pillPanelColor(),
            shadowElevation = 10.dp,
            border = BorderStroke(1.dp, brand.glass),
        ) {
            Column(
                Modifier.fillMaxWidth().padding(padding),
                verticalArrangement = Arrangement.spacedBy(spacing),
                content = content,
            )
        }
    }
}

/** One line over its bar: `value` stands at the right and is read with its label as one. */
@Composable
internal fun PillMeterRow(label: String, value: String, fraction: Float) {
    val brand = Brand.current
    Column(
        Modifier.clearAndSetSemantics { contentDescription = "$label, $value" },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            BasicText(label, style = small(brand.muted))
            BasicText(value, Modifier.weight(1f), style = small(brand.ink).copy(textAlign = TextAlign.End))
        }
        Box(Modifier.fillMaxWidth().height(3.dp).clip(RoundedCornerShape(50)).background(brand.tint)) {
            Box(Modifier.fillMaxWidth(fraction).height(3.dp).background(brand.ai))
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

@Composable
private fun pillPanelColor(): Color {
    val brand = Brand.current
    return if (isSystemInDarkTheme()) brand.wash.compositeOver(brand.card) else brand.page
}

@Composable
private fun LifeRow(presentation: MainSessionPillPresentation, onClose: () -> Unit, onChangeModel: () -> Unit) {
    // In large text Change stands under Life's words, which then wrap whole.
    if (isLargeText) {
        Column(Modifier.fillMaxWidth()) {
            LifeWords(presentation, onClose, Modifier.fillMaxWidth())
            ChangeModel(onChangeModel)
        }
    } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            LifeWords(presentation, onClose, Modifier.weight(1f))
            ChangeModel(onChangeModel)
        }
    }
}

@Composable
private fun LifeWords(presentation: MainSessionPillPresentation, onClose: () -> Unit, modifier: Modifier) {
    val brand = Brand.current
    Row(
        modifier.heightIn(min = 52.dp)
            .clickable(onClickLabel = "Close", role = Role.Button, onClick = onClose)
            .clearAndSetSemantics {
                contentDescription = "${presentation.talkBackLabel}, context ${presentation.contextText}, cache ${presentation.cacheText}"
                role = Role.Button
                onClick("Close") { onClose(); true }
            },
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Disc { BasicText(providerShortLabel(presentation.driver), style = small(brand.muted).copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold)) }
        Column {
            BasicText(
                buildAnnotatedString {
                    append(presentation.modelTitle)
                    presentation.effort?.let { withStyle(SpanStyle(color = brand.muted, fontWeight = FontWeight.Normal)) { append(" $it") } }
                },
                maxLines = if (isLargeText) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis, style = rowTitle(brand.ink),
            )
            BasicText(
                if (presentation.isCompacting) "Compacting…" else presentation.standing,
                style = small(brand.muted).copy(fontSize = 13.sp),
            )
        }
    }
}

@Composable
private fun ChangeModel(onChangeModel: () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier.heightIn(min = MIN_TOUCH_TARGET_DP.dp).clip(RoundedCornerShape(50))
            .clickable(role = Role.Button, onClick = onChangeModel)
            .clearAndSetSemantics {
                contentDescription = "Change model"
                role = Role.Button
                onClick { onChangeModel(); true }
            },
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            "Change",
            Modifier.background(brand.tint, RoundedCornerShape(50)).padding(horizontal = 14.dp, vertical = 7.dp),
            maxLines = 1, style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}

private fun rowTitle(color: Color) = small(color).copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold)

@Composable
private fun Disc(mark: @Composable () -> Unit) {
    Box(Modifier.size(AGENT_DISC).background(Brand.current.tint, CircleShape), contentAlignment = Alignment.Center) { mark() }
}

@Composable
private fun RunningAgentsRow(work: AgentWork, working: String, ringLimit: Int = 3) {
    val brand = Brand.current
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.alpha(0.7f), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            work.running.take(ringLimit).forEach { turn -> key(turn.turn) { WorkRing(turn, diameter = 10.dp, hasMark = false) } }
        }
        BasicText(
            working, maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = small(brand.muted).copy(fontSize = 11.5.sp, lineHeight = 14.sp),
        )
    }
}

internal fun AgentWork.pageLabel(isOutOfReach: Boolean): String? = when {
    isOutOfReach || running.isEmpty() -> null
    running.size == 1 -> label ?: "1 agent"
    else -> "${running.size} agents"
}

/** The list belongs to a single opening of a page, including in a two-pane window. */
internal class PageAgentsState {
    private var openedOn by mutableStateOf<String?>(null)
    fun open(page: String) { openedOn = page }
    fun close() { openedOn = null }
    fun isOpen(page: String): Boolean = openedOn == page
}

@Composable
internal fun PageAgentsMenu(
    work: AgentWork, label: String, page: String, compact: Boolean,
    agents: @Composable (Instant, () -> Unit) -> Unit,
) {
    val state = remember(page) { PageAgentsState() }
    val brand = Brand.current
    Box {
        Box(
            Modifier.widthIn(min = 48.dp, max = if (compact) 52.dp else 104.dp).heightIn(min = 48.dp)
                .clickable(role = Role.Button, onClickLabel = "Show agents") { state.open(page) }
                .clearAndSetSemantics {
                    contentDescription = work.label ?: label
                    role = Role.Button
                    onClick("Show agents") {
                        state.open(page)
                        true
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.clip(RoundedCornerShape(22.dp)).background(brand.card)
                    .padding(horizontal = 8.dp, vertical = 8.dp),
            ) {
                if (compact) RunningAgentsRow(work, work.running.size.toString(), ringLimit = 1)
                else RunningAgentsRow(work, label, ringLimit = 2)
            }
        }
        if (state.isOpen(page)) {
            var now by remember { mutableStateOf(Instant.now()) }
            LaunchedEffect(Unit) {
                while (true) {
                    delay(30_000L)
                    now = Instant.now()
                }
            }
            DropdownMenu(
                expanded = true, onDismissRequest = state::close,
                modifier = Modifier.widthIn(max = 360.dp),
                shape = RoundedCornerShape(Brand.panel), containerColor = pillPanelColor(),
            ) {
                Column(Modifier.padding(horizontal = 14.dp)) {
                    agents(now, state::close)
                }
            }
        }
    }
}
