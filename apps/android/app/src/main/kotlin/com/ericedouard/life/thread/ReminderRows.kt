package com.ericedouard.life.thread

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ReminderAnswer.Word
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.launch

/** Pure row wording and action rules for reminders (`ReminderRows.swift`, `#5247` `skipped` + `"Not done?"` Undo). */
internal object ReminderRowRules {
    fun isStruck(reminder: Reminder): Boolean =
        reminder.state == Reminder.State.DONE || reminder.state == Reminder.State.STOPPED

    fun canUndo(reminder: Reminder, isLatest: Boolean): Boolean =
        reminder.undo == true && (reminder.state != Reminder.State.SET || isLatest)

    /** A ring Life skipped on proof it was done asks `"Not done?"`; every other undo says `"Undo"`. */
    fun undoLabel(reminder: Reminder): String = if (reminder.skipped != null) "Not done?" else "Undo"

    fun rowLine(reminder: Reminder, now: Instant, clock: HisClock): String? = when (reminder.state) {
        Reminder.State.WAITING -> {
            if (reminder.late == true && reminder.due != null) {
                listOfNotNull("Late, was ${clock.back(reminder.due, now).removePrefix("Back ")}", reminder.line)
                    .joinToString(" · ")
            } else {
                reminder.line ?: reminder.due?.let { clock.back(it, now).removePrefix("Back ") }
            }
        }
        Reminder.State.DONE -> reminder.skipped
            ?: reminder.answeredAt?.let { "Done ${clock.back(it, now).removePrefix("Back ")}" }
            ?: "Done"
        Reminder.State.LATER -> reminder.laterLine(now, clock)
        Reminder.State.STOPPED -> "Stopped"
        Reminder.State.SET, Reminder.State.OVER, Reminder.State.UNKNOWN ->
            reminder.`when` ?: reminder.next?.let { clock.back(it, now).removePrefix("Back ") }
    }

    /** Exact wire call for Undo: names `answeredAt` so a newer answer is never undone. */
    fun undoAnswer(reminder: Reminder): ReminderAnswer =
        ReminderAnswer(Word.UNDO, reminder, answeredAt = reminder.answeredAt?.toString())

    fun stopAnswer(reminder: Reminder): ReminderAnswer = ReminderAnswer(Word.STOP, reminder)

    fun exactAlarmSettingsIntent(packageName: String): Intent =
        Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName"))
}

/** Reminder rows rendered inline in the thread, reusing `Brand`, `Pill`, and `QuietNote`. */
@Composable
internal fun ReminderRows(reminders: List<Reminder>, app: App, isLatest: Boolean = false) {
    if (reminders.isEmpty()) return
    val context = LocalContext.current
    val clock = remember(context) { HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context)) }
    val showExactPrompt = !app.store.canScheduleExactAlarms()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (reminder in reminders) {
            ReminderRow(reminder = reminder, app = app, isLatest = isLatest, clock = clock)
        }
        if (showExactPrompt) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                QuietNote(ReminderRinger.INEXACT_FALLBACK_NOTICE)
                Pill("Allow exact alarms", primary = false) {
                    runCatching { context.startActivity(ReminderRowRules.exactAlarmSettingsIntent(context.packageName)) }
                }
            }
        }
    }
}

@Composable
private fun ReminderRow(reminder: Reminder, app: App, isLatest: Boolean, clock: HisClock) {
    var sending by remember(reminder.id, reminder.revision, reminder.ring) { mutableStateOf(false) }
    var hasFailed by remember(reminder.id, reminder.revision, reminder.ring) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val brand = Brand.current
    val struck = ReminderRowRules.isStruck(reminder)
    val line = ReminderRowRules.rowLine(reminder, Instant.now(), clock)
    val canUndo = ReminderRowRules.canUndo(reminder, isLatest)

    fun send(answer: ReminderAnswer) {
        if (sending) return
        sending = true
        hasFailed = false
        scope.launch {
            val saved = app.thread.answerReminder(answer, reminder)
            if (saved && answer.answer != Word.UNDO) app.store.told.answered(reminder.id)
            sending = false
            hasFailed = !saved
        }
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    reminder.title,
                    style = body(if (struck) brand.muted else brand.ink).copy(
                        textDecoration = if (struck) TextDecoration.LineThrough else TextDecoration.None,
                    ),
                )
                if (line != null) {
                    // `#5247`: skipped reasons show whole so the owner sees why Life didn't ring.
                    BasicText(line, style = small(brand.muted))
                }
            }
            if (canUndo) {
                val label = ReminderRowRules.undoLabel(reminder)
                Pill(label, primary = false, Modifier.semantics { contentDescription = "$label: ${reminder.title}" }) {
                    send(ReminderRowRules.undoAnswer(reminder))
                }
            }
        }
        when (reminder.state) {
            Reminder.State.WAITING -> FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Pill("Done", primary = false, Modifier.semantics { contentDescription = "Done: ${reminder.title}" }) {
                    send(ReminderAnswer(Word.DONE, reminder))
                }
                Pill("Later", primary = false, Modifier.semantics { contentDescription = "Later: ${reminder.title}" }) {
                    send(ReminderAnswer(Word.LATER, reminder))
                }
            }
            Reminder.State.SET, Reminder.State.LATER -> if (!canUndo) {
                Pill("Stop", primary = false, Modifier.semantics { contentDescription = "Stop: ${reminder.title}" }) {
                    send(ReminderRowRules.stopAnswer(reminder))
                }
            }
            Reminder.State.DONE, Reminder.State.STOPPED, Reminder.State.OVER, Reminder.State.UNKNOWN -> {}
        }
        if (sending) QuietNote("Saving…")
        if (hasFailed) QuietNote("Couldn’t save it. Try again.")
    }
}
