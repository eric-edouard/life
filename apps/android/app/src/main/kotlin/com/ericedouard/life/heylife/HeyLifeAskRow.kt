package com.ericedouard.life.heylife

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small

/**
 * Calm borderless Thread banner for an active spoken "Hey Life" ask (`Listening`, live words, `Transcribing`,
 * `Answering`, `#5380` `Stop` on accepted/sent turns, `×` cancel on unsent wakes, and `#5494` refusal lines).
 */
@Composable
fun HeyLifeAskRow(
    state: HeyLifeState,
    stopState: HeyLifeStopState?,
    onCancel: () -> Unit,
    onStop: (askId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val phase = state.phase
    if (!state.showsBanner) return
    val brand = Brand.current
    val label = when (phase) {
        HeyLifeState.Phase.Listening -> "Listening…"
        HeyLifeState.Phase.Transcribing -> if (state.sent != null) "Sending…" else state.waitingOn?.title ?: "Writing it down…"
        is HeyLifeState.Phase.Answering -> phase.step?.takeIf { it.isNotBlank() } ?: "Answering…"
        is HeyLifeState.Phase.EntryEnded -> phase.line
        is HeyLifeState.Phase.Ended -> when (phase.reason) {
            HeyLifeEnd.TranscriptionOff -> "Transcription is off."
            HeyLifeEnd.NoNews -> "No answer came back."
            else -> return
        }
        is HeyLifeState.Phase.Answered -> return
    }
    val shownWords = state.sent ?: state.words
    val isStoppable = phase is HeyLifeState.Phase.Answering || (state.sent != null && !state.isFinal)
    val isStopping = stopState is HeyLifeStopState.Stopping
    val stopError = (stopState as? HeyLifeStopState.Failed)?.why
    val isError = phase is HeyLifeState.Phase.Ended || (phase is HeyLifeState.Phase.EntryEnded && phase.line.isNotBlank())

    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .padding(horizontal = 14.dp, vertical = 10.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (phase == HeyLifeState.Phase.Listening) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(brand.ink))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    label,
                    style = small(if (isError) brand.flag else brand.muted),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!shownWords.isNullOrBlank() && phase !is HeyLifeState.Phase.EntryEnded && phase !is HeyLifeState.Phase.Ended) {
                    BasicText(
                        shownWords,
                        style = body(brand.ink),
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (stopError != null) {
                    BasicText(stopError, style = small(brand.flag))
                }
            }
            when {
                isStoppable -> Pill(if (isStopping) "Stopping…" else "Stop", primary = false) {
                    if (!isStopping) onStop(state.id)
                }
                state.canCancel -> IconButton(
                    onClick = onCancel,
                    modifier = Modifier.size(48.dp).semantics { contentDescription = "Cancel Hey Life" },
                ) {
                    Icon(
                        painterResource(R.drawable.ic_close),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = brand.muted,
                    )
                }
            }
        }
    }
}
