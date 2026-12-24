package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.chatColours
import com.ericedouard.life.ui.small

/**
 * Full-screen review before sending in a chat's language (`TranslationReview.swift`).
 * Shows: his words → what goes in their language → what it says back in his → verdict.
 * Send stays off until every bubble is translated (`review.isReady && review.failure == null`).
 */
@Composable
internal fun TranslationReviewOverlay(
    review: TranslationReview,
    onEdit: () -> Unit,
    onConfirm: () -> Unit,
    onRetry: () -> Unit,
) {
    val brand = Brand.current
    val colours = chatColours(review.channel.orEmpty())
    Dialog(
        onDismissRequest = onEdit,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .widthIn(max = 520.dp)
                .padding(horizontal = 20.dp, vertical = 24.dp)
                .background(brand.page, RoundedCornerShape(24.dp))
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                for (bubble in review.bubbles) {
                    val going = bubble.outgoing(isTranslated = true)
                    Column(
                        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        BasicText(bubble.words, style = body(brand.ink).copy(textAlign = TextAlign.Center))
                        BasicText("↓ ${review.theirs}", style = small(brand.muted))
                        Box(
                            Modifier
                                .alpha(if (going == null) 0.55f else 1f)
                                .background(colours.sent, RoundedCornerShape(18.dp))
                                .padding(horizontal = 14.dp, vertical = 9.dp),
                        ) {
                            BasicText(
                                going?.text ?: if (review.failure == null) "Translating…" else bubble.words,
                                style = body(colours.text),
                            )
                        }
                        BasicText("↓ Back in ${review.his}", style = small(brand.muted))
                        if (going != null) {
                            BasicText(
                                bubble.backTranslation ?: bubble.words,
                                style = body(brand.ink).copy(textAlign = TextAlign.Center),
                            )
                            val differs = bubble.differs
                            if (differs != null) {
                                BasicText(differs, style = small(brand.flag).copy(textAlign = TextAlign.Center))
                            } else {
                                BasicText("✓ Says the same", style = small(brand.ok))
                            }
                        }
                    }
                }
                review.failure?.let { why ->
                    Column(
                        Modifier.semantics(mergeDescendants = true) {},
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        BasicText("Not translated", style = body(brand.ink))
                        BasicText(why, style = small(brand.muted).copy(textAlign = TextAlign.Center))
                    }
                }
            }

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(1f)) {
                    Pill("Edit", primary = false, modifier = Modifier.fillMaxWidth(), onClick = onEdit)
                }
                Box(Modifier.weight(1f)) {
                    if (review.failure == null) {
                        val ready = review.isReady
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .alpha(if (ready) 1f else 0.45f)
                                .semantics { contentDescription = if (ready) "Send" else "Send, waiting for translation" },
                        ) {
                            Pill("Send", primary = true, modifier = Modifier.fillMaxWidth()) {
                                if (ready) onConfirm()
                            }
                        }
                    } else {
                        Pill("Try again", primary = true, modifier = Modifier.fillMaxWidth(), onClick = onRetry)
                    }
                }
            }
        }
    }
}
