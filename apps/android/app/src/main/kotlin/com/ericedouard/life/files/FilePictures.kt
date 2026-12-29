package com.ericedouard.life.files

import android.graphics.ImageDecoder
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Small pictures drawn lately: a row scrolled back into view draws its photo at once. */
private val drawn = LruCache<String, ImageBitmap>(40)

/** The small picture of `file`, for a tile; null until it is read, and for what this phone cannot draw. `id` names its bytes. */
@Composable
internal fun smallPicture(id: String, cache: Boolean = true, file: suspend () -> File?): ImageBitmap? {
    // Another file starts over: a tile never keeps the last one's photo.
    val picture by key(id, cache) {
        produceState(if (cache) drawn[id] else null) {
            if (value == null) {
                value = file()?.let { small(it) }?.also { if (cache) drawn.put(id, it) }
            }
        }
    }
    return picture
}

private suspend fun small(file: File): ImageBitmap? = withContext(Dispatchers.IO) {
    try {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            val (width, height) = FileIntake.within(info.size.width, info.size.height, SMALL_EDGE)
            decoder.setTargetSize(width, height)
        }.asImageBitmap()
    } catch (_: IOException) {
        null
    }
}

private const val SMALL_EDGE = 512
