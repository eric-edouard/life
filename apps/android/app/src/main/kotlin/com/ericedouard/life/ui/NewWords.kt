package com.ericedouard.life.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.ResolvedTextDirection
import kotlinx.coroutines.delay

/** When the new words of an answer being written come in, from left to right (the iPhone's `NewWordsMask` and `RevealInk`). Pure. */
class NewWords {
    data class Fresh(val from: Int, val to: Int, val begins: Long, val ends: Long)

    var fresh = emptyList<Fresh>()
        private set
    private var length = 0

    /** Notes the words past the last length, which start once those before them are in, never more than a sweep behind. */
    fun grew(to: Int, now: Long) {
        val from = length
        length = to
        // Written over (a link's address folding away): what stood past there is no more.
        fresh = fresh.filter { it.ends + FADE > now && (to >= from || it.to <= to) }
        // More at once is no writing: an answer that came whole, or one he comes back to.
        if (to - from !in 1..MOST) return
        val begins = maxOf(now, fresh.lastOrNull()?.ends ?: now)
        fresh = fresh + Fresh(from, to, begins, minOf(begins + (to - from) * GLYPH, now + SWEEP))
    }

    /** Notes words that landed at once, however many: in within one sweep. */
    fun landed(from: Int, to: Int, now: Long) {
        fresh = if (to > from) listOf(Fresh(from, to, now, now + minOf((to - from) * GLYPH, SWEEP))) else emptyList()
    }

    fun isMoving(now: Long) = fresh.any { it.ends + FADE > now }

    companion object {
        const val FADE = 125_000_000L
        const val SWEEP = 500_000_000L
        const val GLYPH = 15_625_000L
        const val MOST = 300
        const val DURATION_MS = (SWEEP + FADE) / 1_000_000
    }
}

/** Life's words, those added to them fading in while `isLive`. They are laid out once, whole: a frame of the fade only draws. */
@Composable
internal fun WrittenText(text: AnnotatedString, modifier: Modifier, style: TextStyle, isLive: Boolean) {
    if (!isLive || isReducedMotion) return BasicText(text, modifier, style = style)
    val words = remember { NewWords() }
    remember(text.length) { words.grew(text.length, System.nanoTime()) }
    // Read as it draws alone, so a frame composes and lays out nothing.
    var now by remember { mutableLongStateOf(0L) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    LaunchedEffect(text.length) {
        do withFrameNanos { now = it } while (words.isMoving(now))
    }
    BasicText(
        text,
        modifier
            .graphicsLayer { compositingStrategy = if (words.isMoving(now)) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
            .drawWithContent {
                drawContent()
                val at = now
                layout?.let { drawn -> for (fresh in words.fresh) if (fresh.ends + NewWords.FADE > at) ink(drawn, fresh, at) }
            },
        style = style,
        onTextLayout = { layout = it },
    )
}

/** Takes away what of `fresh` is not in yet: one soft edge crosses its lines, one after another. */
internal fun DrawScope.ink(layout: TextLayoutResult, fresh: NewWords.Fresh, now: Long) {
    val end = minOf(fresh.to, layout.layoutInput.text.length)
    if (fresh.from >= end) return
    val lines = (layout.getLineForOffset(fresh.from)..layout.getLineForOffset(end - 1)).map { line ->
        val (starts, stops) = layout.getLineLeft(line) to layout.getLineRight(line)
        val isRtl = layout.getParagraphDirection(layout.getLineStart(line)) == ResolvedTextDirection.Rtl
        val from = if (fresh.from > layout.getLineStart(line)) layout.getHorizontalPosition(fresh.from, true) else if (isRtl) stops else starts
        val to = if (end < layout.getLineEnd(line)) layout.getHorizontalPosition(end, true) else if (isRtl) starts else stops
        Triple(line, minOf(from, to), maxOf(from, to))
    }
    val width = lines.sumOf { (it.third - it.second).toDouble() }.toFloat().coerceAtLeast(1f)
    // How far the edge has come along all the lines, and how wide it is.
    val sweep = (fresh.ends - fresh.begins).coerceAtLeast(NewWords.FADE / 4)
    val soft = width * NewWords.FADE / sweep
    var front = (now - fresh.begins).toFloat() / sweep * width
    for ((line, left, right) in lines) {
        val top = layout.getLineTop(line)
        drawRect(
            Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = left + front - soft, endX = left + front),
            Offset(left, top), Size(right - left, layout.getLineBottom(line) - top), blendMode = BlendMode.DstIn,
        )
        front -= right - left
    }
}

/** What stands under words being written: out of sight while they come in, then in from left to right like them. Its room is kept, so
 * nothing moves. `words` grows with them; 0 before the first. */
@Composable
internal fun Modifier.comesAfter(words: Int): Modifier {
    if (words == 0 || isReducedMotion) return this
    val shown = remember { Animatable(0f) }
    LaunchedEffect(words) {
        shown.snapTo(0f)
        delay(NewWords.DURATION_MS)
        shown.animateTo(1f, tween(NewWords.DURATION_MS.toInt(), easing = LinearEasing))
    }
    return graphicsLayer { compositingStrategy = if (shown.value < 1f) CompositingStrategy.Offscreen else CompositingStrategy.Auto }.drawWithContent {
        drawContent()
        val soft = size.width * 0.3f
        val front = shown.value * (size.width + soft)
        if (shown.value < 1f) drawRect(Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = front - soft, endX = front), blendMode = BlendMode.DstIn)
    }
}
