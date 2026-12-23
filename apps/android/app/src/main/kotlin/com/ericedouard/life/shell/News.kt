package com.ericedouard.life.shell

import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import com.ericedouard.life.App
import com.ericedouard.life.thread.ThreadEntry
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
    val thread = app.thread
    fun say(title: String, detail: String? = null, tone: Toast.Tone = Toast.Tone.Quiet) {
        if (app.pages.isThreadOnTop) return
        val open = Toast.Action("Open") { app.pages.closeAll(Tab.Life) }
        app.toasts.post(Toast(title, detail = detail, action = open, tone = tone), ASK)
    }
    OnMore(thread.asksSent) { say("Life is on it") }
    OnMore(thread.answersBegun) { haptics.performHapticFeedback(HapticFeedbackType.ContextClick) }
    OnMore(thread.answersLanded) { say("Life answered", tone = Toast.Tone.Done) }
    OnMore(thread.asksFailed) {
        haptics.performHapticFeedback(HapticFeedbackType.Reject)
        say("Your ask didn’t go through", detail = thread.entries.lastOrNull { it.phase == ThreadEntry.Phase.Failed }?.failure, tone = Toast.Tone.Problem)
    }
}

/** Runs `then` each time `count` grows: not for the count a screen made again finds, nor for one that starts over. */
@Composable
private fun OnMore(count: Int, then: () -> Unit) {
    var last by remember { mutableIntStateOf(count) }
    LaunchedEffect(count) {
        val isMore = count > last
        last = count
        if (isMore) then()
    }
}

private const val CONNECTION = "connection"
private const val ASK = "ask"
