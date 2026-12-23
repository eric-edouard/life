package com.ericedouard.life.pairing

import android.app.Activity
import android.widget.Toast
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

/** `close` leaves the sheet, once paired. */
@Composable
fun PairingRoute(store: PairingStore, model: PairingModel, close: () -> Unit) {
    val status by store.status.collectAsStateWithLifecycle()
    val activity = LocalActivity.current
    PairingSheet(status, model, scan = { activity?.let { scan(it, model) } }, paired = { model.dismiss(); close() })
}

/** Google's scanner, open again after a code that is not Life's. */
private fun scan(activity: Activity, model: PairingModel) {
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(activity, options).startScan()
        .addOnSuccessListener { code ->
            if (model.offer(code.rawValue.orEmpty())) return@addOnSuccessListener
            model.problem = "That isn’t a Life pairing code"
            Toast.makeText(activity, model.problem, Toast.LENGTH_SHORT).show()
            scan(activity, model)
        }
        .addOnFailureListener { model.problem = "The scanner did not open. Paste the pairing link instead." }
}
