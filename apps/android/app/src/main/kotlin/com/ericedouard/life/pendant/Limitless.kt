package com.ericedouard.life.pendant

import java.util.UUID

// The Limitless Pendant's language (`docs/voice/research/pendant.md`), ported from the iPhone's
// `apps/ios/Kit/Sources/PendantProtocol` at c59ebdf66e. Codec only: no I/O.

object LimitlessGatt {
    /** Advertised: how a scan finds a Pendant. */
    val service: UUID = UUID.fromString("632de001-604c-446b-a80f-7963e950f3fb")
    val control: UUID = UUID.fromString("632de002-604c-446b-a80f-7963e950f3fb")
    val data: UUID = UUID.fromString("632de003-604c-446b-a80f-7963e950f3fb")
}

/**
 * The commands Life may send, by their field of `ServerCommandMsg`. Those that wipe, unpair, reset or lock the Pendant
 * (10, 11, 15, 25, 27, 28) are deliberately not representable.
 */
sealed class LimitlessCommand(private val field: Int, private val body: ProtoWriter.() -> Unit = {}) {
    data class SetClock(val unixMillis: Long) : LimitlessCommand(6, { number(1, unixMillis) })

    /** Frees every page up to `page`, it too. Destructive. */
    data class Free(val page: Long) : LimitlessCommand(7, { number(1, page) })

    /** It sends the pages it holds, oldest first, then each one as it is sealed. It records all the while. */
    data object SendPages : LimitlessCommand(8, { number(1, 1); number(2, 0) })

    /** It keeps its pages to itself. */
    data object KeepPages : LimitlessCommand(8, { number(1, 0); number(2, 0) })
    data object DeviceInfo : LimitlessCommand(14)
    data object StartRecording : LimitlessCommand(17)
    data object StopRecording : LimitlessCommand(18)
    data object DeviceStatus : LimitlessCommand(21)

    fun message(request: Long): ByteArray =
        ProtoWriter().message(field, body).message(REQUEST) { number(1, request); number(2, 0) }.bytes

    private companion object {
        const val REQUEST = 30
    }
}

/** Numbers one link's commands. Each fits one fragment: all are under 30 bytes. */
class LimitlessCommands {
    private var sent = 0L

    fun next(command: LimitlessCommand): ByteArray = Fragment(index = sent, sequence = 0, count = 1, command.message(request = ++sent)).encoded
}

/** One piece of a message: each write and each notification is exactly one. */
class Fragment(val index: Long, val sequence: Long, val count: Long, val payload: ByteArray) {
    val encoded: ByteArray get() = ProtoWriter().number(1, index).number(2, sequence).number(3, count).bytes(4, payload).bytes

    companion object {
        /** A missing index or sequence is 0. */
        fun of(notification: ByteArray): Fragment {
            val message = ProtoMessage(notification)
            val sequence = message.number(2) ?: 0
            val count = message.number(3) ?: 0
            if (count <= 0 || sequence !in 0..<count) throw ProtocolException("fragment $sequence of $count")
            return Fragment(message.number(1) ?: 0, sequence, count, message.bytes(4) ?: byteArrayOf())
        }
    }
}

/** Joins one link's fragments into messages, in any order. Bounded: the oldest unfinished message goes first. */
class Reassembler(private val maxOpen: Int = 8, private val maxBytes: Int = 64 * 1024) {
    private class Partial(val count: Long) {
        val parts = sortedMapOf<Long, ByteArray>()
    }

    private val open = LinkedHashMap<Long, Partial>()
    val openCount get() = open.size

    /** The whole message once its last fragment is there, else null. */
    fun accept(fragment: Fragment): ByteArray? {
        val partial = open.getOrPut(fragment.index) { Partial(fragment.count) }
        try {
            if (partial.count != fragment.count) throw ProtocolException("a message changed its count")
            val known = partial.parts.putIfAbsent(fragment.sequence, fragment.payload)
            if (known != null && !known.contentEquals(fragment.payload)) throw ProtocolException("a fragment came back different")
            if (partial.parts.values.sumOf { it.size } > maxBytes) throw ProtocolException("a message too large")
        } catch (e: ProtocolException) {
            open.remove(fragment.index)
            throw e
        }
        if (partial.parts.size.toLong() == partial.count) {
            open.remove(fragment.index)
            return partial.parts.values.reduce(ByteArray::plus)
        }
        if (open.size > maxOpen) open.remove(open.keys.first())
        return null
    }
}

/** What the Pendant says (`PendantAllMsg`), as far as Life uses it. */
sealed interface LimitlessMessage {
    /** A page of its flash. */
    class Page(val page: LimitlessPage) : LimitlessMessage
    data class Info(val info: LimitlessInfo) : LimitlessMessage
    data class Status(val status: LimitlessStatus) : LimitlessMessage

    /** Its button, battery, answers and whatever else: nothing Life waits for. */
    data object Other : LimitlessMessage

    companion object {
        fun of(payload: ByteArray): LimitlessMessage {
            val message = ProtoMessage(payload)
            message.bytes(2)?.let { return Page(LimitlessPage(it)) }
            message.message(5)?.let { return Status(LimitlessStatus.of(it)) }
            message.message(1)?.let { return Info(LimitlessInfo.of(it)) }
            return Other
        }
    }
}

/** Which Pendant it is, and which life of its flash. */
data class LimitlessInfo(val serial: String?, val firmware: String?, private val device: Long?, private val storage: Long?, private val reset: Long?) {
    /** As one comparable text; null when it doesn't say who it is. */
    val flashLife: String? get() {
        val identity = serial?.let { "serial $it" } ?: device?.let { "device_id $it" } ?: return null
        return "$identity, storage_instance ${storage ?: "?"}, factory_reset_id ${reset ?: "?"}"
    }

    companion object {
        fun of(message: ProtoMessage) =
            LimitlessInfo(message.text(2), message.text(3)?.ifEmpty { null }, message.number(1), message.number(5), message.number(16))
    }
}

data class LimitlessStatus(val storage: Storage?, val isCharging: Boolean?) {
    /** Its flash, by page numbers. `newest` is the page being written, sent only once sealed; below `oldest` when empty. */
    data class Storage(val oldest: Long, val newest: Long, val freePages: Long, val totalPages: Long) {
        val free: Double? get() = if (totalPages > 0) freePages.toDouble() / totalPages else null
    }

    companion object {
        /** The sources agree on one charge state only. */
        private const val CHARGING = 1L

        fun of(message: ProtoMessage) = LimitlessStatus(
            // A zero is left out. `newest` is an int32: negative on an empty flash.
            message.message(5)?.let { Storage(it.number(1) ?: 0, it.number(2) ?: 0, it.number(4) ?: 0, it.number(5) ?: 0) },
            message.message(9)?.let { if (it.number(1) == CHARGING) true else null },
        )
    }
}

/** One page of its flash, as sent (`StorageBufferMsg`): `raw` is what is kept and uploaded, whatever can be read of it. */
class LimitlessPage(val raw: ByteArray) {
    private val message = ProtoMessage(raw)
    val index: Long = message.number(5) ?: 0

    init {
        if (raw.isEmpty() || index < 0 || Band.of(index) != 0L) throw ProtocolException("a page numbered $index")
    }

    /** Counts its starts: `openedAt` and `uptime` run evenly within one. */
    val boot: Long = message.number(3) ?: 0
    private val flash = runCatching { message.message(6) }.getOrNull()

    /** Its own clock when the page was opened, epoch ms; null when the page can't be read. */
    val openedAt: Long? = flash?.number(1)
    val uptime: Long? = flash?.number(2)

    /** The audio on it: each chunk of sound is one 20 ms packet. */
    val audioMillis: Long = runCatching {
        flash?.allBytes(3)?.sumOf { chunk ->
            ProtoMessage(chunk).message(2)?.let { it.allBytes(4).size.takeIf { n -> n > 0 } ?: it.allBytes(5).size } ?: 0
        }
    }.getOrNull()?.times(PACKET_MILLIS) ?: 0

    private companion object {
        const val PACKET_MILLIS = 20L
    }
}
