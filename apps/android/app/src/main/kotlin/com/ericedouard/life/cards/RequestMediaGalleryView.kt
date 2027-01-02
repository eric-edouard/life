package com.ericedouard.life.cards

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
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
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.readDraftFileBytes
import com.ericedouard.life.files.readFileBytes
import com.ericedouard.life.files.readReviewFileBytes
import com.ericedouard.life.files.OPENED
import com.ericedouard.life.files.AttachmentPager
import com.ericedouard.life.files.OtherFile
import com.ericedouard.life.files.PictureActions
import com.ericedouard.life.files.ZoomedPhoto
import com.ericedouard.life.files.diskName
import com.ericedouard.life.files.whole
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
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
            if (api()?.pairingId != active.pairingId) null else whole(bytes, maxEdge = 1024)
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
        val safeStart = AttachmentPager.clamp(initialIndex, items.size)
        val pagerState = rememberPagerState(initialPage = safeStart) { items.size }
        val currentItem = items[pagerState.currentPage]
        val title = AttachmentPager(items.size, pagerState.currentPage).positionLabel ?: currentItem.name
        val onPhone = remember { mutableStateMapOf<String, File>() }
        val actions: @Composable RowScope.() -> Unit = { PictureActions(app.toasts, currentItem.id, currentItem.name, onPhone[currentItem.id]) }
        PageFrame(app, title, actions = actions.takeIf { currentItem.isPhoto && currentItem.isAvailable }) { padding ->
            HorizontalPager(
                state = pagerState,
                modifier = Modifier.fillMaxSize().padding(padding),
            ) { pageIndex ->
                val item = items[pageIndex]
                PagerItemView(app, item) { if (it == null) onPhone.remove(item.id) else onPhone[item.id] = it }
            }
        }
    }
}

@Composable
private fun PagerItemView(app: App, item: RequestMediaItem, onFile: (File?) -> Unit) {
    val context = LocalContext.current
    val openId = remember(item.id) { "req-${UUID.randomUUID()}" }
    val pairingId = app.store.api()?.pairingId
    var docFileState by remember(item.id, pairingId) { mutableStateOf<File?>(null) }
    var imageState by remember(item.id, pairingId) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(item.id, pairingId) { mutableStateOf(false) }
    val folder = remember(openId) { File(context.cacheDir, "$OPENED/$openId") }
    DisposableEffect(folder) {
        onDispose {
            onFile(null)
            folder.deleteRecursively()
        }
    }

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
        val isDrawn = item.isPhoto && item.mime != "image/gif"
        if (isDrawn) {
            imageState = whole(bytes, maxEdge = 4096)
            if (imageState == null) failed = true
        }
        val written = withContext(Dispatchers.IO) {
            try {
                folder.mkdirs()
                File(folder, diskName(item.name)).apply { writeBytes(bytes) }
            } catch (_: IOException) {
                null
            }
        }
        if (app.store.api()?.pairingId != active.pairingId) {
            folder.deleteRecursively()
            failed = true
        } else if (written == null) {
            if (!isDrawn) failed = true
        } else {
            onFile(written)
            if (!isDrawn) docFileState = written
        }
    }

    Box(Modifier.fillMaxSize(), Alignment.Center) {
        val image = imageState
        val docFile = docFileState
        when {
            image != null -> ZoomedPhoto(image, item.name)
            docFile != null -> OtherFile(app, openId, item.name, item.mime ?: "application/octet-stream", docFile)
            failed -> QuietNote("Couldn’t load ${item.name}.")
            else -> CircularProgressIndicator(
                Modifier.size(28.dp).semantics { contentDescription = "Opening the file" },
                color = Brand.current.muted,
                strokeWidth = 3.dp,
            )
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
