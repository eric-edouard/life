package com.ericedouard.life.messaging

import androidx.compose.runtime.mutableStateMapOf
import com.ericedouard.life.connector.ChatRow
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.ReadReceipt
import com.ericedouard.life.connector.ReadTo
import com.ericedouard.life.connector.changeChatMarks
import com.ericedouard.life.connector.changeChatNotify
import com.ericedouard.life.connector.readReceipt
import com.ericedouard.life.connector.sourceOf
import com.ericedouard.life.connector.target
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** What he taps on a chat (the iPhone's `ChatMarkTap`). All but `Read` are Life's own, never the network's. */
sealed interface ChatMark {
    data class Pin(val isOn: Boolean) : ChatMark
    /** `until`: an instant, `always`, or null: no longer. */
    data class Mute(val until: String?) : ChatMark
    data class Archive(val isOn: Boolean) : ChatMark
    data object Unread : ChatMark
    /** Each chat read up to its newest, and the networks told where he allowed it. */
    data object Read : ChatMark
    /** How a draft for it notifies: `on`, `quiet`, `off`; null: the default. */
    data class Notify(val level: String?) : ChatMark

    fun on(marks: ChatRow.Marks): ChatRow.Marks = when (this) {
        is Pin -> marks.copy(pinned = 1.takeIf { isOn })
        is Mute -> marks.copy(mutedUntil = until)
        is Archive -> marks.copy(archived = isOn)
        Unread -> marks.copy(markedUnread = true)
        Read -> marks.copy(markedUnread = false)
        is Notify -> marks.copy(notify = level)
    }
}

enum class MuteFor(val words: String) {
    Hour("For 1 hour"), EightHours("For 8 hours"), Week("For 1 week"), Always("Always");

    fun until(now: Instant, zone: ZoneId): String = when (this) {
        Hour -> now + Duration.ofHours(1)
        EightHours -> now + Duration.ofHours(8)
        Week -> now.atZone(zone).plusDays(7).toInstant()
        Always -> null
    }?.truncatedTo(ChronoUnit.SECONDS)?.toString() ?: "always"
}

/** One tap of his on a chat, shown over what Life last said until a read begun after it was saved. */
class Tap(val mark: ChatMark) {
    var isSaved = false
}

/** The taps one list or page shows. Each gives up its own: what one of them read says nothing of another's rows. */
class Taps {
    private val taps = mutableStateMapOf<ChatTarget, List<Tap>>()

    fun add(target: ChatTarget, tap: Tap) { taps[target] = taps[target].orEmpty() + tap }

    fun remove(target: ChatTarget, tap: Tap) = keep(target) { it !== tap }

    fun shown(target: ChatTarget, marks: ChatRow.Marks): ChatRow.Marks = taps[target].orEmpty().fold(marks) { now, tap -> tap.mark.on(now) }

    fun shown(row: ChatRow): ChatRow {
        val own = taps[row.target ?: return row] ?: return row
        return row.copy(marks = own.fold(row.marks) { now, tap -> tap.mark.on(now) }, unread = if (own.any { it.mark == ChatMark.Read }) 0 else row.unread)
    }

    /** Those a read that begins now has in it. */
    fun saved(): List<Tap> = taps.values.flatten().filter { it.isSaved }

    fun settle(read: List<Tap>) = taps.keys.toList().forEach { target -> keep(target) { it !in read } }

    fun forget() = taps.clear()

    private fun keep(target: ChatTarget, isKept: (Tap) -> Boolean) {
        val left = taps[target]?.filter(isKept) ?: return
        if (left.isEmpty()) taps -= target else taps[target] = left
    }
}

/** Why Life did not keep his last tap on a chat; `isLost`: it may have, its answer never came. */
data class NotSaved(val mark: ChatMark, val why: String, val isLost: Boolean = false) {
    val words get() = "${if (isLost) "May not be saved." else "Not saved."} $why"
}

/** `mark` on these chats, as one change in Life; `send`: how a receipt goes. Throws a `LifeError`. */
suspend fun LifeAPI.record(mark: ChatMark, chats: List<ReadTo>, receipts: List<ReadReceipt>, send: suspend (ReadReceipt) -> Unit) {
    // Only a read says how far.
    val named = chats.map { it.copy(message = null) }
    when (mark) {
        is ChatMark.Pin -> changeChatMarks(named, "pinned", if (mark.isOn) JsonPrimitive(1) else JsonNull)
        is ChatMark.Mute -> changeChatMarks(named, "mutedUntil", JsonPrimitive(mark.until))
        is ChatMark.Archive -> changeChatMarks(named, "archived", JsonPrimitive(mark.isOn))
        ChatMark.Unread -> changeChatMarks(named, "markedUnread", JsonPrimitive(true))
        ChatMark.Read -> recordRead(chats, receipts, send)
        is ChatMark.Notify -> changeChatNotify(named, mark.level)
    }
}

/** A receipt records the read in Life too, so each chat is in one call only. One that fails cuts no other short. */
private suspend fun LifeAPI.recordRead(chats: List<ReadTo>, receipts: List<ReadReceipt>, send: suspend (ReadReceipt) -> Unit) = coroutineScope {
    val others = chats.filter { chat -> receipts.none { it.chat == chat.chat } }
    val calls = receipts.map { receipt -> suspend { send(receipt) } } +
        listOfNotNull(suspend { changeChatMarks(others, "markedUnread", JsonPrimitive(false)); Unit }.takeIf { others.isNotEmpty() })
    val failed = calls.map { call ->
        async {
            try {
                call()
                null
            } catch (e: LifeError) {
                e
            }
        }
    }.awaitAll().filterNotNull()
    (failed.firstOrNull { it.isLost } ?: failed.firstOrNull())?.let { throw it }
}

/** Its chats, newest first, each up to its own newest. */
val ChatRow.readTo: List<ReadTo>
    get() = merged?.sortedByDescending { it.last.at }?.map { ReadTo(it.ref, it.last.id) } ?: listOfNotNull(ref?.let { ReadTo(it, last.id) })

/** The receipts reading it sends: one per chat that allows one, by that chat's own switch. */
val ChatRow.receipts: List<ReadReceipt>
    get() = merged?.mapNotNull { readReceipt(it.ref, it.lastIncoming?.id, it.signals, it.takes) }
        ?: listOfNotNull(ref?.let { readReceipt(it, lastIncoming?.id, signals, takes) })

/** What a tap on Read tells the networks; null: nothing. */
fun receiptNote(receipts: List<ReadReceipt>): String? = receipts.map { networkName(sourceOf(it.chat)) }.distinct().sorted()
    .takeIf { it.isNotEmpty() }?.let { "May send read receipts on ${it.joinToString()}" }
