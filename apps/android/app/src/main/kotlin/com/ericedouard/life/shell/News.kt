package com.ericedouard.life.shell

import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.AnswerQueue
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts

/** What the app says over any page: Life out of reach and back, and how his ask goes while he looks elsewhere. */
@Composable
fun News(app: App) {
    ConnectionNews(app)
    AskNews(app)
}

@Composable
private fun ConnectionNews(app: App) {
    val context = LocalContext.current
    val answers = app.thread.answers
    val since = app.thread.outOfReachSince
    val isOffline = app.thread.isOffline
    val queued by answers.queued.collectAsStateWithLifecycle()
    val caughtUp by answers.caughtUp.collectAsStateWithLifecycle()
    LaunchedEffect(since, isOffline, queued.size, caughtUp) {
        // The hour today, the day before that.
        val words = since?.let { DateUtils.formatDateTime(context, it, if (DateUtils.isToday(it)) DateUtils.FORMAT_SHOW_TIME else WEEKDAY) }
        app.toasts.tellConnection(words, isOffline, queued.size, caughtUp, isSending = !answers.isOutOfReach.value)
        // Said, or of an earlier time back.
        if (caughtUp != null) answers.saidCaughtUp()
    }
}

/** Life out of reach since `since`, and whether this phone is the one offline; or answering (null). `waiting`: his
 * answers kept for later; `caughtUp`: what became of them; `isSending`: they leave now, which a refusal of Life's never starts. */
internal fun Toasts.tellConnection(
    since: String?, isOffline: Boolean = false, waiting: Int = 0, caughtUp: AnswerQueue.Catchup? = null, isSending: Boolean = true,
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
private fun AskNews(app: App) {
    val haptics = LocalHapticFeedback.current
    val asking = app.thread.asking
    // What was already said: the screen made again (a rotation) says it no second time.
    var last by remember { mutableStateOf(asking) }
    LaunchedEffect(asking?.key, asking?.failure, asking?.hasBegun) {
        val turn = askTurn(last, asking, app.thread.answered)
        last = asking
        when (turn) {
            AskTurn.Failed -> haptics.performHapticFeedback(HapticFeedbackType.Reject)
            AskTurn.Began -> haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
            else -> {}
        }
        // On the thread he sees it himself.
        if (app.pages.isThreadOnTop) return@LaunchedEffect
        val open = Toast.Action("Open") { app.pages.closeAll(Tab.Life) }
        when (turn) {
            AskTurn.Sent -> app.toasts.post(Toast("Life is on it", action = open), ASK)
            AskTurn.Answered -> app.toasts.post(Toast("Life answered", action = open, tone = Toast.Tone.Done), ASK)
            AskTurn.Failed ->
                app.toasts.post(Toast("Your ask didn’t go through", detail = asking?.failure, action = open, tone = Toast.Tone.Problem), ASK)
            AskTurn.Began, null -> {}
        }
    }
}

internal enum class AskTurn { Sent, Began, Answered, Failed }

/** What became of his ask between `before` and `now`. Gone without Life's reply (`answered`, its key), it says nothing: Life
 * still works on it, or he paired again. */
internal fun askTurn(before: ThreadModel.Asking?, now: ThreadModel.Asking?, answered: String?): AskTurn? = when {
    before == now -> null
    now == null -> AskTurn.Answered.takeIf { before?.key == answered }
    now.failure != null -> AskTurn.Failed
    now.hasBegun -> AskTurn.Began
    else -> AskTurn.Sent
}

private const val CONNECTION = "connection"
private const val ASK = "ask"
