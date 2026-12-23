package com.ericedouard.life.shell

import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import com.ericedouard.life.App
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import java.util.Date

/** What the app says over any page: Life out of reach and back, and how his ask goes while he looks elsewhere. */
@Composable
fun News(app: App) {
    ConnectionNews(app)
    AskNews(app)
}

@Composable
private fun ConnectionNews(app: App) {
    val context = LocalContext.current
    val since = app.thread.outOfReachSince
    LaunchedEffect(since) { app.toasts.tellConnection(since?.let { DateFormat.getTimeFormat(context).format(Date(it)) }) }
}

/** Life out of reach since `since`, or answering (null). The phone or the computer may be the one offline: the words are true of both. */
internal fun Toasts.tellConnection(since: String?) = when {
    since != null -> stand(
        Toast(
            "Can’t reach your computer", detail = "since $since",
            more = "Life can’t send messages until this phone reaches it. What you read last is still here.",
            tone = Toast.Tone.Problem,
        ),
        CONNECTION,
    )
    stack.holds(CONNECTION) -> post(Toast("Back online", tone = Toast.Tone.Done), CONNECTION)
    // He put it away: the next outage speaks again.
    else -> withdraw(CONNECTION)
}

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
