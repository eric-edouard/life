package com.ericedouard.life.cards

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.ImageDecoder
import android.net.Uri
import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readDraftFileBytes
import com.ericedouard.life.connector.readFileBytes
import com.ericedouard.life.connector.readReviewFileBytes
import com.ericedouard.life.files.FileIntake
import com.ericedouard.life.files.OPENED
import com.ericedouard.life.files.diskName
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Owner-request image gallery (`RequestMediaGalleryView.swift`):
 * 0 -> empty, 1 -> rounded cover, 2+ -> 3-column square grid capped at 12 thumbnails with `+N` overflow badge.
 * Uses plain `Column` + `Row` (no nested scroll container). Every download checks pairing identity before rendering.
 */
@Composable
fun RequestMediaGalleryView(
    gallery: RequestMediaGallery,
    api: () -> LifeAPI?,
    reloadToken: String = "",
    modifier: Modifier = Modifier,
    onOpen: ((List<RequestMediaItem>, Int) -> Unit)? = null,
    onLoadStateChange: ((RequestMediaItem, RequestMediaLoadState) -> Unit)? = null,
) {
    when (val presentation = gallery.presentation) {
        RequestMediaGallery.Presentation.Empty -> Unit
        is RequestMediaGallery.Presentation.Cover -> RequestMediaTile(
            item = presentation.item,
            index = 0,
            total = 1,
            overflowCount = 0,
            isOverflowTile = false,
            isCover = true,
            api = api,
            reloadToken = reloadToken,
            onOpen = onOpen?.let { open ->
                { gallery.pagerSelection(0)?.let { (items, idx) -> open(items, idx) } }
            },
            onLoadStateChange = onLoadStateChange,
            modifier = modifier.fillMaxWidth(),
        )
        is RequestMediaGallery.Presentation.Grid -> Column(
            modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val rows = presentation.visible.chunked(RequestMediaGallery.COLUMN_COUNT)
            rows.forEachIndexed { rowIndex, rowItems ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    rowItems.forEachIndexed { colIndex, item ->
                        val flatIndex = rowIndex * RequestMediaGallery.COLUMN_COUNT + colIndex
                        val isOverflow = flatIndex == presentation.visible.lastIndex && presentation.overflowCount > 0
                        RequestMediaTile(
                            item = item,
                            index = flatIndex,
                            total = gallery.items.size,
                            overflowCount = presentation.overflowCount,
                            isOverflowTile = isOverflow,
                            isCover = false,
                            api = api,
                            reloadToken = reloadToken,
                            onOpen = onOpen?.let { open ->
                                { gallery.pagerSelection(flatIndex)?.let { (items, idx) -> open(items, idx) } }
                            },
                            onLoadStateChange = onLoadStateChange,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    repeat(RequestMediaGallery.COLUMN_COUNT - rowItems.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun RequestMediaTile(
    item: RequestMediaItem,
    index: Int,
    total: Int,
    overflowCount: Int,
    isOverflowTile: Boolean,
    isCover: Boolean,
    api: () -> LifeAPI?,
    reloadToken: String,
    onOpen: (() -> Unit)?,
    onLoadStateChange: ((RequestMediaItem, RequestMediaLoadState) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val key = item.source.stableID
    val pairingId = api()?.pairingId
    var loadedImage by remember(key, pairingId) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(key, pairingId) { mutableStateOf(false) }

    val loadState = when {
        loadedImage != null -> RequestMediaLoadState.LOADED
        failed -> RequestMediaLoadState.FAILED
        else -> RequestMediaLoadState.LOADING
    }

    LaunchedEffect(key, pairingId, reloadToken, item.isAvailable) {
        if (!item.isAvailable) {
            loadedImage = null
            failed = true
            onLoadStateChange?.invoke(item, RequestMediaLoadState.FAILED)
            return@LaunchedEffect
        }
        val active = api() ?: run {
            loadedImage = null
            failed = true
            onLoadStateChange?.invoke(item, RequestMediaLoadState.FAILED)
            return@LaunchedEffect
        }
        if (loadedImage != null) {
            onLoadStateChange?.invoke(item, RequestMediaLoadState.LOADED)
            return@LaunchedEffect
        }
        failed = false
        onLoadStateChange?.invoke(item, RequestMediaLoadState.LOADING)
        val bitmap = try {
            val bytes = readSourceBytes(active, item.source, thumb = true)
            if (api()?.pairingId != active.pairingId) null else decodeBitmap(bytes, maxEdge = 1024)
        } catch (_: LifeError) {
            null
        }
        if (api()?.pairingId != active.pairingId) {
            loadedImage = null
            failed = true
            onLoadStateChange?.invoke(item, RequestMediaLoadState.FAILED)
            return@LaunchedEffect
        }
        if (bitmap != null) {
            loadedImage = bitmap
            failed = false
            onLoadStateChange?.invoke(item, RequestMediaLoadState.LOADED)
        } else {
            failed = true
            onLoadStateChange?.invoke(item, RequestMediaLoadState.FAILED)
        }
    }

    val radius = if (isCover) Brand.block else Brand.control
    val caption = remember(item.isChanged, item.label) {
        listOfNotNull("Updated".takeIf { item.isChanged }, item.label?.trim()?.ifEmpty { null })
            .takeIf { it.isNotEmpty() }
            ?.joinToString(" · ")
    }
    val spoken = RequestMediaGallery.tileAccessibilityLabel(
        item = item,
        index = index,
        total = total,
        overflowCount = overflowCount,
        isOverflowTile = isOverflowTile,
        state = loadState,
    )

    val clickModifier = if (onOpen != null) {
        Modifier.clickable(onClickLabel = "Open photo", role = Role.Button, onClick = onOpen)
    } else {
        Modifier
    }

    Box(
        modifier
            .aspectRatio(if (isCover) 16f / 10f else 1f)
            .then(if (isCover) Modifier.heightIn(max = 260.dp) else Modifier)
            .clip(RoundedCornerShape(radius))
            .background(brand.tint)
            .then(clickModifier)
            .semantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        val shown = loadedImage
        when {
            shown != null -> Image(
                bitmap = shown,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            failed -> Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.padding(8.dp),
            ) {
                Icon(
                    painterResource(R.drawable.ic_photo),
                    contentDescription = null,
                    modifier = Modifier.size(if (isCover) 28.dp else 20.dp),
                    tint = brand.muted,
                )
                if (isCover) BasicText("Couldn’t load photo", style = small(brand.muted))
            }
            else -> Icon(
                painterResource(R.drawable.ic_photo),
                contentDescription = null,
                modifier = Modifier.size(if (isCover) 28.dp else 20.dp),
                tint = brand.muted.copy(alpha = 0.45f),
            )
        }

        if (isOverflowTile) {
            RequestMediaGallery.overflowBadge(overflowCount)?.let { badge ->
                Box(
                    Modifier
                        .fillMaxSize()
                        .background(Color.Black.copy(alpha = 0.52f)),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        badge,
                        style = heading(Color.White).copy(fontFeatureSettings = "tnum"),
                    )
                }
            }
        }

        if (caption != null && !isOverflowTile) {
            BasicText(
                caption,
                Modifier
                    .align(Alignment.BottomStart)
                    .padding(6.dp)
                    .background(Color.Black.copy(alpha = 0.62f), CircleShape)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                style = small(Color.White).copy(fontWeight = FontWeight.SemiBold),
            )
        }
    }
}

/** Full-screen pager across all request media items (including 13+ overflow). Pairing-isolated and SHA-256 verified. */
data class RequestMediaPagerPage(
    val items: List<RequestMediaItem>,
    val initialIndex: Int,
) : Page {
    @Composable override fun Content(app: App) {
        if (items.isEmpty()) {
            PageFrame(app, "Photos") { padding ->
                Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) {
                    QuietNote("Nothing here.")
                }
            }
            return
        }
        val safeStart = initialIndex.coerceIn(0, items.lastIndex)
        val pagerState = rememberPagerState(initialPage = safeStart) { items.size }
        val currentItem = items[pagerState.currentPage]
        val title = if (items.size > 1) "${pagerState.currentPage + 1} of ${items.size}" else currentItem.name
        PageFrame(app, title) { padding ->
            HorizontalPager(
                state = pagerState,
                modifier = Modifier.fillMaxSize().padding(padding),
            ) { pageIndex ->
                val item = items[pageIndex]
                PagerItemView(app, item)
            }
        }
    }
}

@Composable
private fun PagerItemView(app: App, item: RequestMediaItem) {
    val context = LocalContext.current
    val openId = remember(item.id) { "req-${UUID.randomUUID()}" }
    val folder = remember(openId) { File(context.cacheDir, "$OPENED/$openId") }
    DisposableEffect(folder) { onDispose { folder.deleteRecursively() } }

    val pairingId = app.store.api()?.pairingId
    var bytesState by remember(item.id, pairingId) { mutableStateOf<ByteArray?>(null) }
    var imageState by remember(item.id, pairingId) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(item.id, pairingId) { mutableStateOf(false) }

    LaunchedEffect(item.id, pairingId) {
        if (!item.isAvailable) {
            failed = true
            return@LaunchedEffect
        }
        val active = app.store.api() ?: run {
            failed = true
            return@LaunchedEffect
        }
        val bytes = try {
            readSourceBytes(active, item.source, thumb = false)
        } catch (_: LifeError) {
            null
        }
        if (bytes == null || app.store.api()?.pairingId != active.pairingId) {
            failed = true
            return@LaunchedEffect
        }
        bytesState = bytes
        if (item.isPhoto && item.mime != "image/gif") {
            imageState = decodeBitmap(bytes, maxEdge = 4096)
        }
    }

    Box(Modifier.fillMaxSize(), Alignment.Center) {
        val image = imageState
        val bytes = bytesState
        when {
            image != null -> ZoomableMediaImage(image, item.name)
            bytes != null -> DocumentOpenView(app, folder, item.name, item.mime ?: "application/octet-stream", bytes)
            failed -> QuietNote("Couldn’t load ${item.name}.")
            else -> CircularProgressIndicator(
                Modifier.size(28.dp).semantics { contentDescription = "Opening the file" },
                color = Brand.current.muted,
                strokeWidth = 3.dp,
            )
        }
    }
}

@Composable
private fun ZoomableMediaImage(picture: ImageBitmap, name: String) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    fun zoom(to: Float, around: Offset, pan: Offset, size: IntSize) {
        val next = to.coerceIn(1f, 5f)
        val from = around - Offset(size.width / 2f, size.height / 2f)
        val moved = from - (from - offset) * (next / scale) + pan
        val room = Offset(size.width * (next - 1) / 2, size.height * (next - 1) / 2)
        scale = next
        offset = Offset(moved.x.coerceIn(-room.x, room.x), moved.y.coerceIn(-room.y, room.y))
    }
    Image(
        bitmap = picture,
        contentDescription = name,
        contentScale = ContentScale.Fit,
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val zoomChange = event.calculateZoom()
                        val panChange = event.calculatePan()
                        val pointerCount = event.changes.count { it.pressed }
                        // At 1x scale, leave single-finger horizontal drags unconsumed so HorizontalPager can swipe.
                        if (pointerCount > 1 || scale > 1f) {
                            val rawCentroid = event.calculateCentroid(useCurrent = false)
                            val centroid = if (rawCentroid == Offset.Unspecified) {
                                Offset(size.width / 2f, size.height / 2f)
                            } else {
                                rawCentroid
                            }
                            if (zoomChange != 1f || panChange != Offset.Zero) {
                                zoom(scale * zoomChange, centroid, panChange, size)
                                event.changes.forEach { if (it.positionChanged()) it.consume() }
                            }
                        }
                    } while (event.changes.any { it.pressed })
                }
            }
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = {
                    zoom(if (scale > 1f) 1f else 2.5f, it, Offset.Zero, size)
                })
            }
            .semantics {
                onClick(if (scale > 1f) "Zoom out" else "Zoom in") {
                    scale = if (scale > 1f) 1f else 2.5f
                    offset = Offset.Zero
                    true
                }
            }
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            },
    )
}

@Composable
private fun DocumentOpenView(app: App, folder: File, name: String, mime: String, bytes: ByteArray) {
    val brand = Brand.current
    val context = LocalContext.current
    var grantedUri by remember(folder) { mutableStateOf<Uri?>(null) }
    DisposableEffect(folder) {
        onDispose {
            grantedUri?.let { context.revokeUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            folder.deleteRecursively()
        }
    }
    Column(Modifier.padding(24.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_doc), contentDescription = null, Modifier.size(48.dp), tint = brand.muted)
        BasicText(name, style = heading(brand.ink))
        BasicText(Formatter.formatShortFileSize(context, bytes.size.toLong()), style = small(brand.muted))
        Pill("Open", primary = true) {
            try {
                folder.mkdirs()
                val named = File(folder, diskName(name))
                named.writeBytes(bytes)
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", named)
                grantedUri = uri
                context.startActivity(
                    Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
                )
            } catch (_: ActivityNotFoundException) {
                app.toasts.say("No app on this phone opens this file.")
            } catch (_: IOException) {
                app.toasts.say("Life couldn’t open this file.")
            }
        }
    }
}

internal suspend fun readSourceBytes(
    api: LifeAPI,
    source: RequestMediaItem.Source,
    thumb: Boolean,
): ByteArray = when (source) {
    is RequestMediaItem.Source.DraftFile -> api.readDraftFileBytes(source.card, source.index, thumb = thumb)
    is RequestMediaItem.Source.RequestFile -> api.readFileBytes(source.id)
    is RequestMediaItem.Source.ReviewFile -> api.readReviewFileBytes(source.card, source.index, source.sha256, thumb = thumb)
}

private suspend fun decodeBitmap(bytes: ByteArray, maxEdge: Int): ImageBitmap? = withContext(Dispatchers.IO) {
    try {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(bytes)) { decoder, info, _ ->
            val (width, height) = FileIntake.within(info.size.width, info.size.height, maxEdge)
            decoder.setTargetSize(width, height)
        }.asImageBitmap()
    } catch (_: Exception) {
        null
    }
}
