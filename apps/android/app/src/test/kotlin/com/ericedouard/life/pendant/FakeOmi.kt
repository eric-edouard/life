package com.ericedouard.life.pendant

/**
 * An Omi's ring as its firmware runs it (`storage.c` at `Omi_CV1_v3.0.21` and `v3.0.24`): without a `ringId` it frees
 * what it delivered, with one it frees only on that ring's ADVANCE_ID.
 */
class FakeOmi(var ringId: Long? = null, private val livePersist: Boolean = ringId != null) : OmiRing {
    private val records = sortedMapOf<Long, ByteArray>()
    private val replies = ArrayDeque<OmiNotification>()
    var read = 0L
    var write = 0L
    val sent = mutableListOf<OmiCommand>()

    /** INFOs answered "storage not ready" before the first real answer. */
    var notReady = 0

    /** Notifications left before the link drops. */
    var dropAfter = Int.MAX_VALUE

    /** Runs before each command is answered: what else happens at that moment. */
    var before: (OmiCommand) -> Unit = {}

    val freed get() = sent.mapNotNull { (it as? OmiCommand.Advance)?.to ?: (it as? OmiCommand.AdvanceId)?.to }

    fun record(count: Int, bytes: (Long) -> ByteArray = { omiRecord(it) }) = repeat(count) { records[write] = bytes(write); write++ }

    fun clear(newId: Long? = null) {
        records.clear()
        read = 0
        write = 0
        ringId = newId
    }

    /** The oldest records overwritten by a full ring. */
    fun overwrite(count: Int) = free(read + count)

    private fun free(to: Long) {
        records.headMap(to).clear()
        read = to
    }

    fun connect() {
        replies.clear()
        dropAfter = Int.MAX_VALUE
    }

    override suspend fun send(command: OmiCommand) {
        before(command)
        sent += command
        when (command) {
            OmiCommand.Info -> replies += if (notReady-- > 0) OmiNotification.Ack(OmiStatus.STORAGE_NOT_READY)
                else OmiNotification.Info(OmiRingInfo(read, write, 1_000_000, 0, ringId?.let { OmiCustody(if (livePersist) 0x0F else 0x0D, 1, it) }))
            is OmiCommand.Read -> read(command)
            is OmiCommand.Advance -> replies += ack(if (command.to in read..write) 0.also { free(command.to) } else 10)
            is OmiCommand.AdvanceId -> replies += ack(
                if (command.ringId != ringId) OmiStatus.RING_ID_MISMATCH
                else if (command.to in read..write) 0.also { free(command.to) } else 10,
            )
            is OmiCommand.CustodyEnable -> replies += if (ringId != null && livePersist) {
                OmiNotification.Ack(0, grantedCaps = OmiCustody.SUPPORTED_MASK and command.caps)
            } else {
                OmiNotification.Ack(6)
            }
            OmiCommand.Stop -> replies += ack(0)
        }
    }

    private fun ack(status: Int) = OmiNotification.Ack(status)

    private fun read(command: OmiCommand.Read) {
        if (command.from !in read..write) { replies += ack(10); return }
        val seqs = (command.from until minOf(write, command.from + (command.count ?: Int.MAX_VALUE))).toList()
        replies += OmiNotification.ReadBegin(command.from, seqs.size.toLong())
        // Data comes in notifications not aligned to records.
        val bytes = seqs.map(records::getValue).fold(ByteArray(0), ByteArray::plus)
        for (at in bytes.indices step 243) replies += OmiNotification.Data(bytes.copyOfRange(at, minOf(at + 243, bytes.size)))
        replies += OmiNotification.Done(0, command.from + seqs.size)
        if (ringId == null) free(command.from + seqs.size)
    }

    override suspend fun next(): OmiNotification {
        if (dropAfter-- <= 0) throw LinkLost()
        return replies.removeFirstOrNull() ?: throw LinkLost()
    }
}

/** A record unlike any other: `ring` tells two rings' records at one number apart. */
fun omiRecord(seq: Long, ring: Int = 0) = ByteArray(OmiRecord.SIZE).also {
    bigEndian(seq).copyInto(it)
    it[8] = ring.toByte()
}
