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
import androidx.compose.runtime.collectAsState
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
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.thread.ReminderAnswer.Word
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

private val BRACED_TIME = Regex("\\{(\\d{1,2}):(\\d{2})\\}")

/** Pure row wording and action rules for reminders (`ReminderRows.swift`, `#5247` `skipped` + `"Not done?"` Undo). */
internal object ReminderRowRules {
    fun isActive(reminder: Reminder): Boolean =
        reminder.state == Reminder.State.WAITING || reminder.state == Reminder.State.SET || reminder.state == Reminder.State.LATER

    fun isStruck(reminder: Reminder): Boolean =
        reminder.state == Reminder.State.DONE || reminder.state == Reminder.State.STOPPED

    fun canUndo(reminder: Reminder, isLatest: Boolean): Boolean =
        reminder.undo == true && (reminder.state != Reminder.State.SET || isLatest)

    /** A ring Life skipped on proof it was done asks `"Not done?"`; every other undo says `"Undo"`. */
    fun undoLabel(reminder: Reminder): String = if (reminder.skipped != null) "Not done?" else "Undo"

    /** Formats `{HH:mm}` tokens in repeating `when` schedules to match the phone's 12h/24h clock. */
    fun formatWhen(raw: String, clock: HisClock): String = BRACED_TIME.replace(raw) { match ->
        val hour = match.groupValues[1].toIntOrNull()
        val minute = match.groupValues[2].toIntOrNull()
        if (hour == null || minute == null || hour !in 0..23 || minute !in 0..59) {
            match.value
        } else {
            // Neutral UTC day so DST never skips the hour while preserving `clock.is24Hour`.
            clock.copy(zone = ZoneOffset.UTC).time(LocalDate.of(2001, 1, 1).atTime(hour, minute).toInstant(ZoneOffset.UTC))
        }
    }

    fun rowLine(reminder: Reminder, now: Instant, clock: HisClock): String? = when (reminder.state) {
        Reminder.State.WAITING -> {
            if (reminder.late == true && reminder.due != null) {
                listOfNotNull("Late, was ${clock.nearMoment(reminder.due, now)}", reminder.line)
                    .joinToString(" · ")
            } else {
                reminder.line ?: reminder.due?.let { clock.nearMoment(it, now) }
            }
        }
        Reminder.State.DONE -> reminder.skipped
            ?: reminder.answeredAt?.let { "Done ${clock.nearMoment(it, now)}" }
            ?: "Done"
        Reminder.State.LATER -> reminder.laterLine(now, clock)
        Reminder.State.STOPPED -> "Stopped"
        Reminder.State.SET, Reminder.State.OVER, Reminder.State.UNKNOWN ->
            reminder.`when`?.let { formatWhen(it, clock) } ?: reminder.next?.let { clock.nearMoment(it, now) }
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
internal fun ReminderRows(
    reminders: List<Reminder>,
    exactAlarmsAllowed: StateFlow<Boolean>,
    onAnswer: suspend (ReminderAnswer, Reminder) -> Boolean,
    onAnswered: (String) -> Unit,
    isLatest: Boolean = false,
) {
    if (reminders.isEmpty()) return
    val context = LocalContext.current
    val clock = remember(context) { HisClock(ZoneId.systemDefault(), DateFormat.is24HourFormat(context)) }
    val exactAllowed by exactAlarmsAllowed.collectAsState()
    val showExactPrompt = !exactAllowed && reminders.any(ReminderRowRules::isActive)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (reminder in reminders) {
            ReminderRow(reminder = reminder, onAnswer = onAnswer, onAnswered = onAnswered, isLatest = isLatest, clock = clock)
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
private fun ReminderRow(
    reminder: Reminder,
    onAnswer: suspend (ReminderAnswer, Reminder) -> Boolean,
    onAnswered: (String) -> Unit,
    isLatest: Boolean,
    clock: HisClock,
) {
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
            val saved = onAnswer(answer, reminder)
            if (saved && answer.answer != Word.UNDO) onAnswered(reminder.id)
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
