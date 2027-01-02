package com.ericedouard.life.cards

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.delay

/** A draft his own message would remove, or not. */
@Composable
internal fun FadedDraft(isFaded: Boolean, content: @Composable () -> Unit) {
    val alpha by animateFloatAsState(if (isFaded) 0.45f else 1f, if (isReducedMotion) snap() else tween(180), label = "fadedDraft")
    Column(Modifier.fillMaxWidth().alpha(alpha), horizontalAlignment = Alignment.End) { content() }
}

/** What a draft's row says in place of its buttons. */
sealed interface DraftAside {
    val words: String

    data object RemovedByYours : DraftAside { override val words = "Sending yours removes this draft" }
    /** His message is on its way. */
    data object Replaced : DraftAside { override val words = "Your message takes its place" }
    /** The card ended with it while he looks (`ThreadModel.replacedInView`). */
    data class Ended(override val words: String, val isSent: Boolean) : DraftAside
}

/** One aside cross-fades into the next where it stands. */
@Composable
internal fun AsideLine(aside: DraftAside, modifier: Modifier = Modifier, textAlign: TextAlign = TextAlign.End) {
    val brand = Brand.current
    Crossfade(aside, modifier, if (isReducedMotion) snap() else tween(180), label = "draftAside") { said ->
        Row(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            if (said is DraftAside.Ended) Icon(
                painterResource(if (said.isSent) R.drawable.ic_tick else R.drawable.ic_clock), contentDescription = null,
                modifier = Modifier.size(12.dp), tint = if (said.isSent) brand.ok else brand.muted,
            )
            BasicText(said.words, style = small(brand.muted).copy(textAlign = textAlign))
        }
    }
}

/** `at` while it is still ahead, dropped on the screen the moment it passes. */
@Composable
internal fun aheadOrNull(at: Instant?): Instant? {
    var isPast by remember(at) { mutableStateOf(at != null && at <= Instant.now()) }
    LaunchedEffect(at) {
        if (at == null || isPast) return@LaunchedEffect
        delay(Duration.between(Instant.now(), at).toMillis().coerceAtLeast(0))
        isPast = true
    }
    return at?.takeUnless { isPast }
}
