package com.ericedouard.life.thread

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandIn
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.pluginchat.PluginChatAppearance
import com.ericedouard.life.settings.AGENT_DISC
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.ai.AskLifeReadiness
import com.ericedouard.life.settings.WorkRing
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.providerShortLabel
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.serialization.json.JsonElement
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.round
import kotlin.math.roundToInt
import kotlin.math.sin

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

/** Speedometer-style thinking effort indicator on a 24-unit grid (`EffortGauge.swift`). */
@Composable
internal fun EffortGauge(
    fraction: Float?,
    size: Dp = 18.dp,
    tint: Color = Brand.current.ink,
    modifier: Modifier = Modifier,
) {
    val animated by animateFloatAsState(
        targetValue = (fraction ?: -1f).coerceIn(-1f, 1f),
        label = "effortGauge",
    )
    Canvas(modifier.size(size)) {
        val s = minOf(this.size.width, this.size.height) / 24f
        val center = Offset(12f * s, 14f * s)
        val radius = 9f * s
        val strokeWidth = (if (size <= 16.dp) 2.3f else 2.0f) * s
        val stroke = Stroke(width = strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round)
        val topLeft = Offset(center.x - radius, center.y - radius)
        val arcSize = Size(radius * 2f, radius * 2f)

        drawArc(tint.copy(alpha = 0.24f), startAngle = 150f, sweepAngle = 240f, useCenter = false, topLeft = topLeft, size = arcSize, style = stroke)
        if (animated >= 0f) {
            val sweep = 240f * animated.coerceIn(0f, 1f)
            drawArc(tint, startAngle = 150f, sweepAngle = sweep, useCenter = false, topLeft = topLeft, size = arcSize, style = stroke)
            val rad = ((150f + sweep) * PI / 180.0)
            val needleLen = 5.4f * s
            val tip = Offset(center.x + (cos(rad) * needleLen).toFloat(), center.y + (sin(rad) * needleLen).toFloat())
            drawLine(tint, start = center, end = tip, strokeWidth = strokeWidth, cap = StrokeCap.Round)
            drawCircle(tint, radius = 1.7f * s, center = center)
        }
    }
}

/** Draws server-resolved 24x24 SVG path strings natively (e.g. plugin custom icons). */
@Composable
private fun SvgPathsIcon(paths: List<String>, size: Dp, tint: Color) {
    val parsed = remember(paths) {
        paths.mapNotNull { d -> runCatching { PathParser().parsePathString(d).toPath() }.getOrNull() }
    }
    Canvas(Modifier.size(size)) {
        val factor = minOf(this.size.width, this.size.height) / 24f
        val stroke = Stroke(width = 2f, cap = StrokeCap.Round, join = StrokeJoin.Round)
        scale(scaleX = factor, scaleY = factor, pivot = Offset.Zero) {
            parsed.forEach { path -> drawPath(path, color = tint, style = stroke) }
        }
    }
}

/** Shared one-line model name with an optional quiet detail or speedometer beside it. */
@Composable
internal fun ModelNameDetailRow(
    name: String,
    detail: String?,
    modifier: Modifier = Modifier,
    effortFraction: Float? = null,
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
        if (effortFraction != null) {
            EffortGauge(fraction = effortFraction, size = 15.dp, tint = Brand.current.muted)
        } else if (cleanDetail != null) {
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
                ModelNameDetailRow(
                    name = label,
                    detail = if (presentation.isCompacting || presentation.effortFraction != null) null else presentation.effort,
                    effortFraction = if (presentation.isCompacting) null else presentation.effortFraction,
                )
            }
            if (work != null && working != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                    Row(Modifier.alpha(0.7f), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                        work.running.take(3).forEach { turn -> key(turn.turn) { WorkRing(turn, diameter = 10.dp, hasMark = false) } }
                    }
                    BasicText(
                        working, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = small(brand.muted).copy(fontSize = 11.5.sp, lineHeight = 14.sp),
                    )
                }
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
    picker: MainSessionPickerModel? = null,
    isOutOfReach: Boolean = false,
    isSaving: Boolean = false,
    saveError: String? = null,
    isExpanded: Boolean,
    onClose: () -> Unit,
    onChangeModel: () -> Unit,
    onPickSetting: ((Setting, JsonElement) -> Unit)? = null,
    pluginChatName: String?,
    pluginChatId: String?,
    pluginChatAppearance: PluginChatAppearance? = null,
    blocks: List<AgentWork.PillBlock>,
    pluginChatNote: String?,
    onOpenPluginChat: () -> Unit,
    modifier: Modifier = Modifier,
    agents: @Composable ColumnScope.() -> Unit,
) {
    val brand = Brand.current
    val panelColor = pillPanelColor()
    val still = isReducedMotion
    val hasPlugins = !pluginChatName.isNullOrBlank() || blocks.isNotEmpty()
    PillDetailsPanel(
        isExpanded, modifier, PaddingValues(horizontal = 14.dp, vertical = 8.dp), spacing = 0.dp,
        enter = if (still) fadeIn() else fadeIn() + expandIn(Motion.toastSpec(), expandFrom = Alignment.TopEnd),
        exit = if (still) fadeOut() else fadeOut() + shrinkOut(Motion.toastSpec(), shrinkTowards = Alignment.TopEnd),
    ) {
        LifeRow(
            presentation = presentation,
            picker = picker,
            isOutOfReach = isOutOfReach,
            isSaving = isSaving,
            saveError = saveError,
            onClose = onClose,
            onChangeModel = onChangeModel,
            onPickSetting = onPickSetting,
        )
        if (saveError == null) {
            presentation.pendingSwitchText?.let {
                BasicText(it, Modifier.padding(start = AGENT_DISC + 12.dp, bottom = 8.dp), style = small(brand.muted).copy(fontSize = 13.sp))
            }
        }
        val pluginsHeading: @Composable () -> Unit = {
            BasicText(
                "Plugins",
                Modifier.padding(top = 12.dp).semantics { heading() },
                style = small(brand.muted).copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
            )
        }
        val chatRow: @Composable () -> Unit = {
            if (!pluginChatName.isNullOrBlank()) {
                Row(
                    Modifier.fillMaxWidth().padding(top = 4.dp).heightIn(min = 52.dp).clickable(role = Role.Button, onClick = onOpenPluginChat),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Disc {
                        val iconPaths = pluginChatAppearance?.iconPaths?.takeIf { it.isNotEmpty() }
                        val symbolRes = pluginSymbolDrawable(pluginChatAppearance?.symbol)
                        if (iconPaths != null) {
                            SvgPathsIcon(iconPaths, size = 16.dp, tint = brand.ink)
                        } else {
                            Icon(painterResource(symbolRes ?: R.drawable.ic_chat), contentDescription = null, Modifier.size(16.dp), tint = brand.ink)
                        }
                    }
                    Column {
                        BasicText(pluginChatName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = rowTitle(brand.ink))
                        if (pluginChatNote != null) BasicText(pluginChatNote, style = small(brand.muted).copy(fontSize = 13.sp))
                    }
                }
            }
        }
        val scroll = rememberScrollState()
        Box(Modifier.weight(1f, fill = false).padding(top = 8.dp)) {
            Column(Modifier.verticalScroll(scroll).animateContentSize(Motion.finiteSpec(Motion.toastSpec(), isReducedMotion))) {
                agents()
                if (blocks.isNotEmpty()) {
                    pluginsHeading()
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
        if (blocks.isEmpty() && hasPlugins) {
            pluginsHeading()
            chatRow()
        }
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
private fun LifeRow(
    presentation: MainSessionPillPresentation,
    picker: MainSessionPickerModel?,
    isOutOfReach: Boolean,
    isSaving: Boolean,
    saveError: String?,
    onClose: () -> Unit,
    onChangeModel: () -> Unit,
    onPickSetting: ((Setting, JsonElement) -> Unit)?,
) {
    val canPickModel = picker?.canSwitchModel == true && onPickSetting != null && !presentation.isCompacting && !isOutOfReach && !isSaving
    val canPickEffort = picker?.efforts?.isNotEmpty() == true && onPickSetting != null && !presentation.isCompacting && !isOutOfReach && !isSaving
    var modelMenuOpen by remember { mutableStateOf(false) }
    var effortMenuOpen by remember { mutableStateOf(false) }
    var browsingAccountId by remember(picker?.currentAccountId) { mutableStateOf(picker?.currentAccountId ?: picker?.providers?.firstOrNull()?.id) }

    val actions: @Composable () -> Unit = {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (canPickEffort && picker != null) {
                Box {
                    val brand = Brand.current
                    Box(
                        Modifier.size(MIN_TOUCH_TARGET_DP.dp).clip(CircleShape)
                            .clickable(role = Role.Button) {
                                modelMenuOpen = false
                                effortMenuOpen = !effortMenuOpen
                            }
                            .clearAndSetSemantics {
                                contentDescription = "Thinking effort, ${picker.currentEffortLabel ?: presentation.effort ?: "Default"}"
                                role = Role.Button
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            Modifier.size(34.dp).clip(CircleShape).background(if (effortMenuOpen) brand.ink else brand.tint),
                            contentAlignment = Alignment.Center,
                        ) {
                            EffortGauge(
                                fraction = picker.currentEffortFraction ?: presentation.effortFraction,
                                size = 17.dp,
                                tint = if (effortMenuOpen) brand.page else brand.ink,
                            )
                        }
                    }
                    DropdownMenu(
                        expanded = effortMenuOpen,
                        onDismissRequest = { effortMenuOpen = false },
                        shape = RoundedCornerShape(24.dp),
                        containerColor = pillPanelColor(),
                        shadowElevation = 0.dp,
                    ) {
                        Column(Modifier.widthIn(min = 196.dp, max = 220.dp).padding(vertical = 4.dp, horizontal = 8.dp)) {
                            picker.efforts.forEach { effort ->
                                Row(
                                    Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                        .clip(RoundedCornerShape(14.dp))
                                        .clickable(role = Role.Button) {
                                            effortMenuOpen = false
                                            if (!effort.isSelected) {
                                                picker.setting?.let { onPickSetting?.invoke(it, effort.value) }
                                            }
                                        }
                                        .padding(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    EffortGauge(fraction = effort.fraction, size = 16.dp, tint = brand.ink)
                                    BasicText(effort.label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = rowTitle(brand.ink))
                                    if (effort.isSelected) {
                                        Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(14.dp), tint = brand.ok)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            MoreModelButton(onChangeModel)
        }
    }

    val modelSection: @Composable (Modifier) -> Unit = { mod ->
        Box(mod) {
            LifeWords(
                presentation = presentation,
                canPickModel = canPickModel,
                isSaving = isSaving,
                saveError = saveError,
                onClick = {
                    if (canPickModel) {
                        effortMenuOpen = false
                        browsingAccountId = picker?.currentAccountId ?: picker?.providers?.firstOrNull()?.id
                        modelMenuOpen = !modelMenuOpen
                    } else {
                        onClose()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            if (canPickModel && picker != null) {
                val brand = Brand.current
                val selectedProviderId = browsingAccountId ?: picker.currentAccountId ?: picker.providers.firstOrNull()?.id
                val models = selectedProviderId?.let(picker::models).orEmpty()
                DropdownMenu(
                    expanded = modelMenuOpen,
                    onDismissRequest = { modelMenuOpen = false },
                    shape = RoundedCornerShape(24.dp),
                    containerColor = pillPanelColor(),
                    shadowElevation = 0.dp,
                ) {
                    Column(
                        Modifier.widthIn(min = 248.dp, max = 280.dp).padding(vertical = 6.dp, horizontal = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (picker.showsProviderSelector) {
                            Row(
                                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                picker.providers.forEach { provider ->
                                    val chosen = provider.id == selectedProviderId
                                    Row(
                                        Modifier.heightIn(min = 34.dp).clip(RoundedCornerShape(50))
                                            .background(if (chosen) brand.ink else brand.tint)
                                            .clickable(role = Role.Button) { browsingAccountId = provider.id }
                                            .padding(horizontal = 12.dp, vertical = 6.dp),
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        BasicText(
                                            providerShortLabel(provider.driver),
                                            style = small(if (chosen) brand.page else brand.muted).copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                                        )
                                        BasicText(
                                            provider.label,
                                            maxLines = 1,
                                            style = small(if (chosen) brand.page else brand.ink).copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                                        )
                                    }
                                }
                            }
                        }
                        models.forEach { choice ->
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .clickable(role = Role.Button) {
                                        modelMenuOpen = false
                                        if (choice.isSelected) return@clickable
                                        if (choice.requiresRetentionConsent) {
                                            onChangeModel()
                                            return@clickable
                                        }
                                        if (selectedProviderId != null) {
                                            val value = picker.settingValue(choice.id, selectedProviderId)
                                            val setting = picker.setting
                                            if (setting != null && value != null) onPickSetting?.invoke(setting, value)
                                        }
                                    }
                                    .padding(horizontal = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                BasicText(
                                    choice.name,
                                    Modifier.weight(1f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = rowTitle(brand.ink),
                                )
                                if (choice.isSelected) {
                                    Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(14.dp), tint = brand.ok)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (isLargeText) {
        Column(Modifier.fillMaxWidth().padding(bottom = 4.dp)) {
            modelSection(Modifier.fillMaxWidth())
            actions()
        }
    } else {
        Row(
            Modifier.fillMaxWidth().padding(bottom = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            modelSection(Modifier.weight(1f))
            actions()
        }
    }
}

@Composable
private fun LifeWords(
    presentation: MainSessionPillPresentation,
    canPickModel: Boolean,
    isSaving: Boolean,
    saveError: String?,
    onClick: () -> Unit,
    modifier: Modifier,
) {
    val brand = Brand.current
    Row(
        modifier.heightIn(min = 52.dp)
            .clickable(onClickLabel = if (canPickModel) "Choose model" else "Close", role = Role.Button, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = "${presentation.talkBackLabel}, context ${presentation.contextText}, cache ${presentation.cacheText}"
                role = Role.Button
                onClick(if (canPickModel) "Choose model" else "Close") { onClick(); true }
            },
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Disc { BasicText(providerShortLabel(presentation.driver), style = small(brand.muted).copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold)) }
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                BasicText(
                    presentation.modelTitle,
                    modifier = Modifier.weight(1f, fill = false),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = rowTitle(brand.ink),
                )
                if (canPickModel) {
                    Icon(painterResource(R.drawable.ic_chevron_down), contentDescription = null, Modifier.size(13.dp), tint = brand.muted)
                }
            }
            when {
                isSaving -> BasicText("Saving…", maxLines = 1, overflow = TextOverflow.Ellipsis, style = small(brand.muted).copy(fontSize = 13.sp))
                saveError != null -> BasicText(saveError, maxLines = 2, overflow = TextOverflow.Ellipsis, style = small(brand.flag).copy(fontSize = 13.sp))
                else -> BasicText(
                    if (presentation.isCompacting) "Compacting…" else presentation.standing,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = small(brand.muted).copy(fontSize = 13.sp),
                )
            }
        }
    }
}

@Composable
private fun MoreModelButton(onChangeModel: () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier.size(MIN_TOUCH_TARGET_DP.dp).clip(CircleShape)
            .clickable(role = Role.Button, onClick = onChangeModel)
            .clearAndSetSemantics {
                contentDescription = "More model settings"
                role = Role.Button
                onClick { onChangeModel(); true }
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(34.dp).clip(CircleShape).background(brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_more), contentDescription = null, Modifier.size(16.dp), tint = brand.ink)
        }
    }
}

private fun rowTitle(color: Color) = small(color).copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold)

@Composable
private fun Disc(mark: @Composable () -> Unit) {
    Box(Modifier.size(AGENT_DISC).background(Brand.current.tint, CircleShape), contentAlignment = Alignment.Center) { mark() }
}
