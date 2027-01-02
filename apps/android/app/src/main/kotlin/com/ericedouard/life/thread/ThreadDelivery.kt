package com.ericedouard.life.thread

import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.thread.ThreadEntry.Phase
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Streaming ask delivery, stop reconciliation, retry/backoff, and reminder/handed actions extracted from `ThreadModel`. */
internal fun ThreadModel.doReact(rowId: String, emoji: String) {
    val api = current() ?: return
    val target = entries.firstOrNull { it.id == rowId }
        ?: lateReplies.firstOrNull { it.id == rowId }
        ?: return
    val number = target.entry ?: return
    val prevReacted = reacted[number]
    val wasCleared = number in clearedReactions
    val token = (reactionTokens[number] ?: 0) + 1
    reactionTokens[number] = token
    val next = toggleOwnerReaction(target.ownerReaction, emoji)
    if (next == null) {
        reacted = reacted - number
        clearedReactions = clearedReactions + number
    } else {
        clearedReactions = clearedReactions - number
        reacted = reacted + (number to next)
    }
    scope.launch {
        if (!holds(api)) return@launch
        val ok = api.reactToEntry(number, emoji)
        if (!holds(api) || reactionTokens[number] != token) return@launch
        if (!ok) {
            reacted = if (prevReacted != null) reacted + (number to prevReacted) else reacted - number
            clearedReactions = if (wasCleared) clearedReactions + number else clearedReactions - number
            return@launch
        }
        val refreshed = refresh()
        if (holds(api) && reactionTokens[number] == token && refreshed && next != null) {
            reacted = reacted - number
        }
    }
}

internal suspend fun ThreadModel.doStopHanded(rowId: String, kind: String): String? {
    val api = current() ?: return "Couldn't reach Life."
    val target = entries.firstOrNull { it.id == rowId } ?: return "Couldn't stop it."
    val number = target.entry ?: return "Couldn't stop it."
    return try {
        val result = api.stopHandedWork(number, kind)
        if (!holds(api)) return null
        if (result.done) {
            val outcome = result.outcome?.trim()?.ifEmpty { null } ?: "Stopped"
            fun List<Handed>.markStopped(): List<Handed> = map { h ->
                if (h.kind == kind) h.copy(running = false, activity = "stopped", outcome = outcome, waiting = false, waitUntil = null)
                else h
            }
            history = history.copy(
                entries = history.entries.map { entry ->
                    if (entry.id == number) entry.copy(handed = entry.handed.markStopped()) else entry
                },
            )
            update(rowId) { entry -> entry.copy(handed = entry.handed.markStopped()) }
            save()
            null
        } else {
            result.why ?: "Couldn't stop it."
        }
    } catch (e: LifeError) {
        e.message ?: "Couldn't reach Life."
    }
}

internal fun ThreadModel.doSendStops(api: LifeAPI) {
    for ((row, stop) in phone?.owedStops.orEmpty()) {
        if (stop.isConfirmed || (stops[row]?.isActive == true && row !in pausingStops)) continue
        stops[row]?.cancel()
        pausingStops -= row
        stops[row] = scope.launch {
            var wait = 1_000L
            while (!sendStop(api, row) && isInFront && holds(api)) {
                pausingStops += row
                pause(wait)
                pausingStops -= row
                wait = minOf(wait * 2, ThreadModel.LONGEST_PAUSE)
            }
        }
    }
}

private suspend fun ThreadModel.sendStop(api: LifeAPI, row: String): Boolean {
    val stop = phone?.owedStops?.get(row)?.takeUnless { it.isConfirmed } ?: return true
    val reply = api.askStop(AskRequest(stop = true, wroteAt = stop.at.takeIf { AskKey.isTapped(stop.key) }), stop.key)
    if (!holds(api) || !isStopping(row)) return true
    if (reply == null) return false
    if (reply.isDone) {
        change { it.copy(owedStops = it.owedStops + (row to stop.copy(isConfirmed = true))) }
        save()
        // Its stream says how it ended.
        if (row in flying) return true
    }
    // Life's record may already say: an answer that won the race, or an older computer that no longer has the turn.
    refresh()
    if (!holds(api) || !isStopping(row)) return true
    forgetEndedStops()
    val isHeld = asks.any { it.id == row && it.phase == Phase.Sending } && row !in flying
    when {
        !isStopping(row) -> save()
        reply.isDone -> if (isHeld) endStopped(row)
        // Its end is further back than the read: asked again under its key, Life only says it.
        reply.hasEnded -> { change { it.copy(owedStops = it.owedStops - row) }; save() }
        else -> return false
    }
    doSendWaiting(api)
    return true
}

internal fun ThreadModel.doSendWaiting(api: LifeAPI) {
    doSendStops(api)
    flushed?.let {
        // A try that failed just before this call is made once more, or it would hold back the words that came after it.
        it.retainAll(flying)
        return
    }
    val gone = mutableSetOf<String>()
    flushed = gone
    scope.launch {
        while (holds(api)) {
            // Those Life has hold back nothing; one of them whose connection was lost is joined again in its turn.
            val next = asks.firstOrNull {
                it.isUnsettled && !isStopping(it.id) && !isHeldByStop(it) &&
                    !(streams[it.id]?.isTaken == true && (it.id in flying || it.id in pausing || it.id in gone))
            }?.id ?: break
            // Under way another way, or out of reach again: what follows would only overtake it.
            if (next in flying || next in pausing || !gone.add(next)) break
            val taken = CompletableDeferred<Unit>()
            launch {
                deliver(api, next) { taken.complete(Unit) }
                taken.complete(Unit)
            }
            taken.await()
        }
        if (!holds(api)) return@launch
        flushed = null
        // What it held back waits, and says so.
        for (ask in asks) if (ask.phase == Phase.Sending && !ask.mayHaveGone && ask.id !in flying && !isStopping(ask.id)) {
            streams.remove(ask.id)
            update(ask.id) { it.copy(phase = Phase.Waiting) }
        }
        for (ask in asks) if (ask.phase == Phase.Waiting && held.add(ask.key)) asksHeld++
        save()
        drainNextQueuedAskIfIdle()
    }
}

private suspend fun ThreadModel.deliver(api: LifeAPI, row: String, backoff: Long = 1_000, taken: () -> Unit = {}) {
    if (!holds(api)) return
    val ask = asks.firstOrNull { it.id == row }?.takeIf { it.isUnsettled && !isStopping(row) && !isHeldByStop(it) } ?: return
    if (!flying.add(row)) return
    pausing -= row
    tried += ask.key
    // On disk before it leaves: the app's end mid-call leaves an ask Life may have.
    update(row) { it.copy(phase = Phase.Sending, mayHaveGone = true) }
    save()
    val answer = streams.getOrPut(row) { LiveAnswer() }
    answer.attempt++
    if (answer.connection != null) answer.connection = LiveAnswer.Stage.Reconnecting
    val sent = phone?.changes.orEmpty()
    val request = AskRequest(
        catalog = LifeBlock.CATALOG,
        words = ask.words.ifEmpty { null }, files = ask.files.map { it.copy(size = null) }.ifEmpty { null },
        wroteAt = ask.at, screen = ask.screen?.let { screenContextFor(it.open, it.tab, it.title, it.visible) },
        matter = ask.matter, continues = ask.continues, phoneChanges = sent.ifEmpty { null },
    )
    val outcome: Result<Pair<AskResult, Boolean>> = coroutineScope {
        val lines = Channel<MainSessionLine>(Channel.UNLIMITED)
        val drawing = launch {
            var position = 0
            for (line in lines) {
                if (!holds(api) || streams[row] !== answer) break
                lostAsks = 0
                if (!answer.isTaken) {
                    answer.isTaken = true
                    asksTaken++
                    if (isInFront) doSendWaiting(api)
                }
                taken()
                if (line is MainSessionLine.Thinking && line.entry != null) update(row) { it.copy(entry = line.entry) }
                if (line is MainSessionLine.Compacting) isLiveCompacting = line.active
                position++
                // Each try hears every line again: only the ones after the last drawn are new.
                if (position >= answer.lineCount) answer.connection = null
                if (position <= answer.lineCount) continue
                answer.lineCount = position
                answer.draw(line)
                if (answer.runs.isNotEmpty()) began(answer, row)
            }
        }
        try {
            val rawReply = api.askLife(request, ask.key) { lines.trySend(it) }
            Result.success(AskResult.parse(rawReply) to AppliedSettingTracker.replyHasSettingAct(rawReply))
        } catch (e: LifeError) {
            Result.failure(e)
        } finally {
            lines.close()
            drawing.join()
        }
    }
    flying -= row
    // Paired again, or he deleted it: nothing of it is drawn or kept.
    if (!holds(api) || streams[row] !== answer) return
    settle(api, row, answer, outcome, sent, backoff, mayHaveGone = ask.mayHaveGone || answer.isTaken)
    if (asks.none { it.id == row && it.phase == Phase.Sending }) {
        streams.remove(row)
        change { it.copy(owedStops = it.owedStops - row) }
    }
    if (!isWorking) isLiveCompacting = false
    save()
    if (isInFront && asks.none { it.id == row && it.isUnsettled }) doSendWaiting(api)
}

private fun ThreadModel.applySettingOnce(api: LifeAPI, changeId: String) {
    if (changeId.isBlank() || !holds(api)) return
    if (appliedSettings.hasApplied(api.pairingId, changeId)) return
    val inFlightKey = "${api.pairingId}|$changeId"
    if (!applyingSettings.add(inFlightKey)) return
    scope.launch {
        try {
            val ok = onSettingChanged(api.pairingId)
            if (ok && holds(api)) {
                appliedSettings.markApplied(api.pairingId, changeId)
            }
        } finally {
            applyingSettings -= inFlightKey
        }
    }
}

private fun ThreadModel.settle(
    api: LifeAPI, row: String, answer: LiveAnswer, outcome: Result<Pair<AskResult, Boolean>>,
    sent: List<PhoneChange>, backoff: Long, mayHaveGone: Boolean,
) {
    val isStopping = isStopping(row)
    val wasStopped = phone?.owedStops?.get(row)?.isConfirmed == true
    val error = outcome.exceptionOrNull()
    val parsed = outcome.getOrNull()
    when (val result = parsed?.first) {
        is AskResult.Reply -> {
            val receipt = MemoryReceipt.of(result.acts)
            val askKey = asks.firstOrNull { it.id == row }?.key
            if (receipt != null && askKey != null) receipts = receipts + (askKey to receipt)
            // One with no words of its own was answered on another message of his.
            update(row) {
                it.copy(
                    phase = Phase.Answered, entry = result.entry, answer = result.text, answeredAt = now(), mayHaveGone = false,
                    replyEntry = if (result.text.isEmpty()) result.replyEntry else null,
                    memoryReceipt = receipt ?: it.memoryReceipt,
                    lifeReaction = result.reaction ?: it.lifeReaction,
                )
            }
            if (result.text.isNotEmpty()) began(answer, row)
            if (asks.any { it.id == row && it.replyEntry == null }) answersLanded++
            // Life has the changes it carried; one noted meanwhile goes with his next words.
            change { it.copy(changes = it.changes - sent.toSet()) }
            if (parsed.second && askKey != null) applySettingOnce(api, askKey)
            if (isInFront && result.acts.any { it is MainSessionAct.LiveVoice }) onLiveVoiceAct(result.entry)
            scope.launch { refresh() }
        }
        is AskResult.Error if result.code != AskCode.SERVICE_UNREACHABLE -> end(row, wasStopped || result.what == LIFE_STOPPED, isQuiet = result.code == AskCode.WAKE_DISMISSED) {
            val isSpent = AskKey.isQuestion(it.key) && result.entry == null && result.code == null
            it.copy(
                why = result.what, code = result.code, entry = result.entry, action = result.action, isSpent = isSpent,
                mayHaveGone = mayHaveGone && result.entry == null && !isSpent,
            )
        }
        else -> when {
            error == LifeError.Unreachable && !wasStopped -> {
                // Life may have it: the row stays, to stop or to hear once Life is back, never to let go.
                if (mayHaveGone) answer.connection = LiveAnswer.Stage.Reconnecting
                else update(row) { it.copy(phase = if (isStopping) Phase.Stopped else Phase.Waiting, mayHaveGone = false) }
                readSoon(api)
            }
            error == null || error == LifeError.Unreachable || error is LifeError.StreamDropped || error is LifeError.TimedOut ->
                if (wasStopped) end(row, true) { it.copy(mayHaveGone = mayHaveGone || error != LifeError.Unreachable) }
                else if (!isStopping) takeUpAgain(api, row, answer, backoff)
            // An earlier try may be with Life: only its answer to the Stop ends this.
            isStopping && mayHaveGone && !wasStopped -> {}
            else -> end(row, wasStopped) {
                it.copy(
                    why = if ((error as? LifeError.Refused)?.isInvalid == true) ThreadModel.INVALID else (error as LifeError).reason,
                    code = null, action = null, mayHaveGone = mayHaveGone || (error is LifeError.Failed && error.hasGone),
                )
            }
        }
    }
}

private fun ThreadModel.end(row: String, wasStopped: Boolean, isQuiet: Boolean = false, why: (ThreadEntry) -> ThreadEntry) {
    update(row) { why(it).copy(phase = if (wasStopped) Phase.Stopped else Phase.Failed) }
    if (!wasStopped && !isQuiet) asksFailed++
    // Life's record says more of it: what it handed over, whether it can go on.
    scope.launch { refresh() }
}

private fun ThreadModel.takeUpAgain(api: LifeAPI, row: String, answer: LiveAnswer, backoff: Long) {
    answer.connection = LiveAnswer.Stage.Reconnecting
    pausing += row
    val attempt = answer.attempt
    fun isCurrent() = holds(api) && streams[row] === answer && answer.attempt == attempt && row in pausing
    scope.launch {
        pause(backoff)
        if (!isCurrent()) return@launch
        // Behind another app nothing is tried: the read of his coming back sends it.
        if (!isInFront) { pausing -= row; return@launch }
        refresh()
        if (isCurrent()) deliver(api, row, minOf(backoff * 2, ThreadModel.LONGEST_PAUSE))
    }
}

private fun ThreadModel.readSoon(api: LifeAPI) {
    val wait = minOf(1_000L shl minOf(lostAsks++, 5), ThreadModel.LONGEST_PAUSE)
    scope.launch {
        pause(wait)
        if (isInFront && holds(api) && asks.any { it.isUnsettled && it.id !in flying }) refresh()
    }
}

internal suspend fun ThreadModel.doAnswerReminder(answer: ReminderAnswer, reminder: Reminder): Boolean {
    val api = current() ?: return false
    if (!api.answerReminder(answer)) return false
    if (!holds(api)) return true
    val state = when (answer.answer) {
        ReminderAnswer.Word.DONE -> Reminder.State.DONE
        ReminderAnswer.Word.LATER -> Reminder.State.LATER
        ReminderAnswer.Word.STOP -> Reminder.State.STOPPED
        ReminderAnswer.Word.UNDO -> if (reminder.skipped != null) Reminder.State.WAITING else reminder.state
    }
    val isUndo = answer.answer == ReminderAnswer.Word.UNDO
    history = history.copy(entries = history.entries.map { entry ->
        val updatedRing = if (entry.reminder?.id == reminder.id && entry.reminder.ring == reminder.ring) {
            entry.reminder.copy(
                state = state,
                skipped = if (isUndo) null else entry.reminder.skipped,
                undo = if (isUndo) null else entry.reminder.undo,
            )
        } else entry.reminder
        val updatedList = entry.reminders.map { row ->
            if (row.id == reminder.id && row.ring == reminder.ring) {
                row.copy(
                    state = state,
                    skipped = if (isUndo) null else row.skipped,
                    undo = if (isUndo) null else row.undo,
                )
            } else row
        }
        entry.copy(reminder = updatedRing, reminders = updatedList)
    })
    refresh()
    return true
}
