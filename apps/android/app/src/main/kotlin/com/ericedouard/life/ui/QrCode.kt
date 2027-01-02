package com.ericedouard.life.ui

import android.app.Activity
import android.content.pm.PackageManager
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import com.google.zxing.BarcodeFormat
import com.google.zxing.WriterException
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter

/** `text` as a QR code's squares, with the white room around it a camera needs. Null: too long for one. */
fun qrSquares(text: String): BitMatrix? = try {
    // Asked for no size, it gives one point per square.
    QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0)
} catch (_: WriterException) {
    null
}

/** Black on white in dark mode too: many cameras read nothing else. */
@Composable
fun QrCode(squares: BitMatrix, says: String, modifier: Modifier = Modifier) {
    val painter = remember(squares) {
        val points = IntArray(squares.width * squares.height) {
            if (squares.get(it % squares.width, it / squares.width)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
        }
        val bitmap = createBitmap(squares.width, squares.height)
        bitmap.setPixels(points, 0, squares.width, 0, 0, squares.width, squares.height)
        BitmapPainter(bitmap.asImageBitmap(), filterQuality = FilterQuality.None)
    }
    Image(painter, contentDescription = says, modifier.widthIn(max = 280.dp).fillMaxWidth().aspectRatio(1f))
}

/** Google's scanner, once, for any QR code of Life's. */
internal fun scanQrCode(activity: Activity, found: (String) -> Unit, failed: () -> Unit) {
    if (isPlayServicesOff(activity)) return failed()
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(activity, options).startScan()
        .addOnSuccessListener { found(it.rawValue.orEmpty()) }
        .addOnFailureListener { failed() }
}

/** Installed but switched off: Google's scanner then waits for them for good and says nothing. Missing, it fails by itself. */
private fun isPlayServicesOff(activity: Activity) = try {
    !activity.packageManager.getApplicationInfo("com.google.android.gms", 0).enabled
} catch (_: PackageManager.NameNotFoundException) {
    false
}
