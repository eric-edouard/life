package com.ericedouard.life.screen

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.answers.RequestForOwner.Option.ComputerFocus
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.answer
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay

/** The card his computer's screen is opened for, as it was drawn when he tapped: what he confirms here is that very card. */
data class ComputerScreenLaunch(
    val ref: String,
    val cardVersion: String,
    val title: String,
    /** The answer Done gives; null when the card's answers are more than one plain Done. */
    val doneOptionId: String? = null,
    /** The part of the screen it asks him to look at. */
    val focus: ComputerFocus? = null,
    /** Confirmed label shown on the outcome tick (`done.doneLabel`, defaulting to `"Done"`). */
    val doneLabel: String = "Done",
    /** Action button label (`done.label`, defaulting to `"Done"`). */
    val doneButtonLabel: String = "Done",
    /** What his answer closed, under the tick. */
    val doneWhy: String? = null,
)

/** How the card ended while its screen was open here. */
sealed interface ComputerScreenFinish {
    /** He said so here, and Life took it. */
    data class Done(val label: String = "Done", val why: String? = null) : ComputerScreenFinish
    /** Its asker saw the step clear and took the card back. */
    data class Solved(val why: String?) : ComputerScreenFinish
    /** Answered elsewhere, or another card took its place: nothing here is his doing. */
    data object Elsewhere : ComputerScreenFinish
    data object Expired : ComputerScreenFinish
}

private fun ComputerScreenLaunch.isDone(given: AnswerRequest?): Boolean =
    doneOptionId != null && given?.ref == ref && given.cardVersion == cardVersion && given.options == listOf(doneOptionId)

/** How `launch`'s card ended, by his Done here (`state`, of the `given` answer) and Life's record `ask`; null while it is open. */
fun computerScreenFinish(
    launch: ComputerScreenLaunch, ask: RequestThreadItem?, state: ActionState?, given: AnswerRequest?,
): ComputerScreenFinish? {
    val saidHere = launch.isDone(given)
    if (saidHere && state?.isConfirmed(isSend = false) == true) return ComputerScreenFinish.Done(launch.doneLabel, launch.doneWhy)
    if (ask == null || (ask.isOpen && ask.closed == null)) return null
    // Closed in a shape this app can't read: never told as solved.
    val closed = ask.closed ?: return ComputerScreenFinish.Elsewhere
    val answer = closed.answer
    val withdrawn = closed.withdrawn?.takeIf { it.ownMessage == null }
    return when {
        // A read may bring his own Done before its call ends.
        closed.withdrawn?.ownMessage != null -> ComputerScreenFinish.Elsewhere
        answer != null -> if (saidHere && launch.doneOptionId in answer.options) ComputerScreenFinish.Done(launch.doneLabel, launch.doneWhy) else ComputerScreenFinish.Elsewhere
        withdrawn?.replacedBy != null -> ComputerScreenFinish.Elsewhere
        withdrawn != null -> ComputerScreenFinish.Solved(withdrawn.why?.trim()?.takeIf { it.isNotEmpty() })
        else -> ComputerScreenFinish.Expired
    }
}

/** Why his Done did not go through, and what he may do beside looking at the card. */
data class ComputerScreenProblem(val words: String, val next: Next? = null) {
    enum class Next { Again, Check }
}

fun computerScreenProblem(state: ActionState?): ComputerScreenProblem? = (state as? ActionState.Failed)?.failure?.let {
    ComputerScreenProblem(
        it.line(sends = false),
        when {
            it.canTryAgain -> ComputerScreenProblem.Next.Again
            // It may have gone: only Life's read tells.
            it.mayHaveHappened -> ComputerScreenProblem.Next.Check
            else -> null
        },
    )
}

/** Narrow host callbacks for `ComputerScreenCard` so it never back-imports root `App`. */
internal class ComputerScreenCardHost(
    val answers: Answers,
    val pages: TabbedPages,
    val toasts: Toasts,
    val threadCard: (String) -> RequestThreadItem?,
    val cardToAnswer: (String) -> com.ericedouard.life.answers.RequestForOwner?,
    val checkCard: (String) -> Unit,
    val refresh: () -> Job,
)

/** The card behind his computer's screen while it is open: his Done, and how the card ends. */
internal class ComputerScreenCard(
    private val host: ComputerScreenCardHost, val launch: ComputerScreenLaunch, private val states: State<Map<String, ActionState>>,
) {
    /** Latched: the card's end is told once, whatever a later read says. */
    var finish by mutableStateOf<ComputerScreenFinish?>(null)
    private val closeGate = ComputerScreenCloseGate()

    /** Why a tap here never left. */
    private var refusal by mutableStateOf<ComputerScreenProblem?>(null)
    private var tap: Job? = null

    private val given get() = host.answers.answerGiven(launch.ref)
    private val state get() = states.value[launch.ref]?.takeIf { launch.isDone(given) }

    val isRunning: Boolean get() = state?.isRunning == true
    val problem: ComputerScreenProblem? get() = refusal ?: computerScreenProblem(state)
    val ended: ComputerScreenFinish? get() = computerScreenFinish(launch, host.threadCard(launch.ref), states.value[launch.ref], given)

    /** His Done, through the one door every answer takes, never kept for later: he waits here for Life's word. */
    fun done() {
        if (isRunning || tap?.isActive == true) return
        refusal = null
        val answers = host.answers
        val card = host.cardToAnswer(launch.ref)
        val request = card?.options?.firstOrNull { it.id == launch.doneOptionId }?.let(card::answer)
        if (request == null || card.cardVersion != launch.cardVersion) {
            refusal = ComputerScreenProblem("This request changed. View the card before you answer.")
            return
        }
        tap = answers.answer(request, card, emptySet(), { host.cardToAnswer(launch.ref) }, queueIfOutOfReach = false)
        if (tap == null) {
            refusal = if (answers.isOutOfReach.value) {
                ComputerScreenProblem("Your computer isn’t answering right now. Nothing was sent.", ComputerScreenProblem.Next.Again)
            } else {
                ComputerScreenProblem("That couldn’t be sent from here. View the card to answer.")
            }
        }
    }

    fun check() = host.checkCard(launch.ref)

    /** The whole card, in place of `page`. */
    fun open(page: Page) {
        if (host.pages.top.page != page) return
        host.pages.back()
        host.pages.open(CardPage(launch.ref))
    }

    /** Leaves `page` once (guarded against tap + timeout + Back), and pops the card underneath when finished. */
    fun moveOn(page: Page, finish: ComputerScreenFinish) {
        if (!closeGate.take()) return
        if (finish == ComputerScreenFinish.Expired) {
            host.toasts.post(Toast("Expired", detail = launch.title), about = "computerCard")
        }
        if (host.pages.top.page != page) return
        host.pages.back()
        val under = host.pages.top.page as? CardPage ?: return
        val isOver = finish is ComputerScreenFinish.Done || finish is ComputerScreenFinish.Solved
        val shown = RequestThreadItem.latestRef(under.ref, host.threadCard)
        if (isOver && shown == launch.ref) host.pages.back()
    }
}

/** The card of `launch`, read again every 2 seconds while its screen is in front, so it ends here as it ends anywhere.
 * Not [isFollowed], only his own answer here ends it: the page says by itself how it closed. */
@Composable
internal fun rememberComputerScreenCard(
    host: ComputerScreenCardHost, launch: ComputerScreenLaunch, isFollowed: Boolean = true,
): ComputerScreenCard {
    val states = host.answers.states.collectAsStateWithLifecycle()
    val card = remember(launch, states) { ComputerScreenCard(host, launch, states) }
    val owner = LocalLifecycleOwner.current
    val haptics = LocalHapticFeedback.current

    val ended = card.ended.takeIf { isFollowed || it is ComputerScreenFinish.Done }
    LaunchedEffect(card, ended) { if (card.finish == null) card.finish = ended }
    val isOpen = isFollowed && card.finish == null
    LaunchedEffect(card, isOpen, owner) {
        if (!isOpen) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(READ_EVERY_MILLIS)
                // Only waited for: a read under way ends whole even as he leaves.
                host.refresh().join()
            }
        }
    }
    LaunchedEffect(card.problem) { if (card.problem != null) haptics.performHapticFeedback(HapticFeedbackType.Reject) }
    return card
}

/** What he is here for, in one quiet line, with the whole card a tap away. */
@Composable
internal fun ComputerScreenCardTitle(title: String, modifier: Modifier = Modifier, onCard: () -> Unit) {
    val brand = Brand.current
    Row(
        modifier.overScreen().padding(start = 18.dp, end = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(title, Modifier.weight(1f), style = small(brand.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Box(
            Modifier
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .widthIn(min = MIN_TOUCH_TARGET_DP.dp)
                .clip(RoundedCornerShape(50))
                .clickable(role = Role.Button, onClick = onCard)
                .semantics { contentDescription = "View card" }
                .padding(horizontal = 14.dp),
            contentAlignment = Alignment.Center,
        ) {
            BasicText("Card", style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold))
        }
    }
}

/** The card's one answer; nothing on a card with several, which he gives there. */
@Composable
internal fun ComputerScreenDone(card: ComputerScreenCard, modifier: Modifier = Modifier, isNext: Boolean = true) {
    if (card.launch.doneOptionId == null) return
    Pill(card.launch.doneButtonLabel, primary = isNext, if (isNext) modifier else modifier.overScreen(), onClick = card::done)
}

/** Why Done did not go, word for word: it stays until he tries again or looks at the card. */
@Composable
internal fun ComputerScreenCardProblem(
    problem: ComputerScreenProblem, onAgain: () -> Unit, onCheck: () -> Unit, onViewCard: () -> Unit, modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(
        modifier
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        BasicText(problem.words, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = body(brand.ink))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            when (problem.next) {
                ComputerScreenProblem.Next.Again -> Pill("Retry", primary = false, Modifier.weight(1f), onClick = onAgain)
                ComputerScreenProblem.Next.Check -> Pill("Check", primary = false, Modifier.weight(1f), onClick = onCheck)
                null -> Unit
            }
            Pill("View card", primary = false, Modifier.weight(1f), onClick = onViewCard)
        }
    }
}

/** What the card's title and its Done take of the screen's height at each end, the status bar apart. */
internal val CARD_BAR_ROOM = 68.dp

private const val READ_EVERY_MILLIS = 2_000L
