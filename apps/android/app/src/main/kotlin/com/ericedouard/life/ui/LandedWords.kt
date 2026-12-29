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
import kotlinx.coroutines.launch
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
    class Landing(val range: TextRange, val text: String)

    /** The words at `range` of the field's whole `text`. */
    fun land(range: TextRange, text: String, fades: Boolean) {
        words.landed(range.min, if (fades) range.max else range.min, now)
        landed = Landing(range, text)
    }

    val isFading get() = landed != null && words.isMoving(now)

    /** Every word shows. */
    fun end() {
        landed = null
    }

    companion object {
        /** Where a field showing `viewport` of its text rests with the line from `top` to `bottom` in sight, moved no more than that needs. */
        fun rest(at: Int, viewport: Int, top: Int, bottom: Int) = if (top < at) top else maxOf(at, bottom - viewport)
    }
}

/** For the field that now holds `text`. */
@Composable
internal fun rememberLandedWords(text: String): LandedWords {
    val landed = remember { LandedWords() }
    val still = isReducedMotion
    // He wrote since: nothing of his waits for a fade or is scrolled away.
    val stands = landed.landed?.text == text
    LaunchedEffect(landed.landed, stands) {
        val here = landed.landed ?: return@LaunchedEffect
        if (!stands) return@LaunchedEffect landed.end()
        // The field has its new words and its height. The words stay out of sight until then: their clock has not moved.
        withFrameNanos { }
        val at = withFrameNanos { it }
        val layout = landed.layout() ?: return@LaunchedEffect landed.end()
        val end = here.range.max.coerceAtMost(layout.layoutInput.text.length)
        val line = layout.getLineForOffset(end)
        val rest = LandedWords.rest(
            landed.scroll.value, landed.scroll.viewportSize, layout.getLineTop(line).toInt(), layout.getLineBottom(line).toInt() + 1,
        )
        if (!still) {
            // The fade never spends its time on words out of sight.
            val shown = layout.getLineStart(layout.getLineForVerticalPosition(rest + 1f))
            landed.words.landed(maxOf(here.range.min, shown), end, at)
            landed.now = at
        }
        // A short way glides; a longer one is a jump, for gliding would rush words past him.
        val glides = !still && abs(rest - landed.scroll.value) < landed.scroll.viewportSize
        launch { if (glides) landed.scroll.animateScrollTo(rest) else landed.scroll.scrollTo(rest) }
        while (landed.isFading) withFrameNanos { landed.now = it }
    }
    return landed
}

/** On the field `landed` is of, which gives it its `scroll` and its layout. A frame of the fade only draws. */
internal fun Modifier.shows(landed: LandedWords): Modifier = this
    .graphicsLayer {
        compositingStrategy = if (landed.isFading) CompositingStrategy.Offscreen else CompositingStrategy.Auto
    }
    .drawWithContent {
        drawContent()
        if (!landed.isFading) return@drawWithContent
        val layout = landed.layout() ?: return@drawWithContent
        translate(top = -landed.scroll.value.toFloat()) { for (fresh in landed.words.fresh) ink(layout, fresh, landed.now) }
    }
