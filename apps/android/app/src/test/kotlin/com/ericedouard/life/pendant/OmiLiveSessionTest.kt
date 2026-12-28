package com.ericedouard.life.pendant

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.settings.phone.PhoneSettings
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * Pure JVM tests for Order V3 (`C24`, `C25`), mirroring iOS `OmiDrainTests` (custody & legacy live suites)
 * and `OmiReconnectTests`: custody negotiation after drain + ACKs, capability-driven mode selection,
 * pre-custody subscribe-after-INFO & disk-before-observer persistence, storage/subscribe failure teardown,
 * frame rescue on end, band separation across reconnect, and connection-scoped waits.
 */
class OmiLiveSessionTest {
    @get:Rule val folder = TemporaryFolder()

    private class FakeLiveOmi(
        var ringId: Long? = null,
        var caps: Int = if (ringId != null) OmiCustody.SUPPORTED_MASK else 0,
        var firmwareVersion: String? = if (ringId != null) "3.0.24" else "3.0.21",
    ) : OmiDevice {
        enum class CustodyReply { GrantFull, Reject, TwoByteAck, GrantWithoutLivePersist, Drop }

        private val records = sortedMapOf<Long, ByteArray>()
        private val notifications = Channel<OmiNotification>(Channel.UNLIMITED)
        var read = 0L
        var write = 0L
        var custodyReply: CustodyReply = CustodyReply.GrantFull
        var failSubscribe = false
        var holdAdvances = false
        var dropAfterRecords: Int? = null
        val heldAdvances = mutableListOf<OmiCommand>()
        val events = CopyOnWriteArrayList<String>()
        val sent = CopyOnWriteArrayList<OmiCommand>()
        val freed get() = sent.mapNotNull { (it as? OmiCommand.Advance)?.to ?: (it as? OmiCommand.AdvanceId)?.to }
        var liveSubscriptions = 0
        var liveUnsubscriptions = 0
        @Volatile var isLiveSubscribed = false
        @Volatile private var audioCallback: ((ByteArray) -> Unit)? = null
        @Volatile private var buttonCallback: (() -> Unit)? = null
        private var nextPacketId = 0

        var onSend: suspend (OmiCommand) -> Unit = {}

        fun record(count: Int, bytes: (Long) -> ByteArray = { omiRecord(it) }) {
            repeat(count) {
                records[write] = bytes(write)
                write++
            }
        }

        fun releaseHeldAdvances() {
            holdAdvances = false
            val pending = heldAdvances.toList()
            heldAdvances.clear()
            for (cmd in pending) {
                when (cmd) {
                    is OmiCommand.AdvanceId -> {
                        val status = if (cmd.ringId != ringId) OmiStatus.RING_ID_MISMATCH
                        else if (cmd.to in read..write) 0.also { free(cmd.to) } else 10
                        notifications.trySend(OmiNotification.Ack(status))
                    }
                    is OmiCommand.Advance -> {
                        val status = if (cmd.to in read..write) 0.also { free(cmd.to) } else 10
                        notifications.trySend(OmiNotification.Ack(status))
                    }
                    else -> {}
                }
            }
        }

        fun sendLiveFrame(frame: ByteArray) {
            val id = nextPacketId++ and 0xFFFF
            val pkt = byteArrayOf((id and 0xFF).toByte(), ((id shr 8) and 0xFF).toByte(), 0) + frame
            audioCallback?.invoke(pkt)
        }

        fun sendRawLivePacket(packet: ByteArray) {
            audioCallback?.invoke(packet)
        }

        fun sendLiveMark(ringSeq: Long = write, liveIndex: Int = 0) {
            notifications.trySend(OmiNotification.LiveMark(ringId ?: 0L, ringSeq, liveIndex))
        }

        fun sendRawNotification(note: OmiNotification) {
            notifications.trySend(note)
        }

        fun sendSingleTap() {
            buttonCallback?.invoke()
        }

        fun dropLink() {
            notifications.close(LinkLost())
        }

        private fun free(to: Long) {
            records.headMap(to).clear()
            read = to
        }

        override suspend fun setClock(unixMillis: Long) {
            events += "clock"
        }

        override suspend fun battery() = OmiBattery(84, false)
        override suspend fun firmware() = firmwareVersion
        override suspend fun model() = "Omi CV 1"

        override suspend fun startLiveAudio(onPacket: (ByteArray) -> Unit) {
            events += "subscribe_live"
            liveSubscriptions++
            if (failSubscribe) throw ProtocolException("subscribe refused")
            audioCallback = onPacket
            isLiveSubscribed = true
        }

        override suspend fun stopLiveAudio() {
            events += "unsubscribe_live"
            liveUnsubscriptions++
            audioCallback = null
            isLiveSubscribed = false
        }

        override suspend fun startButtonTaps(onTap: () -> Unit) {
            buttonCallback = onTap
        }

        override suspend fun send(command: OmiCommand) {
            sent += command
            onSend(command)
            when (command) {
                OmiCommand.Info -> {
                    events += "info"
                    val custody = ringId?.let { OmiCustody(caps, OmiCustody.CONTRACT_VERSION, it) }
                    notifications.trySend(OmiNotification.Info(OmiRingInfo(read, write, 10_000, 0, custody)))
                }
                is OmiCommand.Read -> {
                    events += "read:${command.from}"
                    if (command.from !in read..write) {
                        notifications.trySend(OmiNotification.Ack(10))
                        return
                    }
                    val seqs = (command.from until minOf(write, command.from + (command.count ?: Int.MAX_VALUE))).toList()
                    notifications.trySend(OmiNotification.ReadBegin(command.from, seqs.size.toLong()))
                    val limit = dropAfterRecords
                    val toSend = if (limit != null) seqs.take(limit) else seqs
                    val bytes = toSend.map(records::getValue).fold(ByteArray(0), ByteArray::plus)
                    for (at in bytes.indices step 243) {
                        notifications.trySend(OmiNotification.Data(bytes.copyOfRange(at, minOf(at + 243, bytes.size))))
                    }
                    if (limit != null && limit < seqs.size) {
                        if (ringId == null) free(command.from + toSend.size)
                        notifications.close(LinkLost())
                        return
                    }
                    notifications.trySend(OmiNotification.Done(0, command.from + seqs.size))
                    if (ringId == null) free(command.from + seqs.size)
                }
                is OmiCommand.Advance -> {
                    events += "advance:${command.to}"
                    if (holdAdvances) { heldAdvances += command; return }
                    val status = if (command.to in read..write) 0.also { free(command.to) } else 10
                    notifications.trySend(OmiNotification.Ack(status))
                }
                is OmiCommand.AdvanceId -> {
                    events += "advance_id:${command.to}"
                    if (holdAdvances) { heldAdvances += command; return }
                    val status = if (command.ringId != ringId) OmiStatus.RING_ID_MISMATCH
                    else if (command.to in read..write) 0.also { free(command.to) } else 10
                    notifications.trySend(OmiNotification.Ack(status))
                }
                is OmiCommand.CustodyEnable -> {
                    events += "custody_enable"
                    when (custodyReply) {
                        CustodyReply.GrantFull -> notifications.trySend(OmiNotification.Ack(0, grantedCaps = OmiCustody.SUPPORTED_MASK))
                        CustodyReply.Reject -> notifications.trySend(OmiNotification.Ack(6))
                        CustodyReply.TwoByteAck -> notifications.trySend(OmiNotification.Ack(0, grantedCaps = null))
                        CustodyReply.GrantWithoutLivePersist -> notifications.trySend(OmiNotification.Ack(0, grantedCaps = 0x0D))
                        CustodyReply.Drop -> Unit
                    }
                }
                OmiCommand.Stop -> notifications.trySend(OmiNotification.Ack(0))
            }
        }

        override suspend fun next(): OmiNotification = notifications.receive()

        override suspend fun nextUntimed(): OmiNotification = notifications.receive()
    }

    private suspend fun waitUntil(timeoutMs: Long = 2_000L, condition: () -> Boolean) {
        withTimeout(timeoutMs) {
            while (!condition()) delay(10)
        }
    }

    private fun allOutboxPages(outbox: Outbox): List<Pair<Long, ByteArray>> =
        outbox.files().flatMap { Outbox.records(it).toList() }

    @Test fun codecHandlesCustodyEnableLiveMarkPackingAndReassembler() {
        assertEquals("14010f", OmiCommand.CustodyEnable().bytes.toHexString())
        assertEquals("03", OmiCommand.Stop.bytes.toHexString())

        assertEquals(OmiNotification.Ack(0, null), OmiNotification.decode(byteArrayOf(0x01, 0x00)))
        assertEquals(OmiNotification.Ack(0, 0x0F), OmiNotification.decode(byteArrayOf(0x01, 0x00, 0x0F)))

        val markBytes = byteArrayOf(0x06) + bigEndian(99L) + bigEndian(1234L) + byteArrayOf(0x01, 0x02)
        assertEquals(OmiNotification.LiveMark(99L, 1234L, 0x0102), OmiNotification.decode(markBytes))
        assertThrows(ProtocolException::class.java) { OmiNotification.decode(markBytes.copyOf(18)) }

        // Lossless packing & unpacking with multi-record split and explicit rejection of invalid frames.
        val frames = List(6) { idx -> ByteArray(100) { (idx + 1).toByte() } }
        val packed = OmiRecord.pack(1_760_000_000L, listOf(ByteArray(0)) + frames + listOf(ByteArray(256)))
        assertEquals(2, packed.rejected)
        assertEquals(2, packed.records.size)
        assertTrue(packed.records.all { it.size == OmiRecord.SIZE })
        val unpacked = packed.records.flatMap { OmiRecord.unpackFrames(it) }
        assertEquals(6, unpacked.size)
        for (i in frames.indices) assertArrayEquals(frames[i], unpacked[i])

        // Reassembler: multi-fragment frame, u16 wraparound, packet gap reset, and flush.
        val r = OmiLiveAudioReassembler()
        val f1a = r.accept(byteArrayOf(0xFE.toByte(), 0xFF.toByte(), 0, 1, 2))
        assertTrue(f1a.frames.isEmpty() && !f1a.droppedGap)
        val f1b = r.accept(byteArrayOf(0xFF.toByte(), 0xFF.toByte(), 1, 3, 4))
        assertTrue(f1b.frames.isEmpty() && !f1b.droppedGap)
        // Wraparound packet_id 0xFFFF -> 0x0000 with frag 0 completes frame 1.
        val f2 = r.accept(byteArrayOf(0x00, 0x00, 0, 9, 9))
        assertFalse(f2.droppedGap)
        assertEquals(1, f2.frames.size)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), f2.frames[0])
        // Packet gap drops pending frame and flags droppedGap.
        val gap = r.accept(byteArrayOf(0x05, 0x00, 0, 7, 8))
        assertTrue(gap.droppedGap)
        assertTrue(gap.frames.isEmpty())
        assertArrayEquals(byteArrayOf(7, 8), r.flush())
        assertNull(r.flush())
    }

    @Test fun custodyNegotiatesOnlyAfterAdvancesSettleAndStreamsWithoutWritingOutbox() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        var clock = 1_800_000_000_000L
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { clock }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = 42L).apply {
            record(10)
            holdAdvances = true
        }
        val batches = CopyOnWriteArrayList<OmiLiveAudioBatch>()
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val copies = OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }, { clock })
        val session = OmiLiveSession(
            address = "AA", store = store, outbox = outbox, alerts = alerts, copies = copies,
            stayAwake = {}, rest = {}, upload = {},
            onLiveAudio = { batches += it },
            pauseBetweenDrains = { wakeIdle.receive() },
            now = { clock },
            replyTimeoutMillis = 500L,
            idleFlushMillis = 60L,
        )

        val job = launch { runCatching { session.serve(omi) {} } }
        try {
            // While ADVANCE_ID is held, CUSTODY_ENABLE MUST NOT be sent and live audio MUST NOT subscribe.
            waitUntil { omi.heldAdvances.isNotEmpty() }
            assertFalse(omi.sent.any { it is OmiCommand.CustodyEnable })
            assertFalse(omi.isLiveSubscribed)
            assertFalse(store.status.value.isOmiLive)

            // Release ADVANCE_ID -> custody negotiates and subscribes.
            omi.releaseHeldAdvances()
            waitUntil { omi.isLiveSubscribed && store.status.value.isOmiLive }
            assertTrue(omi.sent.any { it is OmiCommand.CustodyEnable })
            val storedBeforeLive = outbox.count
            val freedBeforeLive = omi.freed.toList()

            // 26 frames -> 1 full 25-frame batch immediately + 1 trailing frame after idle flush.
            for (i in 0 until 26) omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))
            waitUntil { batches.size == 1 }
            assertEquals(0L, batches[0].pageIndex)
            assertEquals(OmiLiveSession.LIVE_BATCH_FRAMES, batches[0].packets.size)

            waitUntil { batches.size == 2 }
            assertEquals(1L, batches[1].pageIndex)
            assertEquals(1, batches[1].packets.size)

            // Packet gap jumps pageIndex by +2 so detector resets cleanly.
            omi.sendRawLivePacket(byteArrayOf(50, 0, 0, 0xB8.toByte(), 0x77))
            waitUntil { batches.size == 3 }
            assertEquals(3L, batches[2].pageIndex)

            // Custody live audio NEVER writes to Outbox and NEVER sends ADVANCE.
            assertEquals(storedBeforeLive, outbox.count)
            assertEquals(freedBeforeLive, omi.freed)
        } finally {
            omi.dropLink()
            job.join()
        }
    }

    @Test fun modeSelectionUsesInfoCapabilitiesNeverVersionStringAlone() = runBlocking {
        // 3.0.23 advertising OMI_CAP_LIVE_PERSIST + ringId takes Custody path.
        val store1 = PendantStore(FakePreferences())
        val outbox1 = Outbox(folder.newFolder("cap-custody"))
        val alerts1 = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi1 = FakeLiveOmi(ringId = 7L, caps = OmiCustody.SUPPORTED_MASK, firmwareVersion = "3.0.23").apply { record(3) }
        val wake1 = Channel<Unit>(Channel.CONFLATED)
        val s1 = OmiLiveSession(
            "AA", store1, outbox1, alerts1, OmiCopies("AA", store1, outbox1, alerts1, {}, {}, { 8L shl 30 }),
            {}, {}, {}, pauseBetweenDrains = { wake1.receive() }, replyTimeoutMillis = 500L,
        )
        val j1 = launch { runCatching { s1.serve(omi1) {} } }
        waitUntil { omi1.isLiveSubscribed }
        assertTrue("3.0.23 with LIVE_PERSIST cap must use CustodyEnable", omi1.sent.any { it is OmiCommand.CustodyEnable })
        omi1.dropLink()
        j1.join()

        // 3.0.26 WITHOUT OMI_CAP_LIVE_PERSIST (0x0D) takes PhonePersisted path and never sends CustodyEnable.
        val store2 = PendantStore(FakePreferences())
        val outbox2 = Outbox(folder.newFolder("cap-nocustody"))
        val alerts2 = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi2 = FakeLiveOmi(ringId = 7L, caps = 0x0D, firmwareVersion = "3.0.26").apply { record(3) }
        val wake2 = Channel<Unit>(Channel.CONFLATED)
        val s2 = OmiLiveSession(
            "BB", store2, outbox2, alerts2, OmiCopies("BB", store2, outbox2, alerts2, {}, {}, { 8L shl 30 }),
            {}, {}, {}, pauseBetweenDrains = { wake2.receive() }, replyTimeoutMillis = 500L,
        )
        val j2 = launch { runCatching { s2.serve(omi2) {} } }
        waitUntil { omi2.isLiveSubscribed }
        assertFalse("Missing LIVE_PERSIST cap must NOT send CustodyEnable", omi2.sent.any { it is OmiCommand.CustodyEnable })
        omi2.dropLink()
        j2.join()
    }

    @Test fun failedPartialOrTimedOutCustodyEnableNeverSubscribesAndDisconnects() = runBlocking {
        for (reply in listOf(
            FakeLiveOmi.CustodyReply.Reject,
            FakeLiveOmi.CustodyReply.TwoByteAck,
            FakeLiveOmi.CustodyReply.GrantWithoutLivePersist,
            FakeLiveOmi.CustodyReply.Drop,
        )) {
            val store = PendantStore(FakePreferences())
            val outbox = Outbox(folder.newFolder("custody-fail-${reply.name}"))
            val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
            val omi = FakeLiveOmi(ringId = 9L).apply {
                record(4)
                custodyReply = reply
            }
            val session = OmiLiveSession(
                "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
                {}, {}, {}, replyTimeoutMillis = 120L,
            )
            // serve() must return cleanly (disconnect/let go) without subscribing.
            withTimeout(2_000L) { session.serve(omi) {} }
            assertEquals("Failed custody ($reply) must never subscribe", 0, omi.liveSubscriptions)
            assertFalse(store.status.value.isOmiLive)
            assertEquals(4L, outbox.count)
        }
    }

    @Test fun liveSubscribeFailureUnsubscribesAndDisconnectsAfterDrain() = runBlocking {
        for (custody in listOf(true, false)) {
            val store = PendantStore(FakePreferences())
            val outbox = Outbox(folder.newFolder("sub-fail-$custody"))
            val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
            val omi = FakeLiveOmi(ringId = if (custody) 11L else null).apply {
                record(5)
                failSubscribe = true
            }
            val session = OmiLiveSession(
                "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
                {}, {}, {}, replyTimeoutMillis = 200L,
            )
            withTimeout(2_000L) { session.serve(omi) {} }
            assertFalse(omi.isLiveSubscribed)
            assertTrue("Must call stopLiveAudio on failed subscribe", omi.liveUnsubscriptions >= 1)
            assertFalse(store.status.value.isOmiLive)
            assertEquals("Offline drain still saved every record before disconnecting", 5L, outbox.count)
        }
    }

    @Test fun liveMarkTriggersFreshDrainWhenIdleAndCoalescesDuringActiveDrain() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = 15L).apply { record(5) }
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {}, pauseBetweenDrains = { wakeIdle.receive() }, replyTimeoutMillis = 500L,
        )
        val job = launch { runCatching { session.serve(omi) {} } }
        try {
            waitUntil { omi.isLiveSubscribed && outbox.count == 5L }

            // Idle LIVE_MARK drains 4 newly recorded items without disconnecting.
            omi.record(4)
            omi.sendLiveMark()
            waitUntil { outbox.count == 9L }
            assertEquals(listOf(5L, 9L), omi.freed)

            // LIVE_MARK arriving while ADVANCE_ID is held coalesces into a follow-up drain.
            omi.holdAdvances = true
            omi.record(3)
            omi.sendLiveMark()
            waitUntil { omi.heldAdvances.isNotEmpty() }
            omi.record(2)
            omi.sendLiveMark()
            omi.releaseHeldAdvances()
            waitUntil { outbox.count == 14L }
            assertTrue(omi.isLiveSubscribed)
        } finally {
            omi.dropLink()
            job.join()
        }
    }

    @Test fun ringModeSubscribesRightAfterInfoPersistsBeforeObserverAndNeverAdvancesLive() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        var clock = 1_800_000_000_000L
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { clock }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21").apply { record(10) }
        val batches = CopyOnWriteArrayList<OmiLiveAudioBatch>()
        val persistedBeforeObserver = AtomicBoolean(true)
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }, { clock }),
            {}, {}, {},
            onLiveAudio = { batch ->
                // Every frame handed to the detector MUST already be on disk in a disjoint band!
                if (outbox.count <= 10L) persistedBeforeObserver.set(false)
                batches += batch
            },
            pauseBetweenDrains = { wakeIdle.receive() },
            now = { clock },
            replyTimeoutMillis = 500L,
            idleFlushMillis = 60L,
            publishThrottleMillis = 0L,
        )
        val job = launch { runCatching { session.serve(omi) {} } }
        try {
            waitUntil { omi.isLiveSubscribed && outbox.count == 10L }
            // Subscribe MUST happen strictly after INFO and BEFORE READ!
            val infoIdx = omi.events.indexOf("info")
            val subIdx = omi.events.indexOf("subscribe_live")
            val readIdx = omi.events.indexOf("read:0")
            assertTrue("Expected info ($infoIdx) < subscribe_live ($subIdx) < read:0 ($readIdx) in ${omi.events}", infoIdx in 0 until subIdx && subIdx < readIdx)
            assertFalse("Ring mode must never send CustodyEnable", omi.sent.any { it is OmiCommand.CustodyEnable })
            val freedAfterOffline = omi.freed.toList()

            // Stream 26 frames across a backward wall-clock jump -> persisted under disjoint band, monotonic timestamps, zero ADVANCE.
            val first = clock
            for (i in 0 until 15) {
                omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))
                clock += 20
            }
            clock -= 10_000L
            for (i in 15 until 26) omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))

            waitUntil { batches.size >= 2 }
            assertTrue("Live records must be persisted on disk BEFORE observer hears them", persistedBeforeObserver.get())
            val batch = batches.first()
            assertEquals(first, batch.startMillis)
            // A quiet interval ending inside the first pack must exclude its first three frames.
            val audio = com.ericedouard.life.spokenask.SpokenAskLiveAudio({ false }, { false },
                { listOf(com.ericedouard.life.spokenask.QuietInterval("p", first, first + 55)) },
                { frames -> frames.map { it.last() }.toByteArray() })
            audio.append(batch.packets.mapIndexed { i, data ->
                com.ericedouard.life.spokenask.LiveOpusPacket(batch.startMillis + i * 20L, 0, 0, null, data)
            }, first + 500)
            val cut = audio.contiguousWindow(first, first + 100, "p")!!
            assertEquals(listOf<Byte>(3, 4), cut.ogg.toList())
            assertEquals("Live records must NEVER trigger ADVANCE", freedAfterOffline, omi.freed)

            val allPages = allOutboxPages(outbox)
            val offlineBands = allPages.take(10).map { Band.of(it.first) }.toSet()
            val livePages = allPages.drop(10)
            assertTrue("Expected >= 6 packed live records", livePages.size >= 6)
            assertTrue("Live band must be strictly disjoint from offline ring band", livePages.all { Band.of(it.first) !in offlineBands })
            val timestamps = livePages.map { uint(it.second, 0, 4) }
            assertEquals("Packed live timestamps stay monotonic across backward clock jump", timestamps.sorted(), timestamps)
        } finally {
            omi.dropLink()
            job.join()
        }
    }

    @Test fun ringModeWriteFailureNeverFiresObserverUnsubscribesAndDisconnects() = runBlocking {
        val store = PendantStore(FakePreferences())
        val failDisk = AtomicBoolean(false)
        val outbox = Outbox(folder.root) { _, channel ->
            if (failDisk.get()) throw IOException("disk full")
            channel.force(true)
        }
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21")
        val batches = CopyOnWriteArrayList<OmiLiveAudioBatch>()
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {},
            onLiveAudio = { batches += it },
            pauseBetweenDrains = { wakeIdle.receive() },
            replyTimeoutMillis = 500L,
            idleFlushMillis = 60L,
        )
        val job = launch { session.serve(omi) {} }
        waitUntil { omi.isLiveSubscribed }

        failDisk.set(true)
        for (i in 0 until 26) omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))

        // Must unsubscribe immediately and return from serve() so LinkKeeper disconnects!
        withTimeout(2_000L) { job.join() }
        assertFalse(omi.isLiveSubscribed)
        assertTrue(omi.liveUnsubscriptions >= 1)
        assertFalse(store.status.value.isOmiLive)
        assertTrue("Failed disk write must NEVER trigger wake detector", batches.isEmpty())
    }

    @Test fun ringModeTeardownRescuesBufferedLiveFramesToDisk() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21")
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {},
            pauseBetweenDrains = { wakeIdle.receive() },
            replyTimeoutMillis = 500L,
            idleFlushMillis = 60_000L, // Never fires naturally; teardown must rescue.
        )
        val job = launch { runCatching { session.serve(omi) {} } }
        waitUntil { omi.isLiveSubscribed }

        // 4 frames (below the 5-frame pack threshold), then drop link immediately.
        for (i in 0 until 4) omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))
        delay(20)
        omi.dropLink()
        withTimeout(2_000L) { job.join() }

        val pages = allOutboxPages(outbox)
        assertEquals("Teardown must rescue buffered frames into 1 OmiRecord", 1, pages.size)
        assertEquals(4, OmiRecord.unpackFrames(pages[0].second).size)
    }

    @Test fun interruptedDrainAcrossLiveAudioSeparatesEarlierLiveAndLaterOfflineBands() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val copies = OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 })

        // Connection 1: 10 offline records on 3.0.21, link drops after 3 while 6 live frames stream.
        val omi1 = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21").apply {
            record(10)
            dropAfterRecords = 3
        }
        val firstDropped = CompletableDeferred<Unit>()
        omi1.onSend = { cmd ->
            if (cmd is OmiCommand.Read) {
                for (i in 0 until 6) omi1.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte()))
                delay(30)
            }
        }
        val s1 = OmiLiveSession("AA", store, outbox, alerts, copies, {}, {}, {}, replyTimeoutMillis = 500L, idleFlushMillis = 60L)
        runCatching { s1.serve(omi1) {} }
        firstDropped.complete(Unit)

        // Connection 2: Omi recorded 5 more offline records (10..14) while disconnected and still has 3..9.
        val omi2 = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21").apply {
            record(15)
            // Mirror 3.0.21 already freeing 0..2 on delivery during connection 1.
            read = 3
        }
        val wake2 = Channel<Unit>(Channel.CONFLATED)
        val s2 = OmiLiveSession("AA", store, outbox, alerts, copies, {}, {}, {}, pauseBetweenDrains = { wake2.receive() }, replyTimeoutMillis = 500L)
        val j2 = launch { runCatching { s2.serve(omi2) {} } }
        waitUntil { omi2.isLiveSubscribed && omi2.freed.lastOrNull() == 15L }
        omi2.dropLink()
        j2.join()

        val pages = allOutboxPages(outbox)
        val baseBand = pages.minOf { Band.of(it.first) }
        val seq0to9 = pages.filter { Band.of(it.first) == baseBand }
        val livePages = pages.filter { Band.of(it.first) == baseBand + 1L }
        val seq10to14 = pages.filter { Band.of(it.first) == baseBand + 2L }

        assertEquals("Pre-live offline records 0..9 stay in original band", (0L..9L).toList(), seq0to9.map { Band.seq(it.first) }.sorted())
        assertTrue("Live records occupy disjoint middle band", livePages.isNotEmpty())
        assertEquals("Post-live offline records 10..14 land strictly above live band", (10L..14L).toList(), seq10to14.map { Band.seq(it.first) }.sorted())
        assertTrue(seq10to14.first().first > livePages.last().first)
    }

    @Test fun connectionScopedWaitsIgnoreStaleAnswersFromPreviousConnection() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val copies = OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 })

        // Connection 1 drops while awaiting CUSTODY_ENABLE ACK.
        val omi1 = FakeLiveOmi(ringId = 55L).apply {
            record(2)
            custodyReply = FakeLiveOmi.CustodyReply.Drop
        }
        val s1 = OmiLiveSession("AA", store, outbox, alerts, copies, {}, {}, {}, replyTimeoutMillis = 5_000L)
        val j1 = launch { runCatching { s1.serve(omi1) {} } }
        waitUntil { omi1.sent.any { it is OmiCommand.CustodyEnable } }
        omi1.dropLink()
        withTimeout(2_000L) { j1.join() }
        assertEquals(0, omi1.liveSubscriptions)

        // Connection 2 also drops CUSTODY_ENABLE reply — delivering a late valid ACK into Connection 1's transport
        // MUST NOT enable live streaming on Connection 2!
        val omi2 = FakeLiveOmi(ringId = 55L).apply {
            custodyReply = FakeLiveOmi.CustodyReply.Drop
        }
        val s2 = OmiLiveSession("AA", store, outbox, alerts, copies, {}, {}, {}, replyTimeoutMillis = 150L)
        val j2 = launch { s2.serve(omi2) {} }
        waitUntil { omi2.sent.any { it is OmiCommand.CustodyEnable } }
        omi1.sendRawNotification(OmiNotification.Ack(0, grantedCaps = OmiCustody.SUPPORTED_MASK))
        withTimeout(2_000L) { j2.join() }
        assertEquals("Stale ACK from connection 1 must never subscribe connection 2", 0, omi2.liveSubscriptions)
        assertFalse(store.status.value.isOmiLive)
    }

    @Test fun readerSurvivesIdlePastReplyTimeoutAndStillHandlesLiveMark() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = 21L).apply { record(2) }
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {}, pauseBetweenDrains = { wakeIdle.receive() }, replyTimeoutMillis = 80L, idleFlushMillis = 40L,
        )
        val job = launch { runCatching { session.serve(omi) {} } }
        try {
            waitUntil { omi.isLiveSubscribed && outbox.count == 2L }
            // Wait longer than replyTimeoutMillis with zero notifications: readerJob must stay alive.
            delay(200L)
            omi.record(3)
            omi.sendLiveMark()
            waitUntil(1_000L) { outbox.count == 5L }
            assertEquals(listOf(2L, 5L), omi.freed)
        } finally {
            omi.dropLink()
            withTimeout(2_000L) { job.join() }
        }
    }

    @Test fun linkLostInSubscribeOrCustodyIsRethrownNotSwallowed() = runBlocking {
        // 1. LinkLost during subscribeLive() must propagate out of serve() so LinkKeeper reconnects quickly.
        val store1 = PendantStore(FakePreferences())
        val outbox1 = Outbox(folder.newFolder("lost-sub"))
        val alerts1 = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val backing1 = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21").apply { record(2) }
        val omi1 = object : OmiDevice by backing1 {
            override suspend fun startLiveAudio(onPacket: (ByteArray) -> Unit) { throw LinkLost() }
        }
        val s1 = OmiLiveSession("AA", store1, outbox1, alerts1, OmiCopies("AA", store1, outbox1, alerts1, {}, {}, { 8L shl 30 }), {}, {}, {}, replyTimeoutMillis = 300L)
        val err1 = runCatching { withTimeout(2_000L) { s1.serve(omi1) {} } }.exceptionOrNull()
        assertTrue("Expected LinkLost from subscribeLive, got $err1", err1 is LinkLost)

        // 2. LinkLost during negotiateCustody() must propagate out of serve().
        val store2 = PendantStore(FakePreferences())
        val outbox2 = Outbox(folder.newFolder("lost-custody"))
        val alerts2 = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi2 = FakeLiveOmi(ringId = 33L).apply {
            record(1)
            onSend = { cmd -> if (cmd is OmiCommand.CustodyEnable) throw LinkLost() }
        }
        val s2 = OmiLiveSession("AA", store2, outbox2, alerts2, OmiCopies("AA", store2, outbox2, alerts2, {}, {}, { 8L shl 30 }), {}, {}, {}, replyTimeoutMillis = 300L)
        val err2 = runCatching { withTimeout(2_000L) { s2.serve(omi2) {} } }.exceptionOrNull()
        assertTrue("Expected LinkLost from negotiateCustody, got $err2", err2 is LinkLost)
    }

    @Test fun teardownDoesNotHangOnLatePacketIdleTimer() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21")
        val wakeIdle = Channel<Unit>(Channel.CONFLATED)
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {}, pauseBetweenDrains = { wakeIdle.receive() }, replyTimeoutMillis = 300L, idleFlushMillis = 60_000L,
        )
        val job = launch { runCatching { session.serve(omi) {} } }
        waitUntil { omi.isLiveSubscribed }
        // Send a burst right before disconnect so liveProcessorJob processes late packets during teardown.
        repeat(10) { i -> omi.sendLiveFrame(byteArrayOf(0xB8.toByte(), i.toByte())) }
        omi.dropLink()
        withTimeout(2_000L) { job.join() }
        assertFalse(store.status.value.isOmiLive)
    }

    @Test fun gattEventsDropsUnregisteredListenerNotifications() {
        val events = GattEvents(500L)
        val controlUuid = OmiGatt.storageControl
        val audioUuid = OmiGatt.audioData
        events.notificationCharacteristics.add(controlUuid)
        // Unregistered audioUuid notification must NOT leak into control channel.
        events.onNotification(byteArrayOf(0x01, 0x02), from = audioUuid)
        assertTrue(events.notifications.tryReceive().isFailure)
        // Registered controlUuid notification routes normally.
        events.onNotification(byteArrayOf(0x01, 0x00), from = controlUuid)
        assertArrayEquals(byteArrayOf(0x01, 0x00), events.notifications.tryReceive().getOrNull())
    }

    @Test fun afterDrainTrueExitsCleanlyThroughTeardownForUpdate() = runBlocking {
        val store = PendantStore(FakePreferences())
        val outbox = Outbox(folder.root)
        val alerts = PendantAlerts(FakePreferences(), PendantAlertsTest.Shade(), { true }, { PendantKind.Omi }, { 1_000L }) { PhoneSettings() }
        val omi = FakeLiveOmi(ringId = null, firmwareVersion = "3.0.21").apply { record(2) }
        var afterDrainCalls = 0
        val session = OmiLiveSession(
            "AA", store, outbox, alerts, OmiCopies("AA", store, outbox, alerts, {}, {}, { 8L shl 30 }),
            {}, {}, {},
            afterDrain = { afterDrainCalls++; true },
            replyTimeoutMillis = 300L,
        )
        withTimeout(2_000L) { session.serve(omi) {} }
        assertEquals(1, afterDrainCalls)
        assertEquals(2L, outbox.count)
        assertFalse(omi.isLiveSubscribed)
        assertTrue(omi.liveUnsubscriptions >= 1)
        assertFalse(store.status.value.isOmiLive)
    }
}
