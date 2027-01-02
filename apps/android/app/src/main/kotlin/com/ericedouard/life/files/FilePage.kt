package com.ericedouard.life.files

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.ImageDecoder
import android.net.Uri
import android.text.format.Formatter
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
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
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.pluginchat.readPluginChatFile
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** One file of his thread or side chat, full page: a photo, its small picture at once and then whole, to pinch or tap twice; any
 * other file, for the app of this phone that opens it. Side chat files (`isPluginChat = true`) stay in a temporary folder
 * deleted when this page closes and never enter `files.sent`. */
data class FilePage(val file: ThreadFile, val isPluginChat: Boolean = false) : Page {
    @Composable override fun Content(app: App) {
        var onPhone by remember { mutableStateOf<File?>(null) }
        val actions: @Composable RowScope.() -> Unit = { PictureActions(app.toasts, file.id, file.name, onPhone) }
        PageFrame(app, file.name, actions = actions.takeIf { file.isImage }) { padding -> Body(app, padding) { onPhone = it } }
    }

    @Composable private fun Body(app: App, padding: PaddingValues, onFile: (File?) -> Unit) =
        Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) {
            if (isPluginChat) {
                ShownDownloadedFile(
                    app = app,
                    key = file.id,
                    prefix = "plugin-chat",
                    name = file.name,
                    mime = file.type,
                    onFile = onFile,
                    download = { api, copy -> api.readPluginChatFile(file.id, copy) },
                )
            } else {
                Shown(app, file, onFile)
            }
        }
}

/** Pure paging state shared by paged chat attachments and media galleries (`AttachmentViewer.swift`, `#5409`). */
data class AttachmentPager(
    val count: Int,
    val initialIndex: Int = 0,
) {
    val safeCount: Int = count.coerceAtLeast(0)
    val currentIndex: Int = clamp(initialIndex, safeCount)
    val isPaged: Boolean get() = safeCount > 1
    val positionLabel: String? get() = if (isPaged) "${currentIndex + 1} of $safeCount" else null

    companion object {
        fun clamp(value: Int, count: Int): Int = if (count <= 0) 0 else value.coerceIn(0, count - 1)
    }
}

/** One downloadable chat attachment shown inside [ChatFilePage] (single or paged). */
data class ChatFileItem(
    val token: String,
    val name: String,
    val mime: String,
    val preview: ImageBitmap? = null,
    val openLabel: String? = null,
    val openUrl: String? = null,
)

/** One or more files of a chat message, full page: its tile thumbnail shows at once while `form=full` downloads into a
 * temporary folder deleted when this page closes. Photos page horizontally across sibling visible photos (`#5409`);
 * other files open in the phone's own viewer. */
data class ChatFilePage(
    val token: String,
    val name: String,
    val mime: String,
    val preview: ImageBitmap? = null,
    val openLabel: String? = null,
    val openUrl: String? = null,
    val items: List<ChatFileItem> = emptyList(),
    val initialIndex: Int = 0,
) : Page {
    @Composable override fun Content(app: App) {
        val effectiveItems = remember(token, name, mime, preview, openLabel, openUrl, items) {
            items.ifEmpty { listOf(ChatFileItem(token, name, mime, preview, openLabel, openUrl)) }
        }
        val onPhone = remember { mutableStateMapOf<String, File>() }
        fun actionsOf(item: ChatFileItem): (@Composable RowScope.() -> Unit)? =
            if (item.mime.startsWith("image/")) { { PictureActions(app.toasts, item.token, item.name, onPhone[item.token]) } } else null
        fun keep(item: ChatFileItem): (File?) -> Unit = { if (it == null) onPhone.remove(item.token) else onPhone[item.token] = it }
        if (effectiveItems.size <= 1) {
            val single = effectiveItems.first()
            PageFrame(app, single.name, actions = actionsOf(single)) { padding ->
                Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) { ShownChatFile(app, single, onFile = keep(single)) }
            }
            return
        }
        val start = AttachmentPager.clamp(initialIndex, effectiveItems.size)
        val pagerState = rememberPagerState(initialPage = start) { effectiveItems.size }
        val title = AttachmentPager(effectiveItems.size, pagerState.currentPage).positionLabel
            ?: effectiveItems[pagerState.currentPage].name
        PageFrame(app, title, actions = actionsOf(effectiveItems[pagerState.currentPage])) { padding ->
            HorizontalPager(
                state = pagerState,
                modifier = Modifier.fillMaxSize().padding(padding),
            ) { pageIndex ->
                Box(Modifier.fillMaxSize(), Alignment.Center) {
                    val item = effectiveItems[pageIndex]
                    ShownChatFile(app, item, isActive = pagerState.currentPage == pageIndex, onFile = keep(item))
                }
            }
        }
    }
}

/** What the page has to show, once it knows. */
private sealed interface Opened {
    class Photo(val picture: ImageBitmap) : Opened
    class Other(val copy: File) : Opened
    data object Nothing : Opened
}

@Composable
private fun Shown(app: App, file: ThreadFile, onFile: (File?) -> Unit) {
    var opened by remember { mutableStateOf<Opened?>(null) }
    LaunchedEffect(file) {
        val copy = app.tray.onPhone(file)
        onFile(copy)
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
        is Opened.Other -> OtherFile(app, file.id, file.name, file.type, shown.copy)
        Opened.Nothing -> QuietNote("Life couldn’t open this file.")
    }
}

@Composable
private fun ShownChatFile(app: App, page: ChatFileItem, isActive: Boolean = true, onFile: (File?) -> Unit) =
    ShownDownloadedFile(
        app = app,
        key = page.token,
        prefix = "chat",
        name = page.name,
        mime = page.mime,
        preview = page.preview,
        openLabel = page.openLabel,
        openUrl = page.openUrl,
        isActive = isActive,
        onFile = onFile,
        download = { api, copy -> api.readChatFile(page.token, ChatFileForm.FULL, copy) },
    )

/** Downloads a chat or side-chat file into a temporary folder deleted on dispose, never touching `files.sent`. `onFile`: it is here, or gone. */
@Composable
private fun ShownDownloadedFile(
    app: App,
    key: String,
    prefix: String,
    name: String,
    mime: String,
    preview: ImageBitmap? = null,
    openLabel: String? = null,
    openUrl: String? = null,
    isActive: Boolean = true,
    onFile: (File?) -> Unit,
    download: suspend (LifeAPI, File) -> Unit,
) {
    val context = LocalContext.current
    val openLink = LocalOpenLink.current
    val openId = remember(key, prefix) { "$prefix-${UUID.randomUUID()}" }
    val folder = remember(openId) { File(context.cacheDir, "$OPENED/$openId") }
    DisposableEffect(folder) {
        onDispose {
            onFile(null)
            folder.deleteRecursively()
        }
    }
    var opened by remember(key, openId) { mutableStateOf<Opened?>(null) }
    LaunchedEffect(key, openId) {
        val api = app.store.api()
        if (api == null) {
            opened = Opened.Nothing
            return@LaunchedEffect
        }
        val copy = File(folder, "bytes")
        folder.mkdirs()
        try {
            download(api, copy)
        } catch (_: LifeError) {
            folder.deleteRecursively()
            opened = Opened.Nothing
            return@LaunchedEffect
        }
        // Paired again meanwhile: another Life's file is never drawn.
        if (app.store.api()?.pairingId != api.pairingId) {
            folder.deleteRecursively()
            opened = Opened.Nothing
            return@LaunchedEffect
        }
        onFile(copy)
        opened = if (mime.startsWith("image/") && mime != "image/gif") {
            whole(copy)?.let(Opened::Photo) ?: Opened.Other(copy)
        } else {
            Opened.Other(copy)
        }
    }
    when (val shown = opened) {
        null -> if (preview != null) {
            Box(Modifier.fillMaxSize()) {
                Image(preview, contentDescription = name, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                CircularProgressIndicator(
                    Modifier.align(Alignment.TopCenter).padding(12.dp).size(24.dp).semantics { contentDescription = "Opening the file" },
                    color = Brand.current.muted, strokeWidth = 2.5.dp,
                )
            }
        } else {
            CircularProgressIndicator(Modifier.size(28.dp).semantics { contentDescription = "Opening the file" }, color = Brand.current.muted, strokeWidth = 3.dp)
        }
        is Opened.Photo -> ZoomedPhoto(shown.picture, name, isActive = isActive)
        is Opened.Other -> OtherFile(app, openId, name, mime, shown.copy, openLabel, openUrl)
        Opened.Nothing -> Column(Modifier.padding(24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
            QuietNote("Life couldn’t open this file.")
            if (openLabel != null && openUrl != null) {
                Pill(openLabel, primary = false) { openLink(openUrl) }
            }
        }
    }
}

/** Fitted to the page; pinched up to five times, or tapped twice for two and a half, there and back.
 * At 1x scale, single-finger horizontal drags pass through unconsumed so a surrounding `HorizontalPager` can swipe.
 * Double-tap animates with a crisp spring, and zoom resets when swiped off-page. */
@Composable
internal fun ZoomedPhoto(picture: ImageBitmap, name: String, isActive: Boolean = true) {
    val scale = remember(picture) { Animatable(1f) }
    val offset = remember(picture) { Animatable(Offset.Zero, Offset.VectorConverter) }
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion

    LaunchedEffect(isActive) {
        if (!isActive && scale.value > 1f) {
            scale.snapTo(1f)
            offset.snapTo(Offset.Zero)
        }
    }

    fun targetFor(to: Float, around: Offset, pan: Offset, size: IntSize): Pair<Float, Offset> {
        val next = to.coerceIn(1f, 5f)
        // What is under his fingers stays under them, from the middle of the page.
        val from = around - Offset(size.width / 2f, size.height / 2f)
        val moved = from - (from - offset.value) * (next / scale.value) + pan
        val room = Offset(size.width * (next - 1) / 2, size.height * (next - 1) / 2)
        return next to Offset(moved.x.coerceIn(-room.x, room.x), moved.y.coerceIn(-room.y, room.y))
    }

    fun snapZoom(to: Float, around: Offset, pan: Offset, size: IntSize) {
        val (nextScale, nextOffset) = targetFor(to, around, pan, size)
        scope.launch {
            scale.snapTo(nextScale)
            offset.snapTo(nextOffset)
        }
    }

    fun toggle(around: Offset, size: IntSize) {
        val (nextScale, nextOffset) = targetFor(if (scale.value > 1f) 1f else 2.5f, around, Offset.Zero, size)
        scope.launch {
            if (reducedMotion) {
                scale.snapTo(nextScale)
                offset.snapTo(nextOffset)
            } else {
                val floatSpring = spring<Float>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium)
                val offsetSpring = spring<Offset>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium)
                launch { scale.animateTo(nextScale, floatSpring) }
                launch { offset.animateTo(nextOffset, offsetSpring) }
            }
        }
    }

    Image(
        bitmap = picture,
        contentDescription = name,
        contentScale = ContentScale.Fit,
        modifier = Modifier.fillMaxSize().clipToBounds()
            .pointerInput(picture) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val zoomChange = event.calculateZoom()
                        val panChange = event.calculatePan()
                        val pointerCount = event.changes.count { it.pressed }
                        if (pointerCount > 1 || scale.value > 1f) {
                            val rawCentroid = event.calculateCentroid(useCurrent = false)
                            val centroid = if (rawCentroid == Offset.Unspecified) {
                                Offset(size.width / 2f, size.height / 2f)
                            } else {
                                rawCentroid
                            }
                            if (zoomChange != 1f || panChange != Offset.Zero) {
                                snapZoom(scale.value * zoomChange, centroid, panChange, size)
                                event.changes.forEach { if (it.positionChanged()) it.consume() }
                            }
                        }
                    } while (event.changes.any { it.pressed })
                }
            }
            .pointerInput(picture) { detectTapGestures(onDoubleTap = { toggle(it, size) }) }
            .semantics {
                onClick(if (scale.value > 1f) "Zoom out" else "Zoom in") {
                    scope.launch {
                        scale.snapTo(if (scale.value > 1f) 1f else 2.5f)
                        offset.snapTo(Offset.Zero)
                    }
                    true
                }
            }
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
                translationX = offset.value.x
                translationY = offset.value.y
            },
    )
}

/** Opened by his tap alone, in the app he has for it, on a leave for this one file that ends as the page closes. */
@Composable
internal fun OtherFile(
    app: App, id: String, name: String, type: String, copy: File, openLabel: String? = null, openUrl: String? = null,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val openLink = LocalOpenLink.current
    val handed = remember(id, name, type, copy) { HandedFile(context, id, name, type, copy) }
    DisposableEffect(handed) { onDispose(handed::takeBack) }
    Column(Modifier.padding(24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_doc), contentDescription = null, Modifier.size(48.dp), tint = brand.muted)
        BasicText(name, style = heading(brand.ink))
        BasicText(Formatter.formatShortFileSize(context, copy.length()), style = small(brand.muted))
        Pill("Open", primary = true) { handed.open()?.let { app.toasts.say(it) } }
        if (openLabel != null && openUrl != null) {
            Pill(openLabel, primary = false) { openLink(openUrl) }
        }
    }
}

/** A file another app may read while its page is open: a copy under the name he knows, in a folder of its own. */
private class HandedFile(
    private val context: Context, id: String, private val name: String, private val type: String, private val copy: File,
) {
    private val folder = File(context.cacheDir, "$OPENED/$id")
    private var uri: Uri? = null

    /** Why it did not open, or null. */
    fun open(): String? = try {
        folder.mkdirs()
        val named = File(folder, diskName(name))
        if (!named.exists() && copy.canonicalPath != named.canonicalPath) copy.copyTo(named)
        val address = FileProvider.getUriForFile(context, "${context.packageName}.files", named)
        uri = address
        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(address, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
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

/** The photo ready to draw: at most `maxEdge` pixels on its long side, so a 48 MP one costs tens of MB, not hundreds. */
internal suspend fun whole(file: File, maxEdge: Int = 4096): ImageBitmap? =
    decodeWhole(maxEdge) { ImageDecoder.createSource(file) }

internal suspend fun whole(bytes: ByteArray, maxEdge: Int = 4096): ImageBitmap? =
    decodeWhole(maxEdge) { ImageDecoder.createSource(bytes) }

private suspend fun decodeWhole(maxEdge: Int, source: () -> ImageDecoder.Source): ImageBitmap? =
    withContext(Dispatchers.IO) {
        try {
            ImageDecoder.decodeBitmap(source()) { decoder, info, _ ->
                val (width, height) = FileIntake.within(info.size.width, info.size.height, maxEdge)
                decoder.setTargetSize(width, height)
            }.asImageBitmap()
        } catch (_: Exception) {
            null
        }
    }
