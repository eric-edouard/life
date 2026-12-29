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
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.update.HostUpdate
import com.ericedouard.life.update.HostUpdates
import kotlin.math.roundToInt

/** What the app says over any page: Life out of reach and back, and how his ask goes while he looks elsewhere. */
@Composable
fun News(
    thread: ThreadModel,
    pages: TabbedPages,
    toasts: Toasts,
    isMoving: Boolean = false,
    hostUpdates: HostUpdates? = null,
    isViewingUpdates: Boolean = false,
    openUpdates: () -> Unit = {},
    openPairing: () -> Unit = {},
    openConnection: () -> Unit = {},
) {
    ConnectionNews(thread, toasts, isMoving, hostUpdates, isViewingUpdates, openUpdates, openPairing, openConnection)
    AskNews(thread, pages, toasts)
}

@Composable
private fun ConnectionNews(
    thread: ThreadModel,
    toasts: Toasts,
    isMoving: Boolean,
    hostUpdates: HostUpdates?,
    isViewingUpdates: Boolean,
    openUpdates: () -> Unit,
    openPairing: () -> Unit,
    openConnection: () -> Unit,
) {
    val context = LocalContext.current
    val answers = thread.answers
    val since = thread.outOfReachSince
    val reason = thread.outOfReachReason
    val queued by answers.queued.collectAsStateWithLifecycle()
    val caughtUp by answers.caughtUp.collectAsStateWithLifecycle()
    val isUpdating = hostUpdates?.isUpdatingComputer == true
    val isSilentThree = hostUpdates?.isSilentThreeMinutes == true
    val isSilentTen = hostUpdates?.isSilentTenMinutes == true
    val completedVersion = hostUpdates?.completedCapsuleVersion
    val unseenFailureKey = hostUpdates?.unseenFailureKey
    val unseenFailureTitle = hostUpdates?.unseenFailureTitle
    val downloadPct = hostUpdates?.status?.takeIf { it.phase == HostUpdate.Phase.Downloading }
        ?.progress?.takeIf { it.unit == HostUpdate.Progress.Measure.Bytes }?.fraction?.let { (it * 100).roundToInt() }
    val updatingSince = hostUpdates?.updatingSinceMillis ?: since
    LaunchedEffect(
        since, reason, queued.size, caughtUp, isMoving, isUpdating, isSilentThree, isSilentTen,
        completedVersion, unseenFailureKey, unseenFailureTitle, downloadPct, isViewingUpdates,
    ) {
        val formatAt: (Long) -> String = { ts ->
            DateUtils.formatDateTime(context, ts, if (DateUtils.isToday(ts)) DateUtils.FORMAT_SHOW_TIME else WEEKDAY)
        }
        val consumedCompleted = toasts.syncConnectionNews(
            since = since?.let(formatAt),
            reason = reason,
            waiting = queued.size,
            caughtUp = caughtUp,
            isSending = !answers.isOutOfReach.value,
            isMoving = isMoving,
            isUpdating = isUpdating,
            isSilentThree = isSilentThree,
            isSilentTen = isSilentTen,
            downloadPct = downloadPct,
            updatingSinceWords = updatingSince?.let(formatAt),
            completedVersion = completedVersion,
            unseenFailureKey = unseenFailureKey,
            unseenFailureTitle = unseenFailureTitle,
            isViewingUpdates = isViewingUpdates,
            onAcknowledgeFailure = { key -> hostUpdates?.markFailureSeen(key) },
            openUpdates = openUpdates,
            openPairing = openPairing,
            openConnection = openConnection,
        )
        if (consumedCompleted) hostUpdates?.consumeCompletedCapsule()
        if (caughtUp != null && (reason == OutOfReachReason.Offline || !isUpdating && !isSilentTen && unseenFailureKey == null && !isMoving)) {
            answers.saidCaughtUp()
        }
    }
}

/** Single priority decision for `CONNECTION` and `UPDATE_FAILURE` toasts, explicitly withdrawing conflicting subjects.
 * Returns true when a one-shot `completedVersion` capsule was posted and should be consumed. */
internal fun Toasts.syncConnectionNews(
    since: String?,
    reason: OutOfReachReason? = null,
    waiting: Int = 0,
    caughtUp: AnswerQueue.Catchup? = null,
    isSending: Boolean = true,
    isMoving: Boolean = false,
    isUpdating: Boolean = false,
    isSilentThree: Boolean = false,
    isSilentTen: Boolean = false,
    downloadPct: Int? = null,
    updatingSinceWords: String? = null,
    completedVersion: String? = null,
    unseenFailureKey: String? = null,
    unseenFailureTitle: String? = null,
    isViewingUpdates: Boolean = false,
    onAcknowledgeFailure: (String) -> Unit = {},
    openUpdates: () -> Unit = {},
    openPairing: (() -> Unit)? = null,
    openConnection: (() -> Unit)? = null,
): Boolean {
    if (isMoving) {
        withdraw(CONNECTION)
        withdraw(UPDATE_FAILURE)
        return false
    }
    if (reason == OutOfReachReason.Offline) {
        withdraw(UPDATE_FAILURE)
        tellConnection(since, reason = OutOfReachReason.Offline, waiting, caughtUp, isSending = isSending, openPairing = openPairing, openConnection = openConnection)
        return false
    }
    if (isUpdating) {
        withdraw(UPDATE_FAILURE)
        if (isViewingUpdates) {
            withdraw(CONNECTION)
            return false
        }
        val toast = when {
            downloadPct != null -> Toast(
                "Updating your computer, $downloadPct%",
                action = Toast.Action("Open", openUpdates),
                tone = Toast.Tone.Quiet,
            )
            isSilentThree -> Toast(
                "Still updating",
                action = Toast.Action("Open", openUpdates),
                tone = Toast.Tone.Quiet,
            )
            else -> Toast(
                if (updatingSinceWords != null) "Your computer is updating, since $updatingSinceWords" else "Your computer is updating",
                more = "Life restarts there and comes back by itself. What you ask Life waits, then goes. Messages to other people can go once it’s back.",
                tone = Toast.Tone.Quiet,
            )
        }
        stand(toast, CONNECTION)
        return false
    }
    if (isSilentTen) {
        withdraw(UPDATE_FAILURE)
        if (isViewingUpdates) {
            withdraw(CONNECTION)
            return false
        }
        stand(
            Toast(
                "Your computer hasn’t come back",
                more = "Is your computer on and awake?\nIs it online?\nIs Life open there?",
                action = openPairing?.let { Toast.Action("I see a code", it) },
                tone = Toast.Tone.Problem,
            ),
            CONNECTION,
        )
        return false
    }
    if (since != null) {
        withdraw(UPDATE_FAILURE)
        tellConnection(
            since,
            reason = reason ?: OutOfReachReason.NotAnswering,
            waiting,
            caughtUp,
            isSending = isSending,
            openPairing = openPairing,
            openConnection = openConnection,
        )
        return false
    }
    if (unseenFailureKey != null && unseenFailureTitle != null) {
        withdraw(CONNECTION)
        if (isViewingUpdates) {
            withdraw(UPDATE_FAILURE)
            return false
        }
        stand(
            Toast(
                unseenFailureTitle,
                action = Toast.Action("Open", openUpdates),
                tone = Toast.Tone.Problem,
                onDismiss = { onAcknowledgeFailure(unseenFailureKey) },
            ),
            UPDATE_FAILURE,
        )
        return false
    }
    withdraw(UPDATE_FAILURE)
    if (completedVersion != null && !isViewingUpdates) {
        val detail = caughtUp?.takeIf { it.sent > 0 }?.let { "${it.sent} sent" }
        post(Toast("Life is updated", detail = detail, tone = Toast.Tone.Done), CONNECTION)
        return true
    }
    tellConnection(null, reason = null, waiting, caughtUp, isSending = isSending, openPairing = openPairing, openConnection = openConnection)
    return false
}

/** Life out of reach since `since`, and why; or answering (null). `waiting`: his answers kept for later; `caughtUp`:
 * what became of them; `isSending`: they leave now, which a refusal of Life's never starts. */
internal fun Toasts.tellConnection(
    since: String?, reason: OutOfReachReason? = null, waiting: Int = 0, caughtUp: AnswerQueue.Catchup? = null, isSending: Boolean = true,
    openPairing: (() -> Unit)? = null,
    openConnection: (() -> Unit)? = null,
) = when {
    since != null -> {
        val why = reason ?: OutOfReachReason.NotAnswering
        val more = if (why == OutOfReachReason.UnknownPhone) {
            listOfNotNull(
                "Life keeps trying. Nothing is sent until your computer knows this phone again. If this stays, or you removed this phone, open Connection.",
                if (waiting == 0) null else "${counted(waiting, "answer waits", "answers wait")} for your computer.",
            ).joinToString("\n")
        } else {
            listOfNotNull(
                "Life can’t send messages while your computer is offline. You’ll still choose what to send.",
                if (waiting == 0) null
                else "${counted(waiting, "answer waits", "answers wait")} for your computer. If anything changed, Life shows it again before closing it.",
                "Nothing is lost.",
            ).joinToString("\n")
        }
        val action = when (why) {
            OutOfReachReason.UnknownPhone -> openConnection?.let { Toast.Action("Open Connection", it) }
            OutOfReachReason.NotAnswering -> openPairing?.let { Toast.Action("I see a code", it) }
            OutOfReachReason.Offline -> null
        }
        stand(
            Toast(
                why.toastTitle, detail = "since $since",
                more = more,
                action = action,
                tone = Toast.Tone.Problem,
            ),
            CONNECTION,
        )
    }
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

internal const val CONNECTION = "connection"
internal const val UPDATE_FAILURE = "update_failure"
private const val ASK = "ask"
