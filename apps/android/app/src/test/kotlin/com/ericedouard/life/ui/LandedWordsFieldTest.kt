package com.ericedouard.life.ui

import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Dictated words landing in a real field, its lines measured as on a phone. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
class LandedWordsFieldTest {
    @get:Rule val rule = createComposeRule()

    private val draft = TextFieldState()
    private lateinit var landed: LandedWords

    /** Draws each frame: Robolectric's looper hands state changes and layout on only when idled. */
    private fun frames(count: Int) = repeat(count) {
        rule.waitForIdle()
        rule.mainClock.advanceTimeByFrame()
    }

    private fun land(words: String) {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            landed = rememberLandedWords(draft.text.toString())
            BasicTextField(
                draft, Modifier.width(200.dp).shows(landed), lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 4),
                onTextLayout = { landed.layout = it }, scrollState = landed.scroll,
            )
        }
        frames(2)
        rule.runOnUiThread {
            draft.setTextAndPlaceCursorAtEnd(words)
            landed.land(TextRange(0, words.length), words, fades = true)
        }
        assertTrue("out of sight before the first frame", landed.isFading)
    }

    @Test fun aLongDictationFadesInTheLinesThatShowAndEndsOnItsLastWords() {
        val long = (1..60).joinToString(" ") { "Sentence $it goes on a little." }
        land(long)
        frames(8)
        assertTrue(landed.isFading)
        val from = landed.words.fresh.single().from
        val seen = "from $from of ${long.length}, ${landed.layout()?.lineCount} lines, at ${landed.scroll.value} of ${landed.scroll.maxValue}"
        assertTrue("no time goes to words out of sight: $seen", from > long.length / 2)
        assertTrue(landed.scroll.maxValue > 0)
        frames(90)
        assertEquals(landed.scroll.maxValue.toDouble(), landed.scroll.value.toDouble(), 2.0)
        assertFalse(landed.isFading)
    }

    @Test fun wordsHeWritesMidFadeShowAtOnce() {
        land("Heard words")
        frames(8)
        assertTrue(landed.isFading)
        rule.runOnUiThread { draft.setTextAndPlaceCursorAtEnd("Other words") }
        frames(4)
        assertNull(landed.landed)
        assertFalse(landed.isFading)
    }

    @Test fun aFieldThatHoldsItsWordsElsewhereFadesOnlyTheNewOnesAndEndsOnThem() {
        val before = (1..20).joinToString(" ") { "Old sentence $it goes on a little." }
        val after = "$before And these are new."
        var words by mutableStateOf(before)
        rule.mainClock.autoAdvance = false
        rule.setContent {
            landed = rememberLandedWords(words)
            LandingTextField(words, { words = it }, landed, Modifier.width(200.dp), maxLines = 4)
        }
        frames(3)
        rule.runOnUiThread {
            words = after
            landed.land(TextRange(before.length, after.length), after, fades = true)
        }
        frames(4)
        assertTrue(landed.isFading)
        assertTrue("no word of before fades", landed.words.fresh.all { it.from >= before.length })
        frames(120)
        assertFalse(landed.isFading)
        assertTrue(landed.scroll.maxValue > 0)
        assertEquals(landed.scroll.maxValue.toFloat(), landed.scroll.value.toFloat(), 2f)
    }

    @Test fun aOneLineFieldGoesAlongToTheEndOfTheNewWords() {
        val before = "the restaurant near the station"
        val after = "$before where we had lunch with the neighbours last spring"
        draft.setTextAndPlaceCursorAtEnd(before)
        rule.mainClock.autoAdvance = false
        rule.setContent {
            landed = rememberLandedWords(draft.text.toString(), isOneLine = true)
            BasicTextField(
                draft, Modifier.width(120.dp).shows(landed), lineLimits = TextFieldLineLimits.SingleLine,
                onTextLayout = { landed.layout = it }, scrollState = landed.scroll,
            )
        }
        frames(3)
        rule.runOnUiThread {
            draft.setTextAndPlaceCursorAtEnd(after)
            landed.land(TextRange(before.length, after.length), after, fades = true)
        }
        frames(4)
        assertTrue(landed.isFading)
        assertTrue("no word of before fades", landed.words.fresh.all { it.from >= before.length })
        frames(120)
        assertFalse(landed.isFading)
        assertTrue(landed.scroll.maxValue > 0)
        assertEquals(landed.scroll.maxValue.toFloat(), landed.scroll.value.toFloat(), 3f)
    }
}
