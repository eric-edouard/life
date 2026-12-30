package com.ericedouard.life.ui

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Words a dictation just put in a field (the iPhone's `LandedWords`): they fade in where they stand, every other word is left alone,
 * and the field scrolls to their end. */
@Stable
internal class LandedWords(private val isOneLine: Boolean = false) {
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

    /** Where the field rests with `end` in sight: down its lines, or along its one line. */
    fun rest(layout: TextLayoutResult, end: Int): Int {
        val (from, to) = if (isOneLine) {
            layout.getCursorRect(end).let { it.left to it.right }
        } else {
            layout.getLineForOffset(end).let { layout.getLineTop(it) to layout.getLineBottom(it) }
        }
        return rest(scroll.value, scroll.viewportSize, from.toInt(), to.toInt() + 1)
    }

    /** The first word that shows once the field stands at `rest`. */
    fun firstShown(layout: TextLayoutResult, rest: Int) =
        if (isOneLine) layout.getOffsetForPosition(Offset(rest.toFloat(), 0f)) else layout.getLineStart(layout.getLineForVerticalPosition(rest + 1f))

    /** How far its text is moved by its scroll. */
    val moved get() = scroll.value.toFloat().let { if (isOneLine) Offset(-it, 0f) else Offset(0f, -it) }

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
internal fun rememberLandedWords(text: String, isOneLine: Boolean = false): LandedWords {
    val landed = remember(isOneLine) { LandedWords(isOneLine) }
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
        val rest = landed.rest(layout, end)
        if (!still) {
            // The fade never spends its time on words out of sight.
            landed.words.landed(maxOf(here.range.min, landed.firstShown(layout, rest)), end, at)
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
        translate(landed.moved.x, landed.moved.y) { for (fresh in landed.words.fresh) ink(layout, fresh, landed.now) }
    }

/**
 * A field whose words its caller holds, `landed` among them. Words he did not type (dictated, a draft) leave the caret after
 * them. It scrolls here past `maxLines`: `BasicTextField` keeps its own scroll to itself. `fieldModifier` is the field's own (its focus).
 */
@Composable
internal fun LandingTextField(
    text: String,
    onTextChange: (String) -> Unit,
    landed: LandedWords,
    modifier: Modifier = Modifier,
    fieldModifier: Modifier = Modifier,
    maxLines: Int = 8,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    val ink = Brand.current.ink
    val style = body(ink)
    var field by remember { mutableStateOf(TextFieldValue()) }
    val shown = field.takeIf { it.text == text } ?: TextFieldValue(text, TextRange(text.length))
    // Kept, so the same words coming back later never bring an old caret with them.
    SideEffect { if (field.text != text) field = shown }
    val line = with(LocalDensity.current) { style.lineHeight.toDp() }
    Box(modifier.heightIn(max = line * maxLines).shows(landed).verticalScroll(landed.scroll)) {
        BasicTextField(
            value = shown,
            onValueChange = { changed ->
                field = changed
                // Else the caret alone moved.
                if (changed.text != text) onTextChange(changed.text)
            },
            modifier = fieldModifier.fillMaxWidth(),
            textStyle = style,
            cursorBrush = SolidColor(ink),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            onTextLayout = { layout -> landed.layout = { layout } },
        )
    }
}
