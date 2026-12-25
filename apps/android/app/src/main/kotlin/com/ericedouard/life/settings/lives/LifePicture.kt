package com.ericedouard.life.settings.lives

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.Party
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small

/** How two Lives stand: his phone is in the line while he checks every answer, the line passes over it once Life answers by
 * itself, and a gap means nothing goes through. */
enum class LifeLink { Asks, Direct, Paused, Apart, Trying, Joined }

/** Two people and the line between their Lives (the iPhone's `LifePicture`). `name`: the other person, null for nobody yet. */
@Composable
internal fun LifePicture(scene: LivesScene, name: String?, person: Party?, link: LifeLink) {
    val brand = Brand.current
    val other = name ?: "someone"
    val spoken = when (link) {
        LifeLink.Asks -> "Questions from $other stop at your phone"
        LifeLink.Direct -> "Questions from $other are answered directly"
        LifeLink.Paused -> "Paused"
        LifeLink.Joined -> "Connected"
        LifeLink.Apart, LifeLink.Trying -> "Not connected"
    }
    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp).clearAndSetSemantics { contentDescription = spoken }, contentAlignment = Alignment.Center) {
        Row(Modifier.widthIn(max = 382.dp).fillMaxWidth().padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp)) {
            Named(name ?: "Someone") {
                if (name != null) LifeFace(scene, name, person, FACE)
                else Box(Modifier.size(FACE).background(brand.tint, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_plus), contentDescription = null, Modifier.size(26.dp), tint = brand.muted)
                }
            }
            LifeLine(link, Modifier.weight(1f).height(FACE))
            Named("You") { LifeFace(scene, scene.called ?: "You", scene.people.firstOrNull { it.isOwner }, FACE) }
        }
    }
}

@Composable
private fun Named(name: String, picture: @Composable () -> Unit) =
    Column(Modifier.width(FACE), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        picture()
        BasicText(name, style = small(Brand.current.ink).copy(textAlign = TextAlign.Center), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }

/** Someone's face by what Life knows of them, else by the name their own Life gave. */
@Composable
internal fun LifeFace(scene: LivesScene, name: String, person: Party?, size: Dp) =
    if (person != null) scene.face(person, size) else Face(name, isOrganization = false, picture = null, size)

@Composable
private fun LifeLine(link: LifeLink, modifier: Modifier) {
    val brand = Brand.current
    val isStill = isReducedMotion
    val hasPhone = link == LifeLink.Asks || link == LifeLink.Direct
    val gap by animateDpAsState(
        when (link) {
            LifeLink.Asks -> PHONE_WIDTH + 8.dp
            LifeLink.Paused, LifeLink.Apart -> PHONE_WIDTH
            LifeLink.Trying -> 12.dp
            // The two halves meet inside their round ends, so no seam shows.
            LifeLink.Direct, LifeLink.Joined -> -LINE
        }, tween(MOVE), label = "gap",
    )
    val color by animateColorAsState(if (link == LifeLink.Paused || link == LifeLink.Apart) brand.tint else brand.ink, tween(MOVE), label = "line")
    // Stepped aside, under the line, once Life answers by itself.
    val aside by animateFloatAsState(if (link == LifeLink.Direct) 1f else 0f, tween(MOVE), label = "aside")
    val phone by animateFloatAsState(if (hasPhone) 1f else 0f, tween(MOVE), label = "phone")
    val pause by animateFloatAsState(if (link == LifeLink.Paused) 1f else 0f, tween(MOVE), label = "pause")
    // Each new choice sends one question along the line.
    val trip = remember { Animatable(0f) }
    LaunchedEffect(link, isStill) {
        trip.snapTo(0f)
        if (hasPhone && !isStill) trip.animateTo(1f, tween(TRIP, delayMillis = MOVE, easing = FastOutSlowInEasing))
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            val (y, stroke) = center.y to LINE.toPx()
            // Round ends reach half a stroke past each point.
            val (start, end) = stroke / 2 to size.width - stroke / 2
            val half = (gap.toPx() + stroke) / 2
            val (left, right) = center.x - half to center.x + half
            if (phone > 0f) {
                translate(top = 50.dp.toPx() * aside) { scale(1f - 0.46f * aside, center) { drawPhone(brand, phone * (1f - 0.45f * aside)) } }
            }
            if (left > start) drawLine(color, Offset(start, y), Offset(left, y), stroke, StrokeCap.Round)
            if (right < end) drawLine(color, Offset(right, y), Offset(end, y), stroke, StrokeCap.Round)
            val way = trip.value
            if (way > 0f && way < 1f) {
                val shown = minOf(1f, way / 0.15f, (1f - way) / 0.2f)
                drawCircle(brand.ai, DOT.toPx() / 2, Offset(start + ((if (link == LifeLink.Direct) end else left) - start) * way, y), alpha = shown)
            }
        }
        Icon(painterResource(R.drawable.ic_pause), contentDescription = null, Modifier.size(24.dp).alpha(pause), tint = brand.muted)
    }
}

/** His phone, a card on it. */
private fun DrawScope.drawPhone(brand: Brand, alpha: Float) {
    val body = Size(PHONE_WIDTH.toPx(), PHONE_HEIGHT.toPx())
    val corner = Offset(center.x - body.width / 2, center.y - body.height / 2)
    drawRoundRect(brand.ink, corner, body, CornerRadius(11.dp.toPx()), Stroke(3.dp.toPx()), alpha)
    val card = Size(30.dp.toPx(), 12.dp.toPx())
    listOf(brand.ai to -card.height - 2.dp.toPx(), brand.tint to 2.dp.toPx()).forEach { (color, down) ->
        drawRoundRect(color, Offset(center.x - card.width / 2, center.y + down), card, CornerRadius(4.dp.toPx()), alpha = alpha)
    }
}

private val FACE = 74.dp
private val LINE = 10.dp
private val DOT = 14.dp
private val PHONE_WIDTH = 48.dp
private val PHONE_HEIGHT = 78.dp
private const val MOVE = 350
private const val TRIP = 1_100
