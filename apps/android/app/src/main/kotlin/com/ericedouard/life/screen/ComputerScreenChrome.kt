package com.ericedouard.life.screen

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand

/** Translucent floating surface over the live computer screen (`0.72` fill, no hard border). */
@Composable
internal fun Modifier.overScreen(shape: Shape = RoundedCornerShape(50)): Modifier =
    clip(shape).background(Brand.current.card.copy(alpha = OVER_SCREEN_ALPHA))

internal enum class ScrimEdge { Top, Bottom }

/** Subtle eased edge gradient in `brand.page` so floating controls stay legible without blocking touches. */
@Composable
internal fun ComputerScreenScrim(edge: ScrimEdge, height: Dp, modifier: Modifier = Modifier) {
    val page = Brand.current.page
    val colors = listOf(
        page.copy(alpha = 0.60f),
        page.copy(alpha = 0.51f),
        page.copy(alpha = 0.30f),
        page.copy(alpha = 0.09f),
        page.copy(alpha = 0.00f),
    )
    val brush = Brush.verticalGradient(if (edge == ScrimEdge.Top) colors else colors.reversed())
    Box(
        modifier
            .fillMaxWidth()
            .height(height.coerceAtLeast(0.dp))
            .background(brush),
    )
}

/** Shared choreography timings and tap-guard rules for the Computer Screen confirmation outcome. */
object ComputerScreenOutcomeTiming {
    const val LEAVE_DELAY_MILLIS = 200L
    const val TAP_UNLOCK_AFTER_MILLIS = 920L
    const val TAP_UNLOCK_FROM_PRESENTED_MILLIS = 720L
    const val PLAIN_HOLD_MILLIS = 2_000L
    const val REASON_HOLD_MILLIS = 2_800L
    const val SCREEN_READER_HOLD_MILLIS = 4_000L

    fun holdMillis(hasReason: Boolean, isScreenReaderRunning: Boolean): Long = when {
        isScreenReaderRunning -> SCREEN_READER_HOLD_MILLIS
        hasReason -> REASON_HOLD_MILLIS
        else -> PLAIN_HOLD_MILLIS
    }

    fun allowsTap(elapsedMillis: Long): Boolean = elapsedMillis >= TAP_UNLOCK_AFTER_MILLIS
}

/** Ensures tap-early, Back, and auto-dismiss together close the page at most once. */
class ComputerScreenCloseGate {
    var isClosed: Boolean = false
        private set

    fun take(): Boolean {
        if (isClosed) return false
        isClosed = true
        return true
    }
}

internal const val OVER_SCREEN_ALPHA = 0.72f
internal val SCRIM_EXTRA_DP = 24.dp
internal const val MAX_SCRIM_FRACTION = 0.30f
