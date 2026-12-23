package com.ericedouard.life.cards

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftChange
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SendTap
import com.ericedouard.life.answers.answer
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.change
import com.ericedouard.life.answers.isHandOver
import com.ericedouard.life.answers.isPayment
import com.ericedouard.life.answers.isSentInPart
import com.ericedouard.life.answers.whyNotSend
import com.ericedouard.life.signin.SignInForm
import com.ericedouard.life.signin.SiteSignIns
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.ZoneId

/**
 * A card Life asks him: its title, why, the draft exactly as it would go (in its dashed outline), and its one-tap
 * answers, the recommended one full width; a sign-in opens its form here. Answers that take more (a person, his words)
 * stay on the iPhone and the Mac. `check` asks Life what became of an answer that may have gone; `cardNow` is
 * `Answers.answer`'s; `discard` takes a draft away with its Undo.
 */
@Composable
fun RequestCard(
    ask: RequestThreadItem, answers: Answers, cardNow: () -> RequestForOwner?, check: () -> Unit, discard: (Option) -> Unit,
    signIns: SiteSignIns, refresh: () -> Unit,
) {
    val brand = Brand.current
    val card = ask.card
    val states by answers.states.collectAsStateWithLifecycle()
    val queued by answers.queued.collectAsStateWithLifecycle()
    val saving by answers.savingRefs.collectAsStateWithLifecycle()
    val isOutOfReach by answers.isOutOfReach.collectAsStateWithLifecycle()
    val unsure by answers.unsureSends.collectAsStateWithLifecycle()
    val flows by signIns.flows.collectAsStateWithLifecycle()
    val state = states[ask.ref]
    val given = answers.answerGiven(ask.ref)
    val clock = hisClock()
    val openLink = LocalOpenLink.current
    Column(
        Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(Brand.block)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        BasicText(ask.title ?: ask.question ?: ask.ref, style = heading(brand.ink))
        ask.question?.takeIf { it != ask.title }?.let { BasicText(it, style = body(brand.ink)) }
        ask.context?.let { MarkdownWords(it) }
        // Handing over hands the agent this goal: he sees it before he does.
        card?.goal?.takeIf { card.options.any(card::isHandOver) }?.let { BasicText(it, style = body(brand.ink)) }
        ask.draft?.let { DraftBlock(it, card ?: ask.asked, clock, deliveryOf(ask, state, given, unsure)) }
        if (!ask.isAnswerable || card == null) {
            // Life may ask it again: that is another sign-in.
            LaunchedEffect(flows[ask.ref]) { signIns.left(ask.ref) }
            Line(closedLine(ask, state, given, clock))
            return@Column
        }
        if (queued.any { it.request.ref == ask.ref }) {
            if (ask.ref in saving) return@Column Line(CardLine("Saving…"))
            Line(CardLine("Goes when your computer is back. If anything changed by then, Life shows you again before closing."))
            Pill("Cancel", primary = false) { answers.cancelQueued(ask.ref) }
            return@Column
        }
        val changing = card.changeUnderWay(state, given)
        openLine(state, given, card, unsure, clock)?.takeUnless { changing != null && state?.isRunning == true }?.let { Line(it) }
        if (state?.isRunning != true && card.isUnsure(state, given, unsure)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Check", primary = false, onClick = check)
                card.chatAddress?.let { address -> Pill("Open ${NetworkName.of(card.draft?.channel)}", primary = false) { openLink(address) } }
            }
        }
        if (changing != null) {
            Line(changing)
            if (!isOutOfReach && !(state?.isRunning == true && given?.stopRevise == true)) Pill("Stop", primary = false) { answers.tell(AnswerRequest.stoppingRevision(ask.ref)) }
            return@Column
        }
        if (card.change(null)?.state == DraftChange.State.NOT_CHANGED) Line(CardLine("Not changed"))
        val oneTap = card.oneTapOptions
        val signIn = card.signInHere
        val draft = card.draft?.let { DraftAnswers(card.options, card.askAgainAt, card.isPayment) }
        val options = card.offered(state, given, unsure, isOutOfReach).let { offered -> draft?.inOrder?.filter { it in offered } ?: offered }
        if (card.options.any { it.outgoing } && !card.canSend(DRAWN_DRAFT_FIELDS)) {
            card.whyNotSend(DRAWN_DRAFT_FIELDS)?.let { Line(CardLine(it)) }
        } else if (card.options.size > oneTap.size + if (signIn == null) 0 else 1) {
            Line(CardLine("More answers on your iPhone or Mac"))
        }
        if (isOutOfReach) (oneTap + listOfNotNull(signIn?.first)).firstNotNullOfOrNull { SendTap.outOfReachReason(it, card) }?.let { Line(CardLine(it)) }
        val recommended = card.primaryOption?.takeIf { it in options }
        val tap = { option: Option ->
            if (option.id == draft?.discard?.id && !option.verifiesOwner) discard(option) else card.answer(option)?.let {
                val approval = if (option.outgoing) it.copy(approvedEdit = card.draft?.replacesMessage) else it
                answers.answer(approval, card, DRAWN_DRAFT_FIELDS, cardNow)
            }
            Unit
        }
        fun label(option: Option) = card.buttonLabel(option, state, given)
        signIn?.let { (option, need) ->
            // A card that changed under his form closes it: he sees the new one before he types.
            val flow = flows[ask.ref]?.takeIf { it.isBusy || it.isSignedIn || it.cardVersion == card.cardVersion }
            if (flow != null) SignInForm(ask.ref, need, flow, signIns, isOutOfReach, refresh)
            else if (!isOutOfReach) {
                Pill(option.label, primary = recommended == null, Modifier.fillMaxWidth()) { signIns.open(card) }
            }
        }
        recommended?.let { Pill(label(it), primary = true, Modifier.fillMaxWidth()) { tap(it) } }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            options.filter { it != recommended }.forEach {
                // As wide as its words: what doesn't fit beside the others goes under them, on one line.
                Pill(label(it), primary = false) { tap(it) }
            }
            // Life names when it comes back, or there is no Later.
            draft?.laterEffect(Instant.now(), clock)?.takeIf { !card.isSentInPart(state, given) }?.let { back ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Pill("Later", primary = false) { answers.tell(AnswerRequest.later(ask.ref)) }
                    BasicText(back, Modifier.weight(1f, fill = false), style = small(brand.muted))
                }
            }
        }
        val edits = card.quickEdits(state, given, unsure, isOutOfReach)
        if (edits.isNotEmpty()) {
            Line(CardLine("Ask Life to change it"))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                edits.forEach { words ->
                    Pill(words, primary = false) {
                        answers.answer(AnswerRequest.revising(ask.ref, words, card.cardVersion), card, DRAWN_DRAFT_FIELDS, cardNow)
                    }
                }
            }
        }
    }
}

@Composable
internal fun hisClock() = HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(LocalContext.current))

@Composable
private fun Line(line: CardLine) {
    val brand = Brand.current
    BasicText(line.words, style = small(if (line.isProblem) brand.flag else brand.muted))
}
