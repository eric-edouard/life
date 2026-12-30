package com.ericedouard.life.livevoice

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.NewWords
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.ink
import com.ericedouard.life.ui.isReducedMotion
import kotlin.math.abs
import kotlin.math.exp

/** One run of words in the bar: `id` changes with other words, never as they grow by a few. */
internal data class LiveVoiceRun(val id: Int, val words: String, val color: Color) {
    /** The run after `words` are said: this one grown, or another. So many at once that none in sight stay are another: the old ones
     * fade as the new end comes in. */
    fun then(words: String, color: Color): LiveVoiceRun {
        val isGrown = color == this.color && keptWords(this.words, words) > 0 && words.length - this.words.length < IN_SIGHT
        return if (isGrown) copy(words = words) else LiveVoiceRun(id + 1, words, color)
    }
}

/** How much of `before` stays where it is in `next` (the iPhone's `LiveVoiceWordsView.kept`): 0 when these are other words. A word heard
 * better changes the end of what stands; a new sentence shares a few letters at most. */
internal fun keptWords(before: String, next: String): Int {
    val same = before.commonPrefixWith(next).length
    return if (same > 0 && same * 2 >= before.length) same else 0
}

/**
 * What is said in a live conversation, resting on its last line (the iPhone's `LiveVoiceWords`). Words already there never move or draw
 * again: new ones fade in after them, however many come at once, and only those in sight. Past the height the first lines fade away at the
 * top. Other words (Life's after his) come in as the old ones go.
 */
@Composable
internal fun LiveVoiceWords(words: String, color: Color, modifier: Modifier = Modifier) {
    // A plain holder, not state: noting the run must not draw it again.
    val held = remember { arrayOf(LiveVoiceRun(0, words, color)) }
    val run = held[0].let { if (it.words == words && it.color == color) it else it.then(words, color) }.also { held[0] = it }
    AnimatedContent(
        targetState = run,
        modifier = modifier.animateContentSize(Motion.finiteSpec(tween(GLIDE_MS, easing = AS_WORDS_GLIDE), isReducedMotion), Alignment.BottomStart),
        transitionSpec = { fadeIn(tween(LEAVE_MS, delayMillis = ARRIVES_AFTER_MS)) togetherWith fadeOut(tween(LEAVE_MS)) using null },
        contentAlignment = Alignment.BottomStart,
        contentKey = { it.id },
        label = "liveVoiceWords",
    ) { Run(it) }
}

@Composable
private fun Run(run: LiveVoiceRun) {
    val density = LocalDensity.current
    val still = isReducedMotion
    val maxHeight = if (density.fontScale >= LARGE_TEXT) 140.dp else 88.dp
    val most = with(density) { maxHeight.toPx() }
    val fresh = remember { NewWords() }
    // Words just laid out, out of sight until the next frame says when they start.
    val waiting = remember { arrayOf<NewWords.Fresh?>(null) }
    // What stood here last, and how tall: noted as words are laid out, before anything draws.
    val stood = remember { arrayOf<TextLayoutResult?>(null) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    // Read as it draws alone, so a frame composes and lays out nothing.
    var now by remember { mutableLongStateOf(0L) }
    var below by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(run.words) {
        var last = 0L
        do withFrameNanos {
            // The words that stood here glide up to their place, a new line following from under them.
            if (last > 0) below = (below * exp((last - it) / GLIDE_NANOS)).let { left -> if (abs(left) < 0.5f) 0f else left }
            last = it
            now = it
            waiting[0]?.let { new -> if (new.to - new.from > NewWords.MOST) fresh.landed(new.from, new.to, it) else fresh.grew(new.to, it, new.from) }
            waiting[0] = null
        } while (fresh.isMoving(now) || below != 0f)
    }

    Box(
        Modifier
            .fillMaxWidth()
            .graphicsLayer {
                val isWhole = (layout?.size?.height ?: 0) <= most && !fresh.isMoving(now) && waiting[0] == null
                compositingStrategy = if (isWhole) CompositingStrategy.Auto else CompositingStrategy.Offscreen
            }
            .drawWithContent {
                drawContent()
                val at = now
                val drawn = layout ?: return@drawWithContent
                translate(top = size.height - drawn.size.height + below) {
                    for (words in fresh.fresh) if (words.ends + NewWords.FADE > at) ink(drawn, words, at)
                    waiting[0]?.let { ink(drawn, it, at) }
                }
                if (drawn.size.height > most) {
                    drawRect(Brush.verticalGradient(listOf(Color.Transparent, Color.Black), endY = TOP_FADE.toPx()), blendMode = BlendMode.DstIn)
                }
            }
            .clipToBounds()
            .heightIn(min = 40.dp, max = maxHeight)
            .wrapContentHeight(Alignment.Bottom, unbounded = true),
    ) {
        BasicText(
            text = run.words,
            modifier = Modifier.graphicsLayer { translationY = below }.semantics { liveRegion = LiveRegionMode.Polite },
            style = body(run.color),
            onTextLayout = { next ->
                val before = stood[0]
                stood[0] = next
                layout = next
                if (still) return@BasicText
                val said = next.layoutInput.text.text
                val was = before?.layoutInput?.text?.text.orEmpty()
                if (said != was) {
                    val top = next.size.height - most
                    val inSight = if (top > 0) next.getLineStart(next.getLineForVerticalPosition(top + 1)) else 0
                    val from = maxOf(minOf(keptWords(was, said), waiting[0]?.from ?: said.length), inSight)
                    waiting[0] = NewWords.Fresh(from, said.length, Long.MAX_VALUE - NewWords.SWEEP, Long.MAX_VALUE)
                }
                // Up by a line or two the words glide; a long way they are simply there, fading in: nothing rushes past.
                val grew = (next.size.height - (before?.size?.height ?: next.size.height)).toFloat()
                if (grew != 0f && grew < most) below += grew
            },
        )
    }
}

/** About the letters the bar shows on a phone. */
private const val IN_SIGHT = 120
private val TOP_FADE = 28.dp
private const val GLIDE_MS = 300
private const val GLIDE_NANOS = 60_000_000f

/** The bar grows as the words glide, so the first line is never cut on its way up. */
private val AS_WORDS_GLIDE = Easing { 1 - exp(-it * GLIDE_MS * 1_000_000f / GLIDE_NANOS) }
private const val LEAVE_MS = 200
private const val ARRIVES_AFTER_MS = 120
private const val LARGE_TEXT = 1.5f
