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

    /** Recording LED brightness, 0 (off) to 100 (`Command.setLEDBrightness`). */
    data class SetLedBrightness(val level: Int) : LimitlessCommand(26, { number(1, level.coerceIn(0, 100).toLong()) })

    fun message(request: Long): ByteArray =
        ProtoWriter().message(field, body).message(REQUEST) { number(1, request); number(2, 0) }.bytes

    private companion object {
        const val REQUEST = 30
    }
}

/** Numbers one link's commands. Each fits one fragment: all are under 30 bytes. */
class LimitlessCommands {
    /** How many, which is the last one's request number. */
    var sent = 0L
        private set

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

/** One message of the Pendant's: what it says, and which command it answers, when it says so. */
class LimitlessReply(val content: LimitlessMessage, val request: Long?, val isRefused: Boolean) {
    companion object {
        fun of(payload: ByteArray): LimitlessReply {
            val response = ProtoMessage(payload).message(6)
            // Sources disagree on whether field 2 is an error or a success, unless it is a message of its own.
            val isRefused = response?.message(2)?.let { (it.number(1) ?: 0) != 0L } == true
            return LimitlessReply(LimitlessMessage.of(payload), response?.number(1), isRefused)
        }
    }
}

/** What the Pendant says (`PendantAllMsg`), as far as Life uses it. */
sealed interface LimitlessMessage {
    /** A page of its flash. */
    class Page(val page: LimitlessPage) : LimitlessMessage
    data class Info(val info: LimitlessInfo) : LimitlessMessage
    data class Status(val status: LimitlessStatus) : LimitlessMessage

    /** Its button: `presses` counts the short ones since it started, `at` is the press by its own clock. */
    data class Button(private val event: Long, val presses: Long, val at: Long?) : LimitlessMessage {
        val isShort get() = event == 1L

        /** Held about 2 s: it paused or resumed by itself. */
        val isHeld get() = event == 2L
    }

    /** Its battery, bare answers and whatever else: nothing Life waits for. */
    data object Other : LimitlessMessage

    companion object {
        fun of(payload: ByteArray): LimitlessMessage {
            val message = ProtoMessage(payload)
            message.bytes(2)?.let { return Page(LimitlessPage(it)) }
            message.message(5)?.let { return Status(LimitlessStatus.of(it)) }
            message.message(8)?.let { return Button(it.number(1) ?: 0, it.number(3) ?: 0, it.number(6)) }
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

/** `recording` null: it didn't say, which is not "not recording". */
data class LimitlessStatus(val storage: Storage?, val isCharging: Boolean?, val recording: RecordingReport? = null) {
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
            message.message(7)?.let { RecordingReport.of(it.number(1) ?: 0) },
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

    /** One decoded protobuf audio chunk on this page with its epoch start time and 20 ms Opus packets. */
    data class AudioChunk(val startMs: Long, val opusPackets: List<ByteArray>)

    /** Extracts timestamped 20 ms Opus packet chunks for live wake detection and Hey Life previews. */
    fun audioChunks(): List<AudioChunk> {
        val base = openedAt ?: return emptyList()
        return runCatching {
            flash?.allBytes(3).orEmpty().mapNotNull { rawChunk ->
                val chunk = ProtoMessage(rawChunk)
                val offset = maxOf(chunk.number(1) ?: 0L, 0L)
                val packets = chunk.message(2)?.let { msg ->
                    msg.allBytes(4).takeIf { it.isNotEmpty() } ?: msg.allBytes(5)
                }.orEmpty().filter { it.isNotEmpty() }
                if (packets.isEmpty()) null else AudioChunk(base + offset, packets)
            }
        }.getOrDefault(emptyList())
    }

    /** The audio on it: each chunk of sound is one 20 ms packet. */
    val audioMillis: Long = runCatching {
        flash?.allBytes(3)?.sumOf { chunk ->
            ProtoMessage(chunk).message(2)?.let { it.allBytes(4).size.takeIf { n -> n > 0 } ?: it.allBytes(5).size } ?: 0
        }
    }.getOrNull()?.times(PACKET_MILLIS) ?: 0

    /** The newest sign on it of whether recording is on: sound or the detector at work, or the firmware's own words. A
     * NOT_RECORDING mark is none: the detector writes one at every silence. */
    val recordingSign: RecordingSign? get() = runCatching {
        var sign: RecordingSign? = null
        for (chunk in flash?.allBytes(3).orEmpty().map(::ProtoMessage)) {
            val at = (openedAt ?: return null) + maxOf(chunk.number(1) ?: 0, 0)
            val sound = chunk.message(2)?.let { it.allBytes(4) + it.allBytes(5) }.orEmpty()
            if (sound.any { it.isNotEmpty() } || chunk.message(9)?.number(1) == RECORDING) sign = RecordingSign(true, at)
            val log = chunk.message(10)?.text(1) ?: continue
            if ("Switching to idle mode" in log || "Device mode set to IDLE_MODE" in log) sign = RecordingSign(false, at)
            else if ("Waking up from idle mode" in log) sign = RecordingSign(true, at)
        }
        sign
    }.getOrNull()

    /** True when this page ends with the pendant's stop-session marker (`StorageStatus.didStopSession`) and no audio or start after it. */
    val endsWithStopSession: Boolean get() = runCatching {
        var stopped = false
        for (chunk in flash?.allBytes(3).orEmpty().map(::ProtoMessage)) {
            val sound = chunk.message(2)?.let { it.allBytes(4) + it.allBytes(5) }.orEmpty()
            if (sound.any { it.isNotEmpty() }) stopped = false
            val storage = chunk.message(12) ?: continue
            if ((storage.number(2) ?: 0L) != 0L) stopped = true
            else if ((storage.number(1) ?: 0L) != 0L) stopped = false
        }
        stopped
    }.getOrDefault(false)

    private companion object {
        const val RECORDING = 1L
        const val PACKET_MILLIS = 20L
    }
}
