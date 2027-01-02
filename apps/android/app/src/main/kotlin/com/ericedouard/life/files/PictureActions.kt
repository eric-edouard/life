package com.ericedouard.life.files

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.core.content.FileProvider
import com.ericedouard.life.R
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Save and Share for the picture in front (`FilePage.swift`), in the page's header: both stand from the start, off until
 * its `file` is on the phone, and Save ticks in place, so nothing moves. `id`: the picture, so a swipe starts afresh. */
@Composable
internal fun PictureActions(toasts: Toasts, id: String, name: String, file: File?) = key(id) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var isSaving by remember { mutableStateOf(false) }
    var isSaved by remember { mutableStateOf(false) }
    LaunchedEffect(isSaved) {
        if (isSaved) {
            delay(2_000)
            isSaved = false
        }
    }
    IconButton(
        onClick = {
            if (file != null) scope.launch {
                isSaving = true
                isSaved = saveToGallery(context, file, name)
                isSaving = false
                if (isSaved) haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                else toasts.post(Toast("Couldn’t save the picture", tone = Toast.Tone.Problem))
            }
        },
        enabled = file != null && !isSaving,
    ) {
        Icon(
            painterResource(if (isSaved) R.drawable.ic_tick else R.drawable.ic_download),
            contentDescription = if (isSaved) "Saved to Photos" else "Save to Photos",
        )
    }
    IconButton(
        onClick = {
            if (file != null) scope.launch {
                if (!sharePicture(context, file, name)) toasts.post(Toast("Couldn’t share the picture", tone = Toast.Tone.Problem))
            }
        },
        enabled = file != null,
    ) { Icon(painterResource(R.drawable.ic_share), contentDescription = "Share") }
}

/** What its bytes say it is, whatever its name: a picture an agent made has no type of its own. */
private fun pictureType(file: File): String? =
    BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { BitmapFactory.decodeFile(file.path, it) }.outMimeType

/** `name` with the ending its type has, when it has none. */
private fun pictureName(name: String, type: String): String {
    val named = diskName(name)
    val ending = MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
    return if (ending == null || File(named).extension.isNotEmpty()) named else "$named.$ending"
}

/** Adds the file itself to the phone's pictures, seen by other apps only once whole. It needs no permission. */
internal suspend fun saveToGallery(context: Context, file: File, name: String): Boolean = withContext(Dispatchers.IO) {
    val resolver = context.contentResolver
    val type = pictureType(file) ?: return@withContext false
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, pictureName(name, type))
        put(MediaStore.MediaColumns.MIME_TYPE, type)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    try {
        val saved = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return@withContext false
        try {
            val out = resolver.openOutputStream(saved) ?: throw IOException("No room for the picture")
            out.use { to -> file.inputStream().use { it.copyTo(to) } }
            resolver.update(saved, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            true
        } catch (_: IOException) {
            resolver.delete(saved, null, null)
            false
        }
    } catch (_: RuntimeException) {
        // The gallery refuses this kind, or its storage is away.
        false
    }
}

/** Opens the phone's share sheet on a copy under its name; the copy outlives the page, for the app that reads it late, and goes at the next start. */
private suspend fun sharePicture(context: Context, file: File, name: String): Boolean = try {
    val type = withContext(Dispatchers.IO) { pictureType(file) } ?: "image/*"
    val named = withContext(Dispatchers.IO) {
        file.copyTo(File(context.cacheDir, "$OPENED/share-${UUID.randomUUID()}/${pictureName(name, type)}"))
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", named)
    val send = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The sheet itself reads it from here, for its preview.
    send.clipData = ClipData.newRawUri(null, uri)
    context.startActivity(Intent.createChooser(send, null))
    true
} catch (_: IOException) {
    false
} catch (_: ActivityNotFoundException) {
    false
}
