package com.ericedouard.life.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp

/** Action verb pill for collapsed or non-inline requests in the thread (`2026-12-25-thread-requests-vs-inline`, Variant A). */
enum class RequestVerb(val label: String) {
    START("Start"),
    CHOOSE("Choose"),
    REVIEW("Review"),
    ANSWER("Answer"),
    CHECK("Check"),
}

/** Action verb pill drawn inside a collapsed or non-inline thread request row (`2026-12-25-thread-requests-vs-inline`, Variant A). */
@Composable
internal fun ThreadRequestVerbPill(
    verb: RequestVerb,
    isPrimary: Boolean = false,
) {
    val brand = Brand.current
    val fill = if (isPrimary) brand.ink else brand.tint
    val textColor = if (isPrimary) brand.page else brand.ink
    Box(
        modifier = Modifier
            .defaultMinSize(minWidth = 64.dp, minHeight = 32.dp)
            .clip(CircleShape)
            .background(fill)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            text = verb.label,
            style = small(textColor),
            maxLines = 1,
        )
    }
}
