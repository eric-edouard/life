package com.ericedouard.life.settings

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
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
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.time.Instant
import kotlinx.coroutines.delay

/**
 * Calmer agent progress ring (`Spinner.swift` + `WorkRing`, `#5463`): rotates once every `AGENT_RING_TURN_MS` (1.8 s),
 * shows the provider's short mark inside, and closes in calm sage `ok` when finished.
 */
@Composable
internal fun WorkRing(
    work: AgentWork.Turn,
    diameter: Dp = 24.dp,
    now: Instant = Instant.now(),
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val isFinished = work.endedAt != null
    val progress = if (isFinished) null else work.progress(now)
    val track = brand.muted.copy(alpha = 0.25f)
    val arcColor = if (isFinished && work.isDone) brand.ok else brand.ai
    val angle = if (!isFinished && progress == null) {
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
            val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round)
            drawCircle(color = if (isFinished) arcColor.copy(alpha = 0.3f) else track, style = stroke)
            when {
                isFinished -> drawArc(color = arcColor, startAngle = 0f, sweepAngle = 360f, useCenter = false, style = stroke)
                progress != null -> drawArc(
                    color = arcColor,
                    startAngle = -90f,
                    sweepAngle = (progress * 360.0).toFloat().coerceIn(8f, 360f),
                    useCenter = false,
                    style = stroke,
                )
                else -> drawArc(color = arcColor, startAngle = -135f + angle, sweepAngle = 90f, useCenter = false, style = stroke)
            }
        }
        if (isFinished && work.isDone) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(diameter * 0.48f), tint = brand.ok)
        } else {
            BasicText(
                providerShortLabel(work.runsOn?.driver),
                style = small(brand.muted).copy(fontSize = (diameter.value * 0.4f).sp, fontWeight = FontWeight.SemiBold),
            )
        }
    }
}

/**
 * Pill above the Life tab's field while any agent works (`AgentWorkPill.swift`, row A189, `#5463`):
 * up to 3 rings with provider marks and short status label. Never emits a cross-screen "Working…" toast.
 */
@Composable
internal fun AgentWorkPill(work: AgentWork, onOpen: () -> Unit, modifier: Modifier = Modifier, clickable: Boolean = true) {
    val label = work.pillLabel ?: return
    val brand = Brand.current
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clip(CircleShape)
            .background(brand.card)
            .then(if (clickable) Modifier.clickable(role = Role.Button, onClick = onOpen) else Modifier)
            .padding(start = 10.dp, end = 16.dp, top = 8.dp, bottom = 8.dp)
            .semantics(mergeDescendants = true) { contentDescription = work.label ?: label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            work.running.take(3).forEach { turn -> WorkRing(turn, diameter = 22.dp) }
        }
        BasicText(label, style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** "Working on" page (`AgentWorkPage.swift`, row A190, `#5414`, `#5463`): active turns, subtasks, provider marks, and Just finished. */
data object AgentWorkPage : Page {
    @Composable override fun Content(app: App) {
        val brand = Brand.current
        LaunchedEffect(Unit) {
            while (true) {
                app.store.agents.refreshWork()
                delay(AGENT_WORK_POLL_MS)
            }
        }
        val work = app.store.agents.work
        val now = Instant.now()
        PageFrame(app, "Working on") { padding ->
            ScrollingColumn(padding) {
                BasicText("Working on", style = title(brand.ink))
                when {
                    work == null -> QuietNote("Reading…")
                    work.running.isEmpty() && work.finished.isEmpty() -> QuietNote("Nothing running.")
                    else -> {
                        work.running.forEach { turn -> WorkRow(app, turn, now) }
                        if (work.finished.isNotEmpty()) {
                            SectionHeading("Just finished")
                            work.finished.forEach { turn -> WorkRow(app, turn, now) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkRow(app: App, work: AgentWork.Turn, now: Instant) {
    val brand = Brand.current
    val matterId = work.matter
    val rowModifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 48.dp)
        .then(if (matterId != null) Modifier.clickable(role = Role.Button) { app.pages.open(MatterPage(matterId, work.title)) } else Modifier)
        .padding(vertical = 8.dp)
    Row(rowModifier, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        WorkRing(work, diameter = 30.dp, now = now, modifier = Modifier.padding(top = 2.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            val heading = if (matterId != null) "${work.title}\u00A0↗" else work.title
            BasicText(
                heading.ifBlank { "Agent task" },
                style = body(if (matterId != null) brand.ai else brand.ink).copy(fontWeight = FontWeight.SemiBold),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (work.endedAt == null && !work.doing.isNullOrBlank() && work.doing != work.title) {
                BasicText(work.doing, style = small(brand.ink.copy(alpha = 0.85f)), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            val metaParts = listOfNotNull(work.meta(now), work.runsOn?.words?.ifBlank { null })
            if (metaParts.isNotEmpty()) {
                BasicText(metaParts.joinToString(" · "), style = small(brand.muted))
            }
        }
    }
}

private const val AGENT_WORK_POLL_MS = 15_000L
