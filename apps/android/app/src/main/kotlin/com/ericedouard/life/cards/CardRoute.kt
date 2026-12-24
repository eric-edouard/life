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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.AnswerParts
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.people.NetworkIdentityRow
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** One card, whole, with its answers; follows any replacing card (`replacedBy`), asked about in its own field. */
data class CardPage(val ref: String) : Page {
    @Composable override fun Content(app: App) {
        val page = app.thread.page
        val activeRef = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
        val ask = page?.card(activeRef)
        val gone by app.discards.gone.collectAsStateWithLifecycle()
        val answersOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        val states by app.store.answers.states.collectAsStateWithLifecycle()
        val isOutOfReach = app.thread.outOfReachSince != null || answersOutOfReach
        val isDiscarded = ask?.isDiscarded(gone) == true
        val failureReason = app.thread.problem.takeIf { page == null && !isOutOfReach }
        val phase = cardLoadPhase(ask, isOutOfReach, isDiscarded, hasLoadedThread = page != null, failureReason = failureReason)
        // Held at page level so a thread refresh settling the card (and Answers.saw clearing state/given) never cancels auto-return.
        var submittedLocally by remember(activeRef) { mutableStateOf(false) }
        var lastSubmittedCard by remember(activeRef) { mutableStateOf<RequestForOwner?>(null) }
        var confirmedTick by remember(activeRef) { mutableStateOf<String?>(null) }
        val autoReturnTick = pageAutoReturnTick(
            submittedLocally = submittedLocally,
            state = states[activeRef],
            given = app.store.answers.answerGiven(activeRef),
            card = ask?.card ?: ask?.asked ?: lastSubmittedCard,
            latchedTick = confirmedTick,
        )
        if (confirmedTick == null && autoReturnTick != null) confirmedTick = autoReturnTick
        LaunchedEffect(confirmedTick) {
            if (confirmedTick != null) {
                delay(CARD_AUTO_RETURN_MILLIS)
                app.pages.back()
            }
        }
        // Auto-retry when Life comes back after an out-of-reach card load.
        var wasOutOfReach by remember { mutableStateOf(isOutOfReach) }
        LaunchedEffect(isOutOfReach, phase) {
            if (wasOutOfReach && !isOutOfReach && ask == null) app.refresh()
            wasOutOfReach = isOutOfReach
        }
        PageFrame(app, "From Life", field = { AskField(
            app, AskedFrom(open = activeRef, title = ask?.title?.take(500)),
            prompt = if (ask?.card?.draft != null) "Ask Life to change this draft…" else "Ask Life about this…",
        )
    }) { padding ->
            ScrollingColumn(padding) {
                when (phase) {
                    CardLoadPhase.Loading -> QuietNote("Reading…")
                    CardLoadPhase.DraftDiscarded -> QuietNote("Draft discarded")
                    CardLoadPhase.AlreadyHandled -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (autoReturnTick != null) {
                            QuietNote(autoReturnTick)
                        } else {
                            QuietNote("Already handled")
                            ask?.let {
                                val summary = closedLine(it, states[activeRef], app.store.answers.answerGiven(activeRef), hisClock())
                                QuietNote(summary.words)
                            }
                        }
                    }
                    CardLoadPhase.OutOfReach -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        QuietNote("Your computer isn’t answering right now.")
                        Pill("Try again", primary = false) { app.refresh() }
                    }
                    is CardLoadPhase.Failed -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        QuietNote(phase.reason)
                        Pill("Try again", primary = false) { app.refresh() }
                    }
                    CardLoadPhase.NotFound -> Evidence(app, activeRef)
                    is CardLoadPhase.Ask -> {
                        val shown = ask ?: return@ScrollingColumn
                        val haptics = LocalHapticFeedback.current
                        LaunchedEffect(activeRef) {
                            // As his answer moves on, never for where it already stood when he opened the card.
                            app.store.answers.states.map { it[activeRef]?.let { state -> state.isRunning to (state is ActionState.Failed) } }
                                .distinctUntilChanged().drop(1).collect { stands ->
                                    val (isRunning, hasFailed) = stands ?: return@collect
                                    if (isRunning) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                                    else if (hasFailed) haptics.performHapticFeedback(HapticFeedbackType.Reject)
                                }
                        }
                        shown.card?.networkIdentity?.let { NetworkIdentityRow(app, it) }
                        RequestCard(
                            shown, app.store.answers, cardNow = { app.thread.page.cardToAnswer(activeRef) },
                            check = { app.check(activeRef) },
                            discard = { option -> shown.card?.let { app.discard(option, it) } },
                            signIns = app.store.signIns, refresh = app::refresh,
                            onSkip = { app.pages.back() },
                            onSubmitted = {
                                lastSubmittedCard = shown.card
                                submittedLocally = true
                            },
                            contextContent = { context -> AnswerParts(app, AnswerPart.of(context), say = null) },
                            visualContent = { visual -> AnswerParts(app, listOf(AnswerPart.Block(visual)), say = null) },
                        )
                    }
                }
            }
        }
    }
}

private const val CARD_AUTO_RETURN_MILLIS = 1_200L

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
