package com.ericedouard.life.pendant

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.ParcelUuid
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow

const val SCAN_MILLIS = 30_000L

/** The Omis in range, for him to choose his: only this scans, and only while he looks. */
@SuppressLint("MissingPermission")
fun nearbyOmis(context: Context) = callbackFlow<BluetoothDevice> {
    val scanner = context.getSystemService(BluetoothManager::class.java).adapter.bluetoothLeScanner
        ?: error("Bluetooth is off")
    val callback = object : ScanCallback() {
        override fun onScanResult(type: Int, result: ScanResult) { trySend(result.device) }
        override fun onScanFailed(errorCode: Int) { close(IllegalStateException("Scan failed")) }
    }
    scanner.startScan(
        listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(OmiGatt.audioService)).build()),
        ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
        callback,
    )
    awaitClose { runCatching { scanner.stopScan(callback) } }
}
