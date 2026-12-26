package com.ericedouard.life.shell

import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.answers.AnswerQueue
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts

/** What the app says over any page: Life out of reach and back, and how his ask goes while he looks elsewhere. */
@Composable
fun News(
    thread: ThreadModel,
    pages: TabbedPages,
    toasts: Toasts,
    isMoving: Boolean = false,
    openPairing: () -> Unit = {},
) {
    ConnectionNews(thread, toasts, isMoving, openPairing)
    AskNews(thread, pages, toasts)
}

@Composable
private fun ConnectionNews(thread: ThreadModel, toasts: Toasts, isMoving: Boolean, openPairing: () -> Unit) {
    val context = LocalContext.current
    val answers = thread.answers
    val since = thread.outOfReachSince
    val isOffline = thread.isOffline
    val queued by answers.queued.collectAsStateWithLifecycle()
    val caughtUp by answers.caughtUp.collectAsStateWithLifecycle()
    LaunchedEffect(since, isOffline, queued.size, caughtUp, isMoving) {
        if (isMoving) {
            toasts.withdraw(CONNECTION)
            return@LaunchedEffect
        }
        // The hour today, the day before that.
        val words = since?.let { DateUtils.formatDateTime(context, it, if (DateUtils.isToday(it)) DateUtils.FORMAT_SHOW_TIME else WEEKDAY) }
        toasts.tellConnection(words, isOffline, queued.size, caughtUp, isSending = !answers.isOutOfReach.value, openPairing = openPairing)
        // Said, or of an earlier time back.
        if (caughtUp != null) answers.saidCaughtUp()
    }
}

/** Life out of reach since `since`, and whether this phone is the one offline; or answering (null). `waiting`: his
 * answers kept for later; `caughtUp`: what became of them; `isSending`: they leave now, which a refusal of Life's never starts. */
internal fun Toasts.tellConnection(
    since: String?, isOffline: Boolean = false, waiting: Int = 0, caughtUp: AnswerQueue.Catchup? = null, isSending: Boolean = true,
    openPairing: (() -> Unit)? = null,
) = when {
    since != null -> stand(
        Toast(
            if (isOffline) "You’re offline" else "Your computer isn’t answering", detail = "since $since",
            more = listOfNotNull(
                "Life can’t send messages while your computer is offline. You’ll still choose what to send.",
                if (waiting == 0) null
                else "${counted(waiting, "answer waits", "answers wait")} for your computer. If anything changed, Life shows it again before closing it.",
                "Nothing is lost.",
            ).joinToString("\n"),
            action = if (!isOffline && openPairing != null) Toast.Action("I see a code", openPairing) else null,
            tone = Toast.Tone.Problem,
        ),
        CONNECTION,
    )
    caughtUp != null -> post(
        if (caughtUp.sent > 0) Toast("Back online", detail = "${caughtUp.sent} sent", tone = Toast.Tone.Done)
        else Toast("Back", detail = "caught up", tone = Toast.Tone.Done),
        CONNECTION,
    )
    stack.stands(CONNECTION) ->
        post(Toast("Back online", detail = if (waiting == 0 || !isSending) null else "sending ${counted(waiting, "answer", "answers")}", tone = Toast.Tone.Done), CONNECTION)
    // Being said.
    stack.holds(CONNECTION) -> {}
    // He put it away: the next outage speaks again.
    else -> withdraw(CONNECTION)
}

private fun counted(count: Int, one: String, many: String) = "$count ${if (count == 1) one else many}"

private const val WEEKDAY = DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY

@Composable
private fun AskNews(thread: ThreadModel, pages: TabbedPages, toasts: Toasts) {
    val haptics = LocalHapticFeedback.current
    fun say(title: String, detail: String? = null, tone: Toast.Tone = Toast.Tone.Quiet) {
        if (pages.isThreadOnTop) return
        val open = Toast.Action("Open") { pages.closeAll(Tab.Life) }
        toasts.post(Toast(title, detail = detail, action = open, tone = tone), ASK)
    }
    OnMore(thread.asksHeld) { thread.entries.lastOrNull { it.phase == ThreadEntry.Phase.Waiting }?.let { say(thread.waitsFor(it)) } }
    OnMore(thread.asksTaken) { say("Life is on it") }
    OnMore(thread.answersLanded) { say("Life answered", tone = Toast.Tone.Done) }
    OnMore(thread.asksFailed) {
        haptics.performHapticFeedback(HapticFeedbackType.Reject)
        say("Your ask didn’t go through", detail = thread.entries.lastOrNull { it.phase == ThreadEntry.Phase.Failed }?.failure, tone = Toast.Tone.Problem)
    }
}

/** Runs `then` each time `count` grows: not for the count a screen made again finds, nor for one that starts over. */
@Composable
internal fun OnMore(count: Int, then: () -> Unit) {
    var last by remember { mutableIntStateOf(count) }
    LaunchedEffect(count) {
        val isMore = count > last
        last = count
        if (isMore) then()
    }
}

private const val CONNECTION = "connection"
private const val ASK = "ask"
