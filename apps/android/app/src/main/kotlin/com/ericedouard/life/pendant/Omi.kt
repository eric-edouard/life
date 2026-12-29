package com.ericedouard.life.pendant

import java.util.UUID

// The Omi pendant's offline ring (firmware 3.0.20 and later, ring custody from 3.0.24) and live audio framing,
// ported from the iPhone's `apps/ios/Kit/Sources/PendantProtocol/Omi.swift`. See `docs/research/omi.md`. Codec only: no I/O.

object OmiGatt {
    /** Advertised: how a scan finds an Omi. Live audio is subscribed only after `CUSTODY_ENABLE` grants `0x02`
     * (custody firmware) or right after `INFO` with phone-side disk persistence (pre-custody ring firmware). */
    val audioService: UUID = UUID.fromString("19B10000-E8F2-537E-4F6C-D104768A1214")

    /** Live Opus audio stream (`transport.c`: `[packet_id u16 LE, frag_idx u8, payload...]`). */
    val audioData: UUID = UUID.fromString("19B10001-E8F2-537E-4F6C-D104768A1214")
    val storageService: UUID = UUID.fromString("30295780-4301-EABD-2904-2849ADFEAE43")

    /** Ring commands are written here, and every ring notification comes on it. */
    val storageControl: UUID = UUID.fromString("30295781-4301-EABD-2904-2849ADFEAE43")
    val timeService: UUID = UUID.fromString("19B10030-E8F2-537E-4F6C-D104768A1214")

    val batteryService: UUID = UUID.fromString("0000180F-0000-1000-8000-00805F9B34FB")

    /** One byte, 0 to 100. Read at each copy, never subscribed to: it changes every 5 s and would wake the phone. */
    val batteryLevel: UUID = UUID.fromString("00002A19-0000-1000-8000-00805F9B34FB")
    val settingsService: UUID = UUID.fromString("19B10010-E8F2-537E-4F6C-D104768A1214")

    /** One byte, 0 to 100: LED dim ratio (`OmiGATT.dimRatio`). */
    val dimRatio: UUID = UUID.fromString("19B10011-E8F2-537E-4F6C-D104768A1214")

    /** One byte: 1 charging, 0 not (`transport.c`). */
    val charging: UUID = UUID.fromString("19B10013-E8F2-537E-4F6C-D104768A1214")

    val buttonService: UUID = UUID.fromString("23BA7924-0000-1000-7450-346EAC492E92")

    /** Notifies what its button did, as a number: 1 is a single tap (`docs/voice/research/omi.md`). */
    val button: UUID = UUID.fromString("23BA7925-0000-1000-7450-346EAC492E92")
    val deviceInformation: UUID = UUID.fromString("0000180A-0000-1000-8000-00805F9B34FB")
    val firmwareRevision: UUID = UUID.fromString("00002A26-0000-1000-8000-00805F9B34FB")
    val modelNumber: UUID = UUID.fromString("00002A24-0000-1000-8000-00805F9B34FB")

    /** Epoch seconds, a little-endian UInt32. The ring writes nothing until the clock is set. */
    val timeWrite: UUID = UUID.fromString("19B10031-E8F2-537E-4F6C-D104768A1214")
}

data class OmiBattery(val percent: Int, val isCharging: Boolean?) {
    companion object {
        /** Null when `level` isn't a level; charging null when it isn't one of its two values. */
        fun of(level: ByteArray?, charging: ByteArray?): OmiBattery? {
            val percent = level?.singleOrNull()?.toInt()?.takeIf { it in 0..100 } ?: return null
            return OmiBattery(percent, when (charging?.singleOrNull()?.toInt()) { 0 -> false; 1 -> true; else -> null })
        }
    }
}

/** Ring commands, written with response to `OmiGatt.storageControl`. CLEAR (0x13) is deliberately not representable. */
sealed interface OmiCommand {
    val bytes: ByteArray

    data object Info : OmiCommand {
        override val bytes = byteArrayOf(0x10)
    }

    /** Streams up to `count` records from `from`; without one, every record to the write number. */
    data class Read(val from: Long, val count: Int? = null) : OmiCommand {
        override val bytes
            get() = byteArrayOf(0x11) + bigEndian(from) +
                (count?.let { n -> ByteArray(4) { (n shr (24 - 8 * it)).toByte() } } ?: byteArrayOf())
    }

    /** Frees every record below `seq`. Destructive. */
    data class Advance(val to: Long) : OmiCommand {
        override val bytes get() = byteArrayOf(0x12) + bigEndian(to)
    }

    /** Frees every record below `to` only if the ring is still `ringId`; else ACK status 11, nothing freed (3.0.24). */
    data class AdvanceId(val ringId: Long, val to: Long) : OmiCommand {
        override val bytes get() = byteArrayOf(0x15) + bigEndian(ringId) + bigEndian(to)
    }

    /** Enables custody live-persist (`0x14`): `[0x14, version, caps]`. Must be ACKed with `0x02` granted before
     * subscribing to `OmiGatt.audioData`. */
    data class CustodyEnable(
        val version: Int = OmiCustody.CONTRACT_VERSION,
        val caps: Int = OmiCustody.SUPPORTED_MASK,
    ) : OmiCommand {
        override val bytes get() = byteArrayOf(0x14, version.toByte(), caps.toByte())
    }

    data object Stop : OmiCommand {
        override val bytes = byteArrayOf(0x03)
    }

    companion object {
        /** The clock write: epoch seconds, little-endian, to `OmiGatt.timeWrite`. */
        fun clock(unixMillis: Long): ByteArray {
            val seconds = (unixMillis / 1000).coerceIn(0, 0xFFFF_FFFFL)
            return ByteArray(4) { (seconds shr (8 * it)).toByte() }
        }
    }
}

/** The ring's numbers: records `read until write` are held, the oldest first. `custody` is null before 3.0.24, whose
 * INFO is 31 bytes. */
data class OmiRingInfo(
    val read: Long,
    val write: Long,
    val capacity: Long,
    val dropped: Long,
    val custody: OmiCustody? = null,
) {
    /** The ring's id when the firmware vouches for it: ADVANCE_ID checks it, and a new one is a new flash life. */
    val ringId: Long? get() = custody?.takeIf { it.caps and OmiCustody.RING_ID_CAP != 0 }?.ringId

    /** Whether the Omi goes on writing its ring while a phone holds the link and streams live audio. An older one
     * drops audio unless subscribed (`transport.c`, `pusher`, read at 3.0.20, 3.0.21, 3.0.23, 3.0.24 and 3.0.26). */
    val recordsWhileHeld: Boolean get() = ringId != null && custody!!.supportsLivePersist

    /** Whether this ring is not the one the phone's flash life holds (`lastSeq`, `ringId` from `PendantStore`): a new id, or
     * a write number at or below the newest record stored (a cleared ring restarts at 0). */
    fun startsNewLife(lastSeq: Long, storedRingId: Long?) =
        (ringId != null && ringId != storedRingId) || write <= lastSeq
}

/** INFO's custody tail (`custody.h`): capability bits, the contract version, and a random id the ring takes anew
 * whenever it is cleared. The id is unsigned on the wire; a Long keeps its bits. */
data class OmiCustody(val caps: Int, val version: Int, val ringId: Long) {
    val supportsLivePersist: Boolean get() = caps and LIVE_PERSIST_CAP != 0

    companion object {
        /** `OMI_CAP_LIVE_PERSIST`: live audio is also written to the offline ring while streaming. */
        const val LIVE_PERSIST_CAP = 0x02

        /** `OMI_CAP_RING_ID`: `ringId` is real and ADVANCE_ID checks it. */
        const val RING_ID_CAP = 0x08

        /** `OMI_CAP_SUPPORTED_MASK` for contract version 1. */
        const val SUPPORTED_MASK = 0x0F

        const val CONTRACT_VERSION = 1
    }
}

/** One notification on `OmiGatt.storageControl`: an opcode byte, then its payload, numbers big-endian. */
sealed interface OmiNotification {
    /** `grantedCaps` is present only on an exact 3-byte `CUSTODY_ENABLE` ACK (`[0x01, status, grantedCaps]`). */
    data class Ack(val status: Int, val grantedCaps: Int? = null) : OmiNotification

    data class Info(val info: OmiRingInfo) : OmiNotification

    /** Record bytes, not aligned to records. */
    class Data(val bytes: ByteArray) : OmiNotification

    data class Done(val status: Int, val next: Long) : OmiNotification

    /** A read begins at `start`: the next data byte is that record's first. */
    data class ReadBegin(val start: Long, val count: Long) : OmiNotification

    /** Live batch committed to the SD ring (`0x06`, 19 bytes: `ring_id`, `ring_seq`, `live_index`). */
    data class LiveMark(val ringId: Long, val ringSeq: Long, val liveIndex: Int) : OmiNotification

    companion object {
        fun decode(bytes: ByteArray): OmiNotification {
            val op = bytes.firstOrNull()?.toInt() ?: throw ProtocolException("empty notification")
            fun need(size: Int) {
                if (bytes.size < size) throw ProtocolException("truncated opcode $op")
            }
            return when (op) {
                0x01 -> {
                    need(2)
                    val granted = if (bytes.size == 3) bytes[2].toInt() and 0xFF else null
                    Ack(bytes[1].toInt() and 0xFF, granted)
                }
                0x02 -> {
                    need(31)
                    val custody = if (bytes.size >= 41) {
                        OmiCustody(bytes[31].toInt() and 0xFF, bytes[32].toInt() and 0xFF, uint(bytes, 33, 8))
                    } else {
                        null
                    }
                    Info(
                        OmiRingInfo(uint(bytes, 1, 8), uint(bytes, 9, 8), uint(bytes, 17, 4), uint(bytes, 21, 8), custody),
                    )
                }
                0x03 -> Data(bytes.copyOfRange(1, bytes.size))
                0x04 -> {
                    need(10)
                    Done(bytes[1].toInt() and 0xFF, uint(bytes, 2, 8))
                }
                0x05 -> {
                    need(13)
                    ReadBegin(uint(bytes, 1, 8), uint(bytes, 9, 4))
                }
                0x06 -> {
                    if (bytes.size != 19) throw ProtocolException("truncated opcode 6")
                    val liveIndex = ((bytes[17].toInt() and 0xFF) shl 8) or (bytes[18].toInt() and 0xFF)
                    LiveMark(uint(bytes, 1, 8), uint(bytes, 9, 8), liveIndex)
                }
                else -> throw ProtocolException("unknown opcode $op")
            }
        }
    }
}

/** One ring record: a 4-byte big-endian UTC second, then 440 bytes of Opus frames packed as `[length][frame]...`. */
object OmiRecord {
    const val STAMP_SIZE = 4
    const val PAYLOAD_SIZE = 440
    const val SIZE = STAMP_SIZE + PAYLOAD_SIZE
    const val MAX_FRAME_SIZE = 255

    /** About the audio one holds: 5 frames of 20 ms, at the Omi's 32 kbps. For words on screen, never for a place in time. */
    const val MILLIS = 100L

    data class Packed(val records: List<ByteArray>, val rejected: Int)

    /** Losslessly packs `frames` into one or more 444-byte records by exact byte budget (`1 + frame.size`, preserving
     * the trailing zero terminator at `PAYLOAD_SIZE - 1`). Empty or oversized (`> 255`) frames are rejected explicitly. */
    fun pack(timestampSeconds: Long, frames: List<ByteArray>): Packed {
        val limit = PAYLOAD_SIZE - 1
        val stamp = timestampSeconds.coerceIn(0L, 0xFFFF_FFFFL)
        val records = mutableListOf<ByteArray>()
        var payload = ByteArray(PAYLOAD_SIZE)
        var used = 0
        var rejected = 0

        fun emit() {
            if (used == 0) return
            val record = ByteArray(SIZE)
            record[0] = (stamp shr 24).toByte()
            record[1] = (stamp shr 16).toByte()
            record[2] = (stamp shr 8).toByte()
            record[3] = stamp.toByte()
            payload.copyInto(record, destinationOffset = STAMP_SIZE)
            records += record
            payload = ByteArray(PAYLOAD_SIZE)
            used = 0
        }

        for (frame in frames) {
            if (frame.isEmpty() || frame.size > MAX_FRAME_SIZE || 1 + frame.size > limit) {
                rejected++
                continue
            }
            if (used + 1 + frame.size > limit) emit()
            payload[used++] = frame.size.toByte()
            frame.copyInto(payload, destinationOffset = used)
            used += frame.size
        }
        emit()
        return Packed(records, rejected)
    }

    /** Extracts 20 ms Opus frames from a 444-byte `OmiRecord` (`ring_protocol.dart` `parseAudioPayload`). */
    fun unpackFrames(record: ByteArray): List<ByteArray> {
        if (record.size != SIZE) throw ProtocolException("truncated record: ${record.size}")
        val frames = mutableListOf<ByteArray>()
        var offset = STAMP_SIZE
        while (offset < record.size - 1) {
            val length = record[offset].toInt() and 0xFF
            if (length == 0) {
                offset += 1
                continue
            }
            if (offset + 1 + length >= record.size) break
            frames += record.copyOfRange(offset + 1, offset + 1 + length)
            offset += length + 1
        }
        return frames
    }
}

/** Reassembles live Opus frames from `OmiGatt.audioData` (`transport.c`: `[packet_id u16 LE, frag_idx u8, payload...]`). */
class OmiLiveAudioReassembler {
    data class Result(val frames: List<ByteArray>, val droppedGap: Boolean)

    private var expectedPacketId: Int? = null
    private var expectedFragmentIndex: Int = 0
    private var currentFrame = ByteArray(0)

    fun accept(packet: ByteArray): Result {
        if (packet.size <= 3) return Result(emptyList(), droppedGap = false)
        val packetId = (packet[0].toInt() and 0xFF) or ((packet[1].toInt() and 0xFF) shl 8)
        val fragmentIndex = packet[2].toInt() and 0xFF
        val payload = packet.copyOfRange(3, packet.size)

        val frames = mutableListOf<ByteArray>()
        var droppedGap = false

        val expected = expectedPacketId
        if (expected != null && packetId != expected) {
            droppedGap = true
            currentFrame = ByteArray(0)
            expectedFragmentIndex = 0
        }
        expectedPacketId = (packetId + 1) and 0xFFFF

        when {
            fragmentIndex == 0 -> {
                if (currentFrame.isNotEmpty()) frames += currentFrame
                currentFrame = payload
                expectedFragmentIndex = 1
            }
            fragmentIndex == expectedFragmentIndex && currentFrame.isNotEmpty() -> {
                currentFrame += payload
                expectedFragmentIndex = (expectedFragmentIndex + 1) and 0xFF
            }
            else -> {
                droppedGap = true
                currentFrame = ByteArray(0)
                expectedFragmentIndex = 0
            }
        }
        return Result(frames, droppedGap)
    }

    fun flush(): ByteArray? {
        if (currentFrame.isEmpty()) return null
        val frame = currentFrame
        currentFrame = ByteArray(0)
        expectedFragmentIndex = 0
        return frame
    }
}

/** Rebuilds whole records from data notifications that split them anywhere. One per read: `begin` at its start. */
class OmiRecordStream {
    private var buffer = ByteArray(0)

    /** The ring number of the record the buffer starts with; null before a read began. */
    private var next: Long? = null

    fun begin(start: Long) {
        buffer = ByteArray(0)
        next = start
    }

    /** The records `bytes` completes, each with its ring number. Bytes before a read began are dropped. */
    fun append(bytes: ByteArray): List<Pair<Long, ByteArray>> {
        var seq = next ?: return emptyList()
        buffer += bytes
        val records = mutableListOf<Pair<Long, ByteArray>>()
        var offset = 0
        while (buffer.size - offset >= OmiRecord.SIZE) {
            records += seq to buffer.copyOfRange(offset, offset + OmiRecord.SIZE)
            offset += OmiRecord.SIZE
            seq += 1
        }
        buffer = buffer.copyOfRange(offset, buffer.size)
        next = seq
        return records
    }
}

/** The ring's statuses the drain tells apart (`storage.c`). */
object OmiStatus {
    /** The SD card isn't mounted, 5 s after it was asked. */
    const val STORAGE_NOT_READY = 9

    /** ADVANCE_ID named another ring: it was cleared since the read, and nothing was freed. */
    const val RING_ID_MISMATCH = 11
}

class ProtocolException(message: String) : Exception(message)

internal fun bigEndian(value: Long) = ByteArray(8) { (value shr (56 - 8 * it)).toByte() }

/** An unsigned big-endian number of `size` bytes at `offset`. */
internal fun uint(bytes: ByteArray, offset: Int, size: Int): Long =
    (offset until offset + size).fold(0L) { acc, i -> acc shl 8 or (bytes[i].toLong() and 0xFF) }
