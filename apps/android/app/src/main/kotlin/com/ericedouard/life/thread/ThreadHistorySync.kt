package com.ericedouard.life.thread

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.spokenask.HeyLifeCueRouter
import com.ericedouard.life.thread.ThreadEntry.Phase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Thread refresh, local cache restore, page adoption, and history cursor pagination extracted from `ThreadModel`. */
internal suspend fun ThreadModel.doRefresh(): Boolean {
    val api = current() ?: return true
    restore(api)
    val turn = ++readTurn
    val readStarted = answers.beginRead()
    val askedAtMs = System.currentTimeMillis()
    val includeHidden = showsHiddenInLife()
    val epoch = hiddenEpoch()
    try {
        val text = api.readLifeConversationText(includeHidden = includeHidden)
        val newest = withContext(Dispatchers.Default) { LifeAPI.parseThread(text) }
        if (!holds(api) || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return true
        pagesRead++
        problem = null
        failuresInARow = 0
        missedSince = null
        outOfReachReason = null
        answers.reached()
        // A read asked later already answered.
        if (turn < lastRead) return true
        lastRead = turn
        answers.saw(newest.cards, readStarted)
        keepOpenDrafts(newest)
        onRead(askedAtMs)
        // The same words change nothing, unless an ask of his still waits for its end.
        if (text != newestText || asks.isNotEmpty()) {
            newestText = text
            page = newest
            if (newest.mainSession?.compacting == false && !isWorking) isLiveCompacting = false
            suggestion = newest.suggestion
            seedCursor(newest)
            adopt(newest)
            if (!includeHidden && !showsHiddenInLife() && epoch == hiddenEpoch()) {
                withContext(Dispatchers.IO) { reads?.write(api.pairingId, ThreadModel.KEPT, text) }
                file?.write(api.pairingId) { history }
            }
            if (!holds(api) || epoch != hiddenEpoch()) return true
        }
        read(api.pairingId, newest)
        doSendWaiting(api)
        return true
    } catch (error: LifeError) {
        if (holds(api)) {
            // A proxy's answer for a computer it cannot reach, as the iPhone reads it (`MCPClient.check`).
            val e = if (error is LifeError.Failed && error.isGateways) LifeError.Unreachable else error
            problem = e.reason
            failuresInARow++
            // On every failure: one that is not silence still came over a network this phone may have again.
            when (e) {
                LifeError.Unreachable -> {
                    val reason = if (!hasNetwork()) OutOfReachReason.Offline else OutOfReachReason.NotAnswering
                    outOfReachReason = reason
                    missedSince = missedSince ?: now().toEpochMilli()
                    // From the first miss: no send is offered on a doubt.
                    answers.lost(reason)
                }
                LifeError.UnknownPhone -> {
                    outOfReachReason = OutOfReachReason.UnknownPhone
                    missedSince = missedSince ?: now().toEpochMilli()
                    answers.lost(OutOfReachReason.UnknownPhone)
                }
                is LifeError.Refused -> {
                    outOfReachReason = null
                    missedSince = null
                }
                else -> {
                    if (!hasNetwork()) outOfReachReason = OutOfReachReason.Offline
                    else if (outOfReachReason == OutOfReachReason.Offline) outOfReachReason = OutOfReachReason.NotAnswering
                }
            }
        }
        return false
    }
}

private suspend fun ThreadModel.restore(api: LifeAPI) {
    if (isRestored || reads == null) return
    isRestored = true
    val rawKept = withContext(Dispatchers.IO) { reads.read(api.pairingId, ThreadModel.KEPT) }
    val kept = rawKept?.let { withContext(Dispatchers.Default) { runCatching { LifeAPI.parseThread(it) }.getOrNull() } }
    val older = file?.read(api.pairingId) ?: History()
    if (!holds(api)) return
    if (page == null) {
        page = kept
        kept?.let(::keepOpenDrafts)
        cursor = kept?.earlier
    }
    val seen = history.entries.map { it.id }.toSet()
    history = History((older.entries + kept?.entries.orEmpty()).associateBy { it.id }.values.filter { it.id !in seen } + history.entries)
        .forgetting(older).forgetting(history).sorted()
}

private fun Reminder?.isAnsweredSince(read: Reminder?) =
    this != null && read != null && state != Reminder.State.WAITING && read.state == Reminder.State.WAITING && read.revision <= revision

private fun ThreadModel.newestRings(entries: List<WireEntry>): List<WireEntry> {
    val newest = entries.filter { it.reminder != null }.groupBy { it.reminder!!.id }.mapValues { (_, rings) -> rings.maxOf { it.id } }
    return entries.filter { it.reminder == null || (newest[it.reminder.id] == it.id && !it.reminder.isOver(now())) }
}

private fun History.sorted() = copy(entries = entries.sortedBy { it.at })

private fun ThreadModel.adopt(newest: ThreadPage) {
    val gone = History(deletedIds = newest.deleted.map { it.id }.toSet(), deletedKeys = newest.deleted.mapNotNull { it.askKey }.toSet())
    history = history.forgetting(gone)
    change { it.copy(asks = it.asks.filterNot { ask -> ask.key in history.deletedKeys || ask.entry in history.deletedIds }) }
    (streams.keys - asks.map { it.id }.toSet()).forEach(streams::remove)
    val known = history.entries.associateBy { it.id }
    // A read asked before Life answered can land after its answer came another way: what is settled stays so.
    val read = History(newest.entries).forgetting(history).entries.map { new ->
        known[new.id]?.takeIf { it.isSettled && !new.isSettled || it.reminder.isAnsweredSince(new.reminder) } ?: new
    }
    val ids = read.map { it.id }.toSet()
    val newestKnown = history.entries.lastOrNull()?.at
    history = history.copy(entries = newestRings(history.entries.filter { it.id !in ids } + read)).sorted()
    // Asked aloud since the last read: the thread goes to it, as to words sent here.
    val keys = asks.map { it.key }.toSet()
    if (newestKnown != null) read.filter {
        it.id !in known && it.at >= newestKnown && it.follows == null && (it.spoken != null || it.wakeStart != null) &&
            !it.words.isNullOrBlank() && it.askKey !in keys
    }.maxByOrNull { it.at }?.let { go(Jump.Target.Sent) }

    // Authoritative receipts stored on Life's records win over local ones; cache by askKey so refreshes keep them.
    val nextReceipts = receipts.toMutableMap()
    for (record in read) {
        val key = record.askKey
        val receipt = record.memoryReceipt
        if (key != null && receipt != null) nextReceipts[key] = receipt
    }
    receipts = nextReceipts

    for (ask in asks) {
        if (ask.id in flying) continue
        val record = read.firstOrNull { it.follows == null && (ask.isIn(it) || (it.id == ask.entry && (it.askKey == null || it.askKey == ask.key))) } ?: continue
        // Match receipt strictly by askKey (or take Life's authoritative stored receipt).
        val adoptedReceipt = record.memoryReceipt ?: record.askKey?.let { nextReceipts[it] }
        when {
            ask.phase == Phase.Answered -> if (record.isSettled) take(ask, record.id)
            // Life has it after all.
            ask.phase == Phase.Failed && ask.mayHaveGone -> take(ask, record.id)
            // His Stop never came, or came late: Life answered.
            ask.phase == Phase.Stopped && record.isSettled && record.error == null -> take(ask, record.id)
            // Its answer came by the record: the stream it was asked on had broken. Never by its words or its time.
            ask.isUnsettled && record.isSettled -> {
                val hadBegun = streams.remove(ask.id)?.hasBegun == true
                take(ask, record.id)
                // One this launch never tried is history, not news.
                if (ask.key !in tried) continue
                if (record.error == LIFE_STOPPED) continue
                if (record.error != null && !(record.words.isNullOrBlank() && HeyLifeCueRouter.isCalmWakeDismissal(record.error))) asksFailed++
                else if (record.replyEntry == null) {
                    if (!hadBegun) answersBegun++
                    answersLanded++
                }
            }
            ask.phase == Phase.Failed && record.error != null && (record.isBlocked || record.canContinue || record.failureAction != null || record.isVoiceUnverified) ->
                update(ask.id) { ThreadEntry.of(record, it.id).copy(at = it.at, key = it.key, screen = it.screen, matter = it.matter, continues = it.continues, memoryReceipt = adoptedReceipt) }
            else -> update(ask.id) { it.copy(handed = record.handed, memoryReceipt = adoptedReceipt) }
        }
    }
    forgetEndedStops()
    save()
    drainNextQueuedAskIfIdle()
}

private fun ThreadModel.seedCursor(newest: ThreadPage) {
    val ids = newest.entries.map { it.id }.toSet()
    val touches = if (ids.isEmpty() || unbroken.isEmpty()) headCursor == newest.earlier else ids.any { it in unbroken }
    if (hasScrolledBack && touches) {
        unbroken = unbroken + ids
        return
    }
    if (cursor != newest.earlier) cursorTurn++
    cursor = newest.earlier
    headCursor = newest.earlier
    unbroken = ids
    hasScrolledBack = false
}

internal suspend fun ThreadModel.doLoadEarlier() {
    val api = current() ?: return
    if (isLoadingEarlier) return
    isLoadingEarlier = true
    try {
        repeat(ThreadModel.EMPTY_PAGES) {
            val from = cursor ?: return
            val turn = cursorTurn
            val includeHidden = showsHiddenInLife()
            val epoch = hiddenEpoch()
            val older = withContext(Dispatchers.Default) {
                LifeAPI.parseThread(api.readLifeConversationText(from, includeHidden = includeHidden))
            }
            if (!holds(api) || turn != cursorTurn || cursor != from || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return
            val known = history.entries.map { it.id }.toSet()
            val read = History(older.entries).forgetting(history).entries
            val ids = read.map { it.id }.toSet()
            unbroken = unbroken + ids
            history = history.copy(entries = history.entries.filter { it.id !in ids } + read).sorted()
            cursor = older.earlier
            hasScrolledBack = true
            if (!includeHidden && !showsHiddenInLife() && epoch == hiddenEpoch()) {
                file?.write(api.pairingId) { history }
            }
            if (ids.any { it !in known }) return
        }
    } catch (_: LifeError) {
        // Pulled again, it is read again.
    } finally {
        if (holds(api)) isLoadingEarlier = false
    }
}
