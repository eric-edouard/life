package com.ericedouard.life.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small

/**
 * How fast a voice clip or recorded conversation plays (1×, 1.5×, 2×), ported from `SpeedPill.swift`.
 * Remembered on the phone under `playback.clipSpeed`.
 */
object SpeedPill {
    const val KEY = "playback.clipSpeed"
    val SPEEDS = listOf(1f, 1.5f, 2f)

    fun normalized(speed: Float): Float = SPEEDS.firstOrNull { it == speed } ?: SPEEDS.first()

    fun next(current: Float): Float = SPEEDS.firstOrNull { it > current } ?: SPEEDS.first()

    fun label(speed: Float): String = if (speed == 1.5f) "1.5" else speed.toInt().toString()
}

@Composable
fun SpeedPillButton(
    speed: Float,
    ink: Color = Brand.current.ink,
    onChanged: (Float) -> Unit,
) {
    val shown = SpeedPill.label(SpeedPill.normalized(speed))
    Box(
        Modifier
            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button) { onChanged(SpeedPill.next(speed)) }
            .semantics { contentDescription = "Speed $shown times" },
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            "${shown}×",
            Modifier
                .background(ink.copy(alpha = 0.08f), CircleShape)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            style = small(ink).copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
        )
    }
}
