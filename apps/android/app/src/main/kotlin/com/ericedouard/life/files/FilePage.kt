package com.ericedouard.life.files

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.ImageDecoder
import android.net.Uri
import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** One file of his thread, full page: a photo, its small picture at once and then whole, to pinch or tap twice; any
 * other file, for the app of this phone that opens it. */
data class FilePage(val file: ThreadFile) : Page {
    @Composable override fun Content(app: App) = PageFrame(app, file.name) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { Shown(app, file) }
    }
}

/** What the page has to show, once it knows. */
private sealed interface Opened {
    class Photo(val picture: ImageBitmap) : Opened
    class Other(val copy: File) : Opened
    data object Nothing : Opened
}

@Composable
private fun Shown(app: App, file: ThreadFile) {
    var opened by remember { mutableStateOf<Opened?>(null) }
    LaunchedEffect(file) {
        val copy = app.tray.onPhone(file)
        opened = when {
            copy == null -> Opened.Nothing
            // One that moves, or that this phone cannot draw, is another app's to open.
            file.isImage && file.type != "image/gif" -> whole(copy)?.let(Opened::Photo) ?: Opened.Other(copy)
            else -> Opened.Other(copy)
        }
    }
    when (val shown = opened) {
        null -> {
            val small = if (file.isImage) smallPicture(file.id) { app.tray.onPhone(file) } else null
            if (small != null) Image(small, contentDescription = file.name, Modifier.fillMaxSize())
            else CircularProgressIndicator(Modifier.size(28.dp).semantics { contentDescription = "Opening the file" }, color = Brand.current.muted, strokeWidth = 3.dp)
        }
        is Opened.Photo -> ZoomedPhoto(shown.picture, file.name)
        is Opened.Other -> OtherFile(app, file, shown.copy)
        Opened.Nothing -> QuietNote("Life couldn’t open this file.")
    }
}

/** Fitted to the page; pinched up to five times, or tapped twice for two and a half, there and back. */
@Composable
private fun ZoomedPhoto(picture: ImageBitmap, name: String) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    fun zoom(to: Float, around: Offset, pan: Offset, size: IntSize) {
        val next = to.coerceIn(1f, 5f)
        // What is under his fingers stays under them, from the middle of the page.
        val from = around - Offset(size.width / 2f, size.height / 2f)
        val moved = from - (from - offset) * (next / scale) + pan
        val room = Offset(size.width * (next - 1) / 2, size.height * (next - 1) / 2)
        scale = next
        offset = Offset(moved.x.coerceIn(-room.x, room.x), moved.y.coerceIn(-room.y, room.y))
    }
    fun toggle(around: Offset, size: IntSize) = zoom(if (scale > 1f) 1f else 2.5f, around, Offset.Zero, size)
    Image(
        picture, contentDescription = name,
        Modifier.fillMaxSize().clipToBounds()
            .pointerInput(Unit) { detectTransformGestures { around, pan, by, _ -> zoom(scale * by, around, pan, size) } }
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { toggle(it, size) }) }
            .semantics { onClick(if (scale > 1f) "Zoom out" else "Zoom in") { scale = if (scale > 1f) 1f else 2.5f; offset = Offset.Zero; true } }
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            },
    )
}

/** Opened by his tap alone, in the app he has for it, on a leave for this one file that ends as the page closes. */
@Composable
private fun OtherFile(app: App, file: ThreadFile, copy: File) {
    val brand = Brand.current
    val context = LocalContext.current
    val handed = remember { HandedFile(context, file, copy) }
    DisposableEffect(handed) { onDispose(handed::takeBack) }
    Column(Modifier.padding(24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_doc), contentDescription = null, Modifier.size(48.dp), tint = brand.muted)
        BasicText(file.name, style = heading(brand.ink))
        BasicText(Formatter.formatShortFileSize(context, copy.length()), style = small(brand.muted))
        Pill("Open", primary = true) { handed.open()?.let { app.toasts.say(it) } }
    }
}

/** A file another app may read while its page is open: a copy under the name he knows, in a folder of its own. */
private class HandedFile(private val context: Context, private val file: ThreadFile, private val copy: File) {
    private val folder = File(context.cacheDir, "$OPENED/${file.id}")
    private var uri: Uri? = null

    /** Why it did not open, or null. */
    fun open(): String? = try {
        folder.mkdirs()
        val named = File(folder, diskName(file.name))
        if (!named.exists()) copy.copyTo(named)
        val address = FileProvider.getUriForFile(context, "${context.packageName}.files", named)
        uri = address
        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(address, file.type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        null
    } catch (_: ActivityNotFoundException) {
        "No app on this phone opens this file."
    } catch (_: IOException) {
        "Life couldn’t open this file."
    }

    fun takeBack() {
        uri?.let { context.revokeUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        folder.deleteRecursively()
    }
}

/** Where the copies other apps read are, one folder a file. */
internal const val OPENED = "opened"

/** A name another app gave, as a name on disk: never a path. */
internal fun diskName(name: String): String = name.replace(Regex("[/\\\\\u0000]"), "_").takeLast(100).trimStart('.').ifBlank { "File" }

/** The photo ready to draw: at most 4096 pixels on its long side, so a 48 MP one costs tens of MB, not hundreds. */
private suspend fun whole(file: File): ImageBitmap? = withContext(Dispatchers.IO) {
    try {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            val (width, height) = FileIntake.within(info.size.width, info.size.height, 4096)
            decoder.setTargetSize(width, height)
        }.asImageBitmap()
    } catch (_: IOException) {
        null
    }
}
