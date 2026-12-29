package com.ericedouard.life.settings

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.settings.agents.AGENT_RING_TURN_MS
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.providerShortLabel
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import java.time.Instant
import kotlinx.coroutines.launch

/**
 * Calmer agent progress ring (`Spinner.swift` + `WorkRing`, `#5463`): rotates once every `AGENT_RING_TURN_MS` (1.8 s),
 * shows the provider's short mark inside (`hasMark`; none in the closed pill, whose rings are too small for one), and closes in calm sage `ok` when finished.
 */
@Composable
internal fun WorkRing(
    work: AgentWork.Turn,
    diameter: Dp = 24.dp,
    hasMark: Boolean = true,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val isFinished = work.endedAt != null
    val progress = if (isFinished) null else work.progress(now)
    val track = brand.muted.copy(alpha = 0.25f)
    val arcColor = if (isFinished && work.isDone) brand.ok else brand.ai
    val angle = if (!isFinished && progress == null && !isReducedMotion && !work.isSilent) {
        val transition = rememberInfiniteTransition(label = "agentRing")
        val animated by transition.animateFloat(
            initialValue = 0f,
            targetValue = 360f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = AGENT_RING_TURN_MS, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "agentRingAngle",
        )
        animated
    } else {
        0f
    }

    Box(modifier.size(diameter), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(diameter)) {
            val stroke = Stroke(width = (if (hasMark) 2.dp else 1.5.dp).toPx(), cap = StrokeCap.Round)
            // Whole inside its own square: what fades the closed pill's rings cuts anything drawn past it.
            val corner = Offset(stroke.width / 2, stroke.width / 2)
            val oval = Size(size.width - stroke.width, size.height - stroke.width)
            fun arc(color: Color, startAngle: Float, sweepAngle: Float) = drawArc(color, startAngle, sweepAngle, useCenter = false, corner, oval, style = stroke)
            arc(if (isFinished) arcColor.copy(alpha = 0.3f) else track, 0f, 360f)
            when {
                isFinished -> arc(arcColor, 0f, 360f)
                progress != null -> arc(arcColor, -90f, (progress * 360.0).toFloat().coerceIn(8f, 360f))
                else -> arc(arcColor, -135f + angle, 90f)
            }
        }
        if (isFinished && work.isDone) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(diameter * 0.48f), tint = brand.ok)
        } else if (hasMark) {
            BasicText(
                providerShortLabel(work.runsOn?.driver),
                style = small(brand.muted).copy(fontSize = (diameter.value * 0.4f).sp, fontWeight = FontWeight.SemiBold),
            )
        }
    }
}

/**
 * The agents in the open session pill (`AgentWorkList.swift`; glossary, "agent work overview"): each turn under way, then
 * "Just finished". Out of reach, or while its first read fails, one line says so; with nothing to say it takes no place.
 */
@Composable
internal fun AgentWorkList(app: App, isOutOfReach: Boolean, now: Instant, openMatter: (MatterPage) -> Unit) {
    val brand = Brand.current
    val agents = app.store.agents
    val work = agents.work
    val problem = agents.workProblem.takeIf { work == null }
    if (isOutOfReach) {
        BasicText("Can’t reach your computer", Modifier.padding(start = AGENT_DISC + 12.dp, top = 8.dp, bottom = 8.dp), style = small(brand.muted))
        return
    }
    if (problem != null) {
        LaunchedEffect(Unit) { app.store.reportUiFailure("activity", "shown") }
        val scope = rememberCoroutineScope()
        val words = @Composable { modifier: Modifier -> BasicText(problem, modifier.padding(vertical = 8.dp), style = small(brand.muted)) }
        val again = @Composable {
            Pill("Try again", primary = false) {
                app.store.reportUiFailure("activity", "retry")
                scope.launch { agents.refreshWork() }
            }
        }
        val beside = Modifier.fillMaxWidth().padding(start = AGENT_DISC + 12.dp)
        if (isLargeText) {
            Column(beside) {
                words(Modifier)
                again()
            }
        } else {
            Row(beside, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                words(Modifier.weight(1f))
                again()
            }
        }
        return
    }
    if (work == null) return
    LaunchedEffect(Unit) { app.store.uiFailures.clear("activity") }
    work.running.forEach { turn -> key(turn.turn) { WorkRow(turn, now, openMatter) } }
    if (work.finished.isNotEmpty()) {
        BasicText(
            "Just finished",
            Modifier.padding(top = 8.dp).semantics { heading() },
            style = small(brand.muted).copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
        )
        work.finished.forEach { turn -> key(turn.turn) { WorkRow(turn, now, openMatter) } }
    }
}

/** One agent's turn. With no matter there is nothing more to open: no button. */
@Composable
private fun WorkRow(work: AgentWork.Turn, now: Instant, openMatter: (MatterPage) -> Unit) {
    val brand = Brand.current
    val matterId = work.matter
    val rowModifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 48.dp)
        .then(if (matterId != null) Modifier.clickable(role = Role.Button) { openMatter(MatterPage(matterId, work.title)) } else Modifier)
        .padding(vertical = 8.dp)
    Row(rowModifier, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        WorkRing(work, diameter = AGENT_DISC, now = now)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val heading = if (matterId != null) "${work.title}\u00A0↗" else work.title
            BasicText(
                heading.ifBlank { "Agent task" },
                style = small(if (matterId != null) brand.ai else brand.ink).copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
            )
            if (work.endedAt == null && !work.doing.isNullOrBlank() && work.doing != work.title) {
                BasicText(work.doing, style = small(brand.ink.copy(alpha = 0.85f)))
            }
            val metaParts = listOfNotNull(work.meta(now), work.runsOn?.words?.ifBlank { null })
            if (metaParts.isNotEmpty()) {
                BasicText(metaParts.joinToString(" · "), style = small(brand.muted).copy(fontSize = 13.sp))
            }
        }
    }
}

/** The disc that starts each row of the open pill: Life's, an agent's ring, a plugin's. */
internal val AGENT_DISC = 30.dp
