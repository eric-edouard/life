package com.ericedouard.life.pendant

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.content.Context
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout

/** One Bluetooth connection to a pendant, its services known. Every call throws once the link is lost, or once the
 * pendant leaves it unanswered. GATT operations are serialized through [gattOp]: Android runs one GATT operation at a time. */
@SuppressLint("MissingPermission") // The service runs only once BLUETOOTH_SCAN and BLUETOOTH_CONNECT are granted.
class GattLink private constructor(private val gatt: BluetoothGatt, private val events: GattEvents) : AutoCloseable {
    private val gattOp = Mutex()

    suspend fun write(service: UUID, characteristic: UUID, bytes: ByteArray) = gattOp.withLock {
        written {
            gatt.writeCharacteristic(find(service, characteristic), bytes, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
        }
    }

    /** The value of `characteristic`; null when the pendant has none, or refuses. */
    suspend fun read(service: UUID, characteristic: UUID): ByteArray? = gattOp.withLock {
        val found = gatt.getService(service)?.getCharacteristic(characteristic) ?: return@withLock null
        events.forgetReads()
        if (gatt.readCharacteristic(found)) events.awaitRead() else null
    }

    /** What `characteristic` notifies comes from `notification` from now on. */
    suspend fun subscribe(service: UUID, characteristic: UUID) = gattOp.withLock {
        events.notificationCharacteristics.add(characteristic)
        try {
            subscribeLocked(service, characteristic)
        } catch (e: Throwable) {
            events.notificationCharacteristics.remove(characteristic)
            throw e
        }
    }

    /** Subscribes `characteristic` directly to `heard`; throws if missing or descriptor write fails. */
    suspend fun subscribeWithListener(service: UUID, characteristic: UUID, heard: (ByteArray) -> Unit) = gattOp.withLock {
        events.listeners[characteristic] = heard
        try {
            subscribeLocked(service, characteristic)
        } catch (e: Throwable) {
            events.listeners.remove(characteristic)
            throw e
        }
    }

    /** Best-effort unsubscribe and listener removal for `characteristic` (never leaves dangling callback). */
    suspend fun unsubscribe(service: UUID, characteristic: UUID) {
        events.listeners.remove(characteristic)
        events.notificationCharacteristics.remove(characteristic)
        gattOp.withLock {
            val found = gatt.getService(service)?.getCharacteristic(characteristic) ?: return@withLock
            gatt.setCharacteristicNotification(found, false)
            val descriptor = found.getDescriptor(CLIENT_CONFIG) ?: return@withLock
            runCatching {
                written { gatt.writeDescriptor(descriptor, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE) }
            }
        }
    }

    /** What `characteristic` notifies goes to `heard` alone, on Android's own thread. Nothing comes where the pendant has none, or
     * refuses: that costs no copy its link. */
    suspend fun hear(service: UUID, characteristic: UUID, heard: (ByteArray) -> Unit) = gattOp.withLock {
        if (gatt.getService(service)?.getCharacteristic(characteristic)?.getDescriptor(CLIENT_CONFIG) == null) return@withLock
        events.listeners[characteristic] = heard
        try {
            subscribeLocked(service, characteristic)
        } catch (e: IllegalStateException) {
            // Left unanswered, a late answer would be taken for the next write's: the link starts over.
            if (e is CancellationException) throw e
            events.listeners.remove(characteristic)
        }
    }

    private suspend fun subscribeLocked(service: UUID, characteristic: UUID) {
        val found = find(service, characteristic)
        val descriptor = found.getDescriptor(CLIENT_CONFIG)
            ?: throw ProtocolException("the pendant has no CCCD on $characteristic")
        gatt.setCharacteristicNotification(found, true)
        written { gatt.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) }
    }

    suspend fun notification(): ByteArray = events.awaitNotification()

    /** Every notification as it comes, however long that takes; closed when the link is lost. */
    val notifications: ReceiveChannel<ByteArray> get() = events.notifications

    /** Runs `block` while the link is up; throws as soon as it is lost. */
    suspend fun <T> whileUp(block: suspend () -> T): T = events.whileUp(block)

    override fun close() {
        gatt.disconnect()
        gatt.close()
    }

    private suspend fun written(start: () -> Int) {
        val started = start()
        check(started == BluetoothStatusCodes.SUCCESS) { "Bluetooth refused a write: $started" }
        val status = events.awaitWrite()
        check(status == BluetoothGatt.GATT_SUCCESS) { "a write failed: $status" }
    }

    private fun find(service: UUID, characteristic: UUID) = gatt.getService(service)?.getCharacteristic(characteristic)
        ?: throw ProtocolException("the pendant has no $characteristic")

    companion object {
        private val CLIENT_CONFIG: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        private const val REPLY_MILLIS = 15_000L

        /**
         * Connects to the pendant at `address`, waiting as long as it is out of range. Nothing scans meanwhile: a
         * pending connect (`autoConnect`) is the Bluetooth controller's own wait, and the phone sleeps through it.
         */
        suspend fun open(context: Context, address: String, kind: PendantKind, onConnected: () -> Unit): GattLink {
            val adapter = context.getSystemService(BluetoothManager::class.java).adapter
            val device = when (kind) {
                // A random static address. The stack must be told: it may have forgotten the device since.
                PendantKind.Omi -> adapter.getRemoteLeDevice(address, BluetoothDevice.ADDRESS_TYPE_RANDOM)
                // It answers only a phone it is bonded with, whose stack knows its address.
                PendantKind.Limitless -> adapter.bondedDevices.firstOrNull { it.address.equals(address, ignoreCase = true) }
                    // Going off, Bluetooth lists no bond at all: that is no bond lost.
                    ?: throw if (adapter.isEnabled) BondLost() else LinkLost()
            }
            val events = GattEvents(REPLY_MILLIS)
            val gatt = device.connectGatt(context, true, Callback(events, onConnected), BluetoothDevice.TRANSPORT_LE)
                ?: error("Bluetooth is off")
            try {
                events.awaitConnected()
                gatt.requestMtu(517)
                events.await<GattEvents.Event.Mtu>()
                gatt.discoverServices()
                events.await<GattEvents.Event.Discovered>()
                return GattLink(gatt, events)
            } catch (e: Throwable) {
                gatt.disconnect()
                gatt.close()
                throw e
            }
        }
    }

    private class Callback(private val events: GattEvents, private val onConnected: () -> Unit) : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, state: Int) {
            if (state == BluetoothProfile.STATE_CONNECTED) {
                onConnected()
                events.onEvent(GattEvents.Event.Connected)
            } else if (state == BluetoothProfile.STATE_DISCONNECTED) events.onLost()
        }

        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) = events.onEvent(GattEvents.Event.Mtu)

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) = events.onEvent(GattEvents.Event.Discovered)

        override fun onCharacteristicWrite(gatt: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) = events.onWrite(status)

        override fun onCharacteristicRead(gatt: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray, status: Int) =
            events.onRead(value.takeIf { status == BluetoothGatt.GATT_SUCCESS })

        override fun onDescriptorWrite(gatt: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) = events.onWrite(status)

        override fun onCharacteristicChanged(gatt: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) =
            events.onNotification(value, c.uuid)
    }
}

/**
 * Separates GATT write completions from characteristic notifications so an incoming notification arriving before
 * `onCharacteristicWrite` is never discarded, while a disconnect closes every channel to unblock any active wait.
 */
internal class GattEvents(private val timeoutMillis: Long) {
    private val lifecycle = Channel<Event>(Channel.UNLIMITED)
    private val writes = Channel<Int>(Channel.UNLIMITED)
    private val reads = Channel<ByteArray?>(Channel.UNLIMITED)
    val notifications = Channel<ByteArray>(Channel.UNLIMITED)
    private val lost = CompletableDeferred<Nothing>()

    sealed interface Event {
        data object Connected : Event

        data object Mtu : Event

        data object Discovered : Event
    }

    fun onEvent(event: Event) {
        lifecycle.trySend(event)
    }

    fun onWrite(status: Int) {
        writes.trySend(status)
    }

    fun onRead(value: ByteArray?) {
        reads.trySend(value)
    }

    /** What hears one characteristic by itself: its notifications are no answer to a command. */
    val listeners = ConcurrentHashMap<UUID, (ByteArray) -> Unit>()

    /** Characteristics explicitly subscribed via `subscribe()` whose notifications route to `notifications`. */
    val notificationCharacteristics: MutableSet<UUID> = ConcurrentHashMap.newKeySet()

    fun onNotification(bytes: ByteArray, from: UUID? = null) {
        val listener = from?.let(listeners::get)
        when {
            listener != null -> listener(bytes)
            from == null || from in notificationCharacteristics -> notifications.trySend(bytes)
        }
    }

    fun onLost() {
        lifecycle.close(LinkLost())
        writes.close(LinkLost())
        reads.close(LinkLost())
        notifications.close(LinkLost())
        lost.completeExceptionally(LinkLost())
    }

    /** However long the pendant takes to come in range. */
    suspend fun awaitConnected() {
        while (lifecycle.receive() != Event.Connected) Unit
    }

    suspend inline fun <reified T : Event> await(): T = withTimeout(timeoutMillis) {
        var event = lifecycle.receive()
        while (event !is T) event = lifecycle.receive()
        event
    }

    suspend fun awaitWrite(): Int = withTimeout(timeoutMillis) { writes.receive() }

    /** An answer that came too late for its read is never taken for the next one's. */
    fun forgetReads() {
        while (reads.tryReceive().isSuccess) Unit
    }

    suspend fun awaitRead(): ByteArray? = withTimeout(timeoutMillis) { reads.receive() }

    suspend fun awaitNotification(): ByteArray = withTimeout(timeoutMillis) { notifications.receive() }

    suspend fun <T> whileUp(block: suspend () -> T): T = coroutineScope {
        val watch = launch { lost.await() }
        block().also { watch.cancel() }
    }
}

class LinkLost : Exception("the pendant disconnected")

/** This phone's bond with the Limitless Pendant is gone: it was unpaired, here or by pairing it with another device. */
class BondLost : Exception("the phone holds no bond with the pendant")
