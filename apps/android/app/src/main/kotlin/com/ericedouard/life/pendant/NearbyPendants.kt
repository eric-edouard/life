package com.ericedouard.life.pendant

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.ParcelUuid
import java.util.UUID
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** The service each model advertises, and so how it is known. */
internal val PendantKind.service: UUID
    get() = when (this) {
        PendantKind.Omi -> OmiGatt.audioService
        PendantKind.Limitless -> LimitlessGatt.service
    }

/** The pendants in range, for him to choose his: only this scans, and only while he looks. */
@SuppressLint("MissingPermission")
fun nearbyPendants(context: Context) = callbackFlow<HeardPendant> {
    val scanner = context.getSystemService(BluetoothManager::class.java).adapter.bluetoothLeScanner
        ?: error("Bluetooth is off")
    val callback = object : ScanCallback() {
        override fun onScanResult(type: Int, result: ScanResult) {
            val services = result.scanRecord?.serviceUuids.orEmpty().map { it.uuid }
            val kind = PendantKind.entries.firstOrNull { it.service in services } ?: return
            trySend(HeardPendant(kind, result.device.address, result.scanRecord?.deviceName?.trim()?.ifEmpty { null }, result.rssi))
        }

        override fun onScanFailed(errorCode: Int) { close(IllegalStateException("Scan failed")) }
    }
    scanner.startScan(
        PendantKind.entries.map { ScanFilter.Builder().setServiceUuid(ParcelUuid(it.service)).build() },
        ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
        callback,
    )
    awaitClose { runCatching { scanner.stopScan(callback) } }
}

/** Whether Bluetooth is on, as it changes. */
fun isBluetoothOn(context: Context) = callbackFlow {
    // Outlives a Service destroyed before `awaitClose` runs asynchronously.
    val app = context.applicationContext
    val adapter = app.getSystemService(BluetoothManager::class.java).adapter
    val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            trySend(adapter.isEnabled)
        }
    }
    app.registerReceiver(receiver, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
    send(adapter.isEnabled)
    awaitClose { app.unregisterReceiver(receiver) }
}.distinctUntilChanged()

/**
 * Bonds with the Limitless Pendant he just picked: it answers nobody else, and takes one bond at a time. An Omi needs none.
 * Returns once Android is through, bonded or not: without a bond the link says so (`BondLost`).
 */
@SuppressLint("MissingPermission")
suspend fun bond(context: Context, address: String) {
    // Just scanned, so Android knows what kind of address it is.
    val device = context.getSystemService(BluetoothManager::class.java).adapter.getRemoteDevice(address)
    if (device.bondState == BluetoothDevice.BOND_BONDED) return
    withTimeoutOrNull(BOND_MILLIS) {
        callbackFlow {
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    val whose = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                    if (whose?.address != address) return
                    val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.BOND_NONE)
                    if (state != BluetoothDevice.BOND_BONDING) trySend(Unit)
                }
            }
            // The activity may be destroyed while the bond is under way.
            val app = context.applicationContext
            app.registerReceiver(receiver, IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED))
            if (!device.createBond() && device.bondState != BluetoothDevice.BOND_BONDING) send(Unit)
            awaitClose { app.unregisterReceiver(receiver) }
        }.first()
    }
}

private const val BOND_MILLIS = 30_000L
