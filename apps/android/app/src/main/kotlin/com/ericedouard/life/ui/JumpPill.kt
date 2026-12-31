package com.ericedouard.life.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R

/**
 * What floats over a chat's foot, Life's thread and Messaging alike (`NewMessagesPill.swift`): its words and which way
 * it goes, or with no words the arrow down alone. The composer's own fill, words or not (the owner, 31 Dec 2026).
 */
@Composable
fun JumpPill(words: String?, hint: String, isUp: Boolean = false, hasArrow: Boolean = true, onClick: () -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier
            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .clip(CircleShape)
            .background(brand.card)
            .clickable(role = Role.Button) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onClick()
            }
            .padding(horizontal = if (words == null) 0.dp else 16.dp, vertical = if (words == null) 0.dp else 10.dp)
            .semantics { contentDescription = words?.let { "$it. $hint" } ?: "Scroll to bottom" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    ) {
        if (words != null) BasicText(words, style = small(brand.ink))
        if (hasArrow) {
            Icon(
                painterResource(if (isUp) R.drawable.ic_arrow_up else R.drawable.ic_arrow_down),
                contentDescription = null,
                Modifier.size(if (words == null) 18.dp else 16.dp),
                tint = brand.ink,
            )
        }
    }
}

/** What the pill says of [count] messages he hasn't seen, in Life's thread and in a chat. */
fun newMessagesWords(count: Int): String = if (count == 1) "1 new message" else "$count new messages"

/** More than a screen above the newest words, and until well under one again: at the edge the arrow never flickers. */
fun isFarUp(wasFarUp: Boolean, belowPx: Int, screenPx: Int): Boolean =
    screenPx > 0 && belowPx > screenPx * (if (wasFarUp) 0.75f else 1f)

/** The rows of a list as tall as they were drawn, for how much of it is under what he sees. */
class RowHeights {
    private val drawn = mutableMapOf<Any, Int>()

    fun note(rows: List<Pair<Any, Int>>) = drawn.putAll(rows)

    /** The height of the [count] rows under him, by [keyAt]; one never drawn counts as the usual row. */
    fun below(count: Int, keyAt: (Int) -> Any?): Int {
        val usual = if (drawn.isEmpty()) 0 else drawn.values.sum() / drawn.size
        return (0 until count).sumOf { index -> keyAt(index)?.let(drawn::get) ?: usual }
    }
}

/** [isFarUp] as he scrolls; [below] is how much of the list is under what he sees. */
@Composable
fun rememberIsFarUp(list: LazyListState, below: LazyListLayoutInfo.() -> Int): Boolean {
    var isFar by remember(list) { mutableStateOf(false) }
    LaunchedEffect(list) {
        snapshotFlow { list.layoutInfo.run { below() to viewportEndOffset - afterContentPadding } }
            .collect { (belowPx, screenPx) -> isFar = isFarUp(isFar, belowPx, screenPx) }
    }
    return isFar
}
