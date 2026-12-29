package com.ericedouard.life.ui

import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import kotlin.math.abs

/** Words a dictation just put in a field (the iPhone's `LandedWords`): they fade in where they stand, every other word is left alone,
 * and the field scrolls to their end. */
@Stable
internal class LandedWords {
    val scroll = ScrollState(0)
    val words = NewWords()
    var layout: () -> TextLayoutResult? = { null }
    var now by mutableLongStateOf(0L)
    var landed by mutableStateOf<Landing?>(null)
        private set

    /** One landing: never equal to another, so the same words twice are two. */
    class Landing(val range: TextRange)

    fun land(range: TextRange, fades: Boolean) {
        now = System.nanoTime()
        if (fades) words.landed(range.min, range.max, now)
        landed = Landing(range)
    }

    companion object {
        /** Where a field showing `viewport` of its text rests with the line from `top` to `bottom` in sight, moved no more than that needs. */
        fun rest(at: Int, viewport: Int, top: Int, bottom: Int) = if (top < at) top else maxOf(at, bottom - viewport)
    }
}

@Composable
internal fun rememberLandedWords(): LandedWords {
    val landed = remember { LandedWords() }
    val still = isReducedMotion
    LaunchedEffect(landed.landed) {
        val end = landed.landed?.range?.max ?: return@LaunchedEffect
        // The field has its new words and its height.
        withFrameNanos { }
        withFrameNanos { }
        val layout = landed.layout() ?: return@LaunchedEffect
        val line = layout.getLineForOffset(end.coerceAtMost(layout.layoutInput.text.length))
        val rest = LandedWords.rest(
            landed.scroll.value, landed.scroll.viewportSize, layout.getLineTop(line).toInt(), layout.getLineBottom(line).toInt() + 1,
        )
        // The fade never spends its time on words out of sight.
        val shown = layout.getLineStart(layout.getLineForVerticalPosition(rest + 1f))
        if (!still && landed.landed?.range?.let { shown > it.min } == true) landed.words.landed(shown, end, System.nanoTime())
        // A short way glides; a longer one is a jump, for gliding would rush words past him.
        val glides = !still && abs(rest - landed.scroll.value) < landed.scroll.viewportSize
        if (glides) landed.scroll.animateScrollTo(rest) else landed.scroll.scrollTo(rest)
    }
    LaunchedEffect(landed.landed) {
        while (landed.words.isMoving(landed.now)) withFrameNanos { landed.now = it }
    }
    return landed
}

/** On the field `landed` is of, which gives it its `scroll` and its layout. A frame of the fade only draws. */
internal fun Modifier.shows(landed: LandedWords): Modifier = this
    .graphicsLayer {
        compositingStrategy = if (landed.words.isMoving(landed.now)) CompositingStrategy.Offscreen else CompositingStrategy.Auto
    }
    .drawWithContent {
        drawContent()
        val now = landed.now
        if (!landed.words.isMoving(now)) return@drawWithContent
        val layout = landed.layout() ?: return@drawWithContent
        translate(top = -landed.scroll.value.toFloat()) { for (fresh in landed.words.fresh) ink(layout, fresh, now) }
    }
