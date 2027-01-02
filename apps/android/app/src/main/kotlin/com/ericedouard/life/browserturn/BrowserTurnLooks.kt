package com.ericedouard.life.browserturn

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** His computer no longer holds the turn: a connection that dropped says nothing of it. */
internal val LifeError.endsBrowserTurn: Boolean
    get() = !(this is LifeError.Unreachable || this is LifeError.StreamDropped || this is LifeError.TimedOut || this is LifeError.Failed && !hasGone)

/** The room a page has on this screen, kept within what his computer takes. */
internal fun browserTurnViewport(width: Float, height: Float) =
    BrowserTurnViewport(width.coerceIn(280f, 800f).roundToInt(), height.coerceIn(320f, 1600f).roundToInt())

/** What to say once [sent] got this answer, of what never reached the page: [sent] itself, or what he did on a picture
 * since replaced ([left]). [before] stays until his next one does or the page is another ([generation]: the last one's). */
internal fun BrowserTurnAnswer.notLanded(
    sent: BrowserTurnAction?, left: List<BrowserTurnAction>, generation: String?, before: String?,
): String? {
    val now = view?.generation ?: generation
    val refused = sent.takeIf { applied == BrowserTurnAnswer.Applied.Stale || applied == BrowserTurnAnswer.Applied.Missed }
    val lost = listOfNotNull(refused) + left.filter { it.generation != now }
    return lost.firstNotNullOfOrNull { it.notLanded } ?: before.takeIf { sent == null && now == generation }
}

/** A look that only reads, given up once [acts] returns (null), so what he did leaves at once. Never one with an action:
 * his computer may already have carried it out. */
internal suspend fun <T : Any> unlessHeActs(acts: suspend () -> Unit, look: suspend () -> T): T? = coroutineScope {
    val looking = async { look() }
    val givesWay = launch {
        acts()
        looking.cancel()
    }
    try {
        looking.await()
    } catch (_: CancellationException) {
        currentCoroutineContext().ensureActive()
        null
    } finally {
        givesWay.cancel()
    }
}

/** One page he finishes himself, as the phone holds it (Kit's `BrowserTurn.Flow`): pure, every change a new one. */
internal data class BrowserTurnFlow(
    val view: BrowserTurnView? = null,
    /** What he did and his computer hasn't answered yet, the first one on its way, strictly in order. */
    val actions: List<BrowserTurnAction> = emptyList(),
    /** How it ended; null while the browser is open. */
    val ended: BrowserTurnAnswer.Outcome? = null,
    /** His computer is out of reach: the browser may still be open there. */
    val isLost: Boolean = false,
    /** What he did never reached the page: said until his next one does, or the page is another. */
    val notLanded: String? = null,
    /** He chose from the list, or put the list or the keyboard away: neither comes back by itself. */
    private val isInputAway: Boolean = false,
    /** Where he last pressed: a field inside another site's frame names its place in that frame, not on the page. */
    private val pressedY: Double? = null,
) {
    /** The page's open list, until he chose from it or left it. */
    val list: BrowserTurnSelect? get() = view?.takeIf { it.dialog == null && !isInputAway }?.select

    /** The field the keyboard types into, until he put the keyboard away. */
    val field: BrowserTurnFocusedField?
        get() = view?.takeIf { it.dialog == null && it.select == null && !isInputAway }?.focusedField

    fun putInputAway() = copy(isInputAway = true)

    /** How far the page slides up, in its own points, to keep the field above a keyboard that covers its last [covered]
     * points; never further than what is covered. */
    fun slide(covered: Double): Double {
        val page = view
        val typed = field
        if (page == null || typed == null || covered <= 0) return 0.0
        val bottom = max(typed.rect.y + typed.rect.height, pressedY ?: 0.0) + FIELD_MARGIN
        return (bottom - (page.height - covered)).coerceIn(0.0, covered)
    }

    fun press(x: Double, y: Double) = act { BrowserTurnAction.Press(it, x, y) }.let { if (it === this) it else it.copy(pressedY = y) }

    fun drag(fromX: Double, fromY: Double, toX: Double, toY: Double) = act { BrowserTurnAction.Drag(it, fromX, fromY, toX, toY) }

    /** Scrolls waiting behind the one on its way go as one, so the page keeps up with his finger. */
    fun scroll(x: Double, y: Double, dx: Double, dy: Double): BrowserTurnFlow {
        val last = waiting as? BrowserTurnAction.Scroll
        return (if (last == null) this else copy(actions = actions.dropLast(1)))
            .act { BrowserTurnAction.Scroll(it, x, y, scrolled((last?.dx ?: 0.0) + dx), scrolled((last?.dy ?: 0.0) + dy)) }
            .copy(pressedY = null)
    }

    fun text(words: String): BrowserTurnFlow {
        if (words.isEmpty()) return this
        val last = (waiting as? BrowserTurnAction.Text)?.takeIf { it.text.length + words.length <= LONGEST_TEXT }
        return (if (last == null) this else copy(actions = actions.dropLast(1)))
            .act { BrowserTurnAction.Text(it, (last?.text.orEmpty() + words).take(LONGEST_TEXT)) }
    }

    fun key(name: String) = act { BrowserTurnAction.Key(it, name) }.copy(pressedY = pressedY.takeIf { name != TAB })

    fun select(index: Int) = act { BrowserTurnAction.Select(it, index) }.putInputAway()

    fun dialog(accept: Boolean, words: String? = null) = act { BrowserTurnAction.Dialog(it, accept, words) }

    fun back() = act { BrowserTurnAction.Back(it) }

    fun closeTab() = act { BrowserTurnAction.CloseTab(it) }

    /** What his computer answered, to [sent] when the look carried one. */
    fun after(answer: BrowserTurnAnswer, sent: BrowserTurnAction?): BrowserTurnFlow {
        if (ended != null) return this
        if (answer.outcome != BrowserTurnAnswer.Outcome.Waiting) return BrowserTurnFlow(ended = answer.outcome)
        val next = answer.view ?: view
        // Gone already when the stream showed another page meanwhile: what he did since is not it.
        val left = if (sent == null || actions.firstOrNull() != sent) actions else actions.drop(1)
        val isOtherPage = next?.url != null && next.url != view?.url
        // His next press, Next or another page brings the list or the keyboard back.
        val asksAgain = sent is BrowserTurnAction.Press || sent is BrowserTurnAction.Key && sent.key == TAB || isOtherPage
        return copy(
            view = next,
            actions = left.filter { it.generation == next?.generation },
            isLost = false,
            notLanded = answer.notLanded(sent, left, view?.generation, notLanded),
            isInputAway = isInputAway && !asksAgain,
            pressedY = pressedY.takeIf { !isOtherPage || sent is BrowserTurnAction.Press },
        )
    }

    /** Nothing he tapped before the connection dropped is sent once it is back: he sees the page first. */
    fun after(error: LifeError): BrowserTurnFlow = when {
        ended != null -> this
        error.endsBrowserTurn -> BrowserTurnFlow(ended = BrowserTurnAnswer.Outcome.Failed)
        else -> copy(actions = emptyList(), isLost = true)
    }

    /** The last one, while it still waits behind another and is of the page he sees. */
    private val waiting get() = actions.drop(1).lastOrNull()?.takeIf { it.generation == view?.generation }

    private fun act(action: (generation: String) -> BrowserTurnAction): BrowserTurnFlow =
        if (view == null || ended != null) this else copy(actions = actions + action(view.generation))

    internal companion object {
        const val TAB = "Tab"
        private const val LONGEST_TEXT = 500
        private const val LONGEST_SCROLL = 4_000.0
        private const val FIELD_MARGIN = 16.0

        private fun scrolled(by: Double) = by.coerceIn(-LONGEST_SCROLL, LONGEST_SCROLL)
    }
}

/** The looks at it (`BrowserTurnLooks.swift`): one at a time, about every second and at once after anything he does. While
 * the page also streams ([stream]) they only carry what he does and check on it. */
internal class BrowserTurnLooks(
    /** Outlives the page: what he pressed is sent once, and its end is known, though he leaves. */
    private val scope: CoroutineScope,
    private val look: suspend (BrowserTurnAction?, BrowserTurnViewport?) -> BrowserTurnAnswer,
) {
    var flow by mutableStateOf(BrowserTurnFlow())
        private set

    /** A look his computer takes longer over: the site is busy with what he did. */
    var isSlow by mutableStateOf(false)
        private set
    var isTryingAgain by mutableStateOf(false)
        private set
    var viewport by mutableStateOf<BrowserTurnViewport?>(null)
        private set

    /** The stream's newest picture, until a look brings one of its own. */
    var frame by mutableStateOf<ByteArray?>(null)
        private set

    /** The page can be shown: a state alone has no picture yet. */
    var isOpen by mutableStateOf(false)
        private set

    private val live = BrowserTurnLive()
    private val due = Channel<Unit>(Channel.CONFLATED)
    private val acted = Channel<Unit>(Channel.CONFLATED)
    private var looking: Job? = null

    fun act(change: (BrowserTurnFlow) -> BrowserTurnFlow) {
        flow = change(flow)
        if (flow.actions.isEmpty()) return
        acted.trySend(Unit)
        lookNow()
    }

    fun fits(room: BrowserTurnViewport) {
        if (room == viewport) return
        viewport = room
        lookNow()
    }

    /** Something other than his fingers changed the page or its room: the next look goes now. */
    fun lookNow() {
        due.trySend(Unit)
    }

    /** His "Try again" once his computer is out of reach: a look still hanging gives way to a new one. */
    fun tryAgain() {
        isTryingAgain = true
        looking?.cancel()
        lookNow()
    }

    /** Follows the page until the turn ends or the caller leaves. */
    suspend fun follow() {
        looking?.join()
        while (flow.ended == null) {
            due.tryReceive()
            scope.launch { lookOnce() }.also { looking = it }.join()
            if (flow.ended == null && flow.actions.isEmpty()) {
                withTimeoutOrNull(if (live.isLive) CHECK_EVERY_MS else LOOK_EVERY_MS) { due.receive() }
            }
        }
    }

    /** The page as it moves, beside [follow], until the caller leaves. Without it the looks carry the page alone. */
    suspend fun stream(open: suspend ((BrowserTurnStream.Heard) -> Unit) -> Unit) {
        // A window still changing size opens one stream, for the size it ends on.
        if (live.heardCount > 0) delay(SIZE_SETTLES_MS)
        live.run(open, quiet = ::lookNow) { heard ->
            when (heard) {
                is BrowserTurnStream.Heard.State -> flow = flow.after(BrowserTurnAnswer(BrowserTurnAnswer.Outcome.Waiting, view = heard.view), null)
                is BrowserTurnStream.Heard.Frame -> {
                    frame = heard.jpeg
                    isOpen = true
                }
                // The next look says whether the turn ended with it, and how.
                is BrowserTurnStream.Heard.Ended -> Unit
            }
            isSlow = false
        }
    }

    private suspend fun lookOnce() = coroutineScope {
        acted.tryReceive()
        val action = flow.actions.firstOrNull()
        val heardBefore = live.heardCount
        val slow = launch {
            delay(SLOW_AFTER_MS)
            isSlow = live.heardCount == heardBefore
        }
        try {
            val answer = (if (action != null) look(action, viewport) else unlessHeActs(acted::receive) { look(null, viewport) })
                ?: return@coroutineScope
            // The stream showed the page since: this look's picture of it is the older one.
            val isOlder = live.heardCount != heardBefore && isOpen && answer.outcome == BrowserTurnAnswer.Outcome.Waiting
            flow = flow.after(if (isOlder) answer.copy(view = null) else answer, action)
            if (!isOlder && answer.view != null) {
                frame = null
                isOpen = true
            }
            isTryingAgain = false
        } catch (e: LifeError) {
            if (!e.endsBrowserTurn) live.drop()
            flow = flow.after(e)
            isTryingAgain = false
        } finally {
            slow.cancel()
            isSlow = false
        }
    }

    private companion object {
        const val LOOK_EVERY_MS = 1_000L
        /** While the page streams. */
        const val CHECK_EVERY_MS = 10_000L
        const val SIZE_SETTLES_MS = 200L
        const val SLOW_AFTER_MS = 2_000L
    }
}
