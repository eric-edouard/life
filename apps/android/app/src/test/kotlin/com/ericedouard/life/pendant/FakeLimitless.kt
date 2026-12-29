package com.ericedouard.life.pendant

import kotlinx.coroutines.channels.Channel

/** A Limitless Pendant as the research and the iPhone's drain know it: asked for its pages it sends those it kept, then each
 * one as it is sealed, and frees only what it is told to. */
class FakeLimitless(var storageInstance: Long = 1) : LimitlessDevice {
    override var notifications = Channel<ByteArray>(Channel.UNLIMITED)
    private val pages = sortedMapOf<Long, ByteArray>()
    val sent = mutableListOf<LimitlessCommand>()
    private var messages = 0L
    private var isSending = false

    /** Pages lost on the air this many more times. */
    val lost = mutableMapOf<Long, Int>()

    /** Another device holds its bond: it says nothing. */
    var isSilent = false
    var saysWhoItIs = true

    /** Its storage is this many pages. */
    var capacity = 100

    /** Runs before each command is answered. */
    var before: (LimitlessCommand) -> Unit = {}

    /** The next page to be sealed; `next` itself is the one being written. */
    var next = 1L
    val freed get() = sent.filterIsInstance<LimitlessCommand.Free>().map { it.page }
    val kept get() = pages.keys.toList()

    fun seal(count: Int = 1, bytes: (Long) -> ByteArray = { limitlessPage(it) }) = repeat(count) {
        pages[next] = bytes(next)
        if (isSending) push(next)
        next++
    }

    fun clear() {
        pages.clear()
        next = 1
    }

    fun connect() {
        notifications = Channel(Channel.UNLIMITED)
        isSending = false
    }

    fun drop() {
        notifications.close(LinkLost())
    }

    override suspend fun battery() = 64

    /** What it says of its recording; null: nothing. */
    var recording: Long? = 1

    /** It takes the command and goes on as it was. */
    var isDeaf = false

    /** It says no to a pause. */
    var refusesPause = false

    /** When non-null, DeviceStatus replies carry this request id override; when true (default) they echo the command's request number. */
    var numberStatusReplies = true
    var statusReplyRequestOverride: Long? = null

    fun pressLong() {
        recording = if (recording == 1L) 0 else 1
        say { message(8) { number(1, 2) } }
    }

    private var presses = 0L

    fun pressShort(at: Long) {
        presses++
        sayPress(at)
    }

    /** As it does as it connects, and at times twice. */
    fun sayPress(at: Long) = say { message(8) { number(1, 1); number(3, presses); number(6, at) } }

    override suspend fun send(command: LimitlessCommand): Long {
        before(command)
        sent += command
        if (!isSilent) answer(command)
        return sent.size.toLong()
    }

    private fun answer(command: LimitlessCommand) {
        when (command) {
            LimitlessCommand.DeviceInfo -> if (saysWhoItIs) say {
                message(1) { bytes(2, "LP-1".encodeToByteArray()); bytes(3, "1.1.5".encodeToByteArray()); number(5, storageInstance) }
            }
            LimitlessCommand.DeviceStatus -> say {
                if (numberStatusReplies) {
                    val req = statusReplyRequestOverride ?: sent.size.toLong()
                    message(6) { number(1, req) }
                }
                message(5) { message(5) { number(1, pages.keys.firstOrNull() ?: next); number(2, next); number(4, maxOf(capacity - pages.size, 0).toLong()); number(5, capacity.toLong()) }; recording?.let { message(7) { number(1, it) } } }
            }
            LimitlessCommand.SendPages -> {
                isSending = true
                pages.keys.forEach(::push)
            }
            LimitlessCommand.KeepPages -> isSending = false
            LimitlessCommand.StartRecording -> if (!isDeaf) recording = 1
            LimitlessCommand.StopRecording ->
                if (refusesPause) say { message(6) { number(1, sent.size.toLong()); message(2) { number(1, 1) } } } else if (!isDeaf) recording = 0
            is LimitlessCommand.Free -> pages.headMap(command.page + 1).clear()
            else -> {}
        }
    }

    private fun push(page: Long) {
        if ((lost[page] ?: 0) > 0) lost[page] = lost.getValue(page) - 1
        else say { bytes(2, pages.getValue(page)) }
    }

    private fun say(build: ProtoWriter.() -> Unit) {
        val pieces = ProtoWriter().apply(build).bytes.toList().chunked(40)
        pieces.forEachIndexed { at, piece -> notifications.trySend(Fragment(messages, at.toLong(), pieces.size.toLong(), piece.toByteArray()).encoded) }
        messages++
    }
}

const val RECORDED_AT = 1_790_000_000_000L

/** 100 ms of sound a page, one page each second. */
fun limitlessPage(index: Long, openedAt: Long? = RECORDED_AT + index * 1_000, boot: Long = 3, uptime: Long? = index * 1_000, session: Long = 1) =
    ProtoWriter().number(2, session).number(3, boot).number(5, index).message(6) {
        openedAt?.let { number(1, it) }
        uptime?.let { number(2, it) }
        repeat(5) { at -> message(3) { number(1, at * 20L); message(2) { bytes(4, ByteArray(8) { index.toByte() }) } } }
    }.bytes
