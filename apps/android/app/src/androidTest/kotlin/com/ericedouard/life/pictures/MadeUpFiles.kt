package com.ericedouard.life.pictures

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.provider.MediaStore
import java.io.ByteArrayOutputStream

/** A made-up photo and a made-up note, as the phone's own library and Downloads give them to a share. */
object MadeUpFiles {
    /** A sun over a hill. */
    val photo: ByteArray by lazy {
        val picture = Bitmap.createBitmap(1600, 1200, Bitmap.Config.ARGB_8888)
        Canvas(picture).run {
            drawColor(Color.rgb(150, 190, 220))
            drawCircle(1100f, 380f, 160f, Paint().apply { color = Color.rgb(250, 210, 90) })
            drawCircle(500f, 1500f, 900f, Paint().apply { color = Color.rgb(80, 130, 90) })
        }
        ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
    }

    private var kept: List<Uri>? = null

    /** Kept once: a second one would get another name. */
    fun shared(context: Context): List<Uri> = kept ?: listOf(
        keep(context, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "Hill.jpg", "image/jpeg", photo),
        keep(context, MediaStore.Downloads.EXTERNAL_CONTENT_URI, "Boiler quote.txt", "text/plain", "One boiler, 1,200 euros. ".repeat(90).toByteArray()),
    ).also { kept = it }

    private fun keep(context: Context, home: Uri, name: String, type: String, bytes: ByteArray): Uri {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
        }
        val uri = context.contentResolver.insert(home, values)!!
        context.contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
        return uri
    }
}
