package com.ericedouard.life.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.people.NetworkIdentityRow
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** One card, whole, with its answers; asked about in its own field. A card the thread no longer holds is read in Life's words. */
data class CardPage(val ref: String) : Page {
    @Composable override fun Content(app: App) {
        val ask = app.thread.page?.card(ref)
        PageFrame(app, "From Life", field = { AskField(
            app, AskedFrom(open = ref, title = ask?.title?.take(500)),
            prompt = if (ask?.card?.draft != null) "Ask Life to change this draft…" else "Ask Life about this…",
        )
    }) { padding ->
            ScrollingColumn(padding) {
                if (ask == null) {
                    Evidence(app, ref)
                    return@ScrollingColumn
                }
                val gone by app.discards.gone.collectAsStateWithLifecycle()
                if (ask.isDiscarded(gone)) {
                    QuietNote("Draft discarded")
                    return@ScrollingColumn
                }
                val haptics = LocalHapticFeedback.current
                LaunchedEffect(ref) {
                    // As his answer moves on, never for where it already stood when he opened the card.
                    app.store.answers.states.map { it[ref]?.let { state -> state.isRunning to (state is ActionState.Failed) } }
                        .distinctUntilChanged().drop(1).collect { stands ->
                            val (isRunning, hasFailed) = stands ?: return@collect
                            if (isRunning) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                            else if (hasFailed) haptics.performHapticFeedback(HapticFeedbackType.Reject)
                        }
                }
                ask.card?.networkIdentity?.let { NetworkIdentityRow(app, it) }
                RequestCard(
                    ask, app.store.answers, cardNow = { app.thread.page.cardToAnswer(ref) }, check = { app.check(ref) },
                    discard = { option -> ask.card?.let { app.discard(option, it) } },
                    signIns = app.store.signIns, refresh = app::refresh,
                )
            }
        }
    }
}

/** A card in a list: its title, what it asks or what became of it. A tap opens it whole: nothing is answered from here. */
@Composable
fun CardRow(ask: RequestThreadItem, answers: Answers, isDiscarded: Boolean = false, onClick: () -> Unit) {
    val brand = Brand.current
    val states by answers.states.collectAsStateWithLifecycle()
    val unsure by answers.unsureSends.collectAsStateWithLifecycle()
    val queued by answers.queued.collectAsStateWithLifecycle()
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card).clickable(onClickLabel = "Open", onClick = onClick)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(ask.title ?: ask.question ?: ask.ref, style = heading(brand.ink))
        rowLine(ask, states[ask.ref], answers.answerGiven(ask.ref), queued.any { it.request.ref == ask.ref }, unsure, hisClock(), isDiscarded)?.let {
            BasicText(it.words, style = small(if (it.isProblem) brand.flag else brand.muted), maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** An open card's row says how his answer goes, else what the card asks; a closed one, what became of it. */
internal fun rowLine(
    ask: RequestThreadItem, state: ActionState?, given: AnswerRequest?, isQueued: Boolean, unsureSends: Map<String, UnsureSend>, clock: HisClock,
    isDiscarded: Boolean = false,
): CardLine? = when {
    isDiscarded -> CardLine("Draft discarded")
    !ask.isAnswerable -> closedLine(ask, state, given, clock)
    isQueued -> CardLine("Goes when your computer is back.")
    else -> openLine(state, given, ask.card, unsureSends, clock) ?: ask.question?.takeIf { ask.title != null && it != ask.title }?.let { CardLine(it) }
}
