package com.ericedouard.life.messaging

import android.animation.ValueAnimator
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.media.MediaPlayer
import android.text.format.Formatter
import android.view.Surface
import android.view.TextureView
import android.widget.ImageView
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.files.ChatFileForm
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.withContext

private val STICKER_SIZE = 160.dp

/** Whether animated stickers and looping GIFs should move right now: starts paused, runs only when resumed with animations enabled. */
@Composable
private fun rememberPlaysAnimated(): Boolean {
    val owner = LocalLifecycleOwner.current
    var plays by remember { mutableStateOf(false) }
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            plays = ValueAnimator.areAnimatorsEnabled()
            try {
                awaitCancellation()
            } finally {
                plays = false
            }
        }
    }
    return plays
}

private fun Modifier.trackInSight(onChanged: (Boolean) -> Unit): Modifier = onGloballyPositioned { coords ->
    if (!coords.isAttached) {
        onChanged(false)
        return@onGloballyPositioned
    }
    val bounds = coords.boundsInRoot()
    val root = coords.findRootCoordinates().size
    val inSight = bounds.width > 0f && bounds.height > 0f &&
        bounds.bottom > 0f && bounds.top < root.height &&
        bounds.right > 0f && bounds.left < root.width
    onChanged(inSight)
}

/** A photo or video tile at its true `ChatTile` size before, while, and after its thumb loads. */
@Composable
internal fun PhotoOrVideoTile(
    file: ChatMessage.File,
    media: ChatMedia,
    shape: Shape,
    open: ChatOpen?,
    isCaptioned: Boolean,
    isFlashed: Boolean,
    onOpen: (ImageBitmap?) -> Unit,
) {
    val tile = ChatTile.size(file.width, file.height)
    val token = file.token
    var thumb by remember(token) { mutableStateOf(media.cachedThumb(token)) }
    var failed by remember(token) { mutableStateOf(token == null || media.isThumbFailed(token)) }
    LaunchedEffect(token, file.present) {
        if (!file.present || token == null || thumb != null) return@LaunchedEffect
        // One he is sending: only this phone has it.
        if (ThreadFile.ID.matches(token)) return@LaunchedEffect
        val loaded = media.thumb(token)
        thumb = loaded
        failed = loaded == null
    }
    val isVideo = file.kind == "video"
    val canTap = file.present && token != null
    Box(
        Modifier
            .size(tile.width.dp, tile.height.dp)
            .then(if (isCaptioned) Modifier else Modifier.clip(shape))
            .background(Brand.current.tint)
            .then(
                if (canTap) Modifier.clickable(onClickLabel = "Opens the file", role = Role.Button) { onOpen(thumb) }
                else Modifier,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Crossfade(targetState = thumb) { picture ->
            if (picture != null) {
                Box(Modifier.fillMaxSize()) {
                    Image(
                        picture,
                        contentDescription = if (isVideo) "Video" else "Photo",
                        Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                    if (isVideo) PlayDisc(Modifier.align(Alignment.TopEnd).padding(8.dp))
                }
            } else if (!file.present || failed) {
                val words = if (!file.present) "Not on your computer"
                else if (isVideo) "Couldn’t load this video"
                else "Couldn’t load this photo"
                MediaFailed(isVideo = isVideo, words = words, open = open, modifier = Modifier.padding(8.dp))
            } else {
                Box(Modifier.fillMaxSize().clearAndSetSemantics {
                    contentDescription = if (isVideo) "Video, loading" else "Photo, loading"
                })
            }
        }
        FlashOverlay(isFlashed && !isCaptioned)
    }
}

@Composable
private fun FlashOverlay(isFlashed: Boolean) {
    val alpha by animateFloatAsState(
        targetValue = if (isFlashed) 0.25f else 0f,
        animationSpec = if (isReducedMotion) snap() else tween(260),
        label = "flash",
    )
    if (alpha > 0f) Box(Modifier.fillMaxSize().background(Brand.current.ai.copy(alpha = alpha)))
}

@Composable
private fun PlayDisc(modifier: Modifier = Modifier) {
    Box(
        modifier.size(28.dp).background(Color.Black.copy(alpha = 0.55f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(R.drawable.ic_play), contentDescription = null, Modifier.size(16.dp), tint = Color.White)
    }
}

/** A GIF's muted loop, sized from its message's dimensions before it loads. */
@Composable
internal fun GifTile(
    file: ChatMessage.File,
    chatKey: String,
    media: ChatMedia,
    shape: Shape,
    open: ChatOpen?,
    isFlashed: Boolean,
) {
    val tile = ChatTile.size(file.width, file.height)
    val token = file.token
    var loop by remember(chatKey, token) { mutableStateOf<File?>(null) }
    var failedWords by remember(chatKey, token) {
        mutableStateOf(
            when {
                token == null || (file.present && media.isLoopUnread(chatKey, token, ChatFileForm.PLAYABLE)) -> "Couldn’t load this GIF"
                else -> null
            },
        )
    }
    val plays = rememberPlaysAnimated()
    var inSight by remember(chatKey, token) { mutableStateOf(false) }
    LaunchedEffect(chatKey, token, file.present) {
        if (!file.present || token == null || failedWords != null) return@LaunchedEffect
        val fetched = media.loopFile(chatKey, token, ChatFileForm.PLAYABLE, "mp4")
        loop = fetched
        if (fetched == null) failedWords = "Couldn’t load this GIF"
    }
    Box(
        Modifier
            .size(tile.width.dp, tile.height.dp)
            .clip(shape)
            .background(Brand.current.tint)
            .trackInSight { inSight = it }
            .semantics { contentDescription = "GIF" },
        contentAlignment = Alignment.Center,
    ) {
        when {
            !file.present -> MediaFailed(isVideo = true, "Not on your computer", open, Modifier.padding(8.dp))
            failedWords != null -> MediaFailed(isVideo = true, failedWords!!, open, Modifier.padding(8.dp))
            loop != null -> LoopingVideo(loop!!, plays && inSight, fills = true, open = open, onError = { failedWords = "Couldn’t play this video" })
        }
        FlashOverlay(isFlashed)
    }
}

/** A sticker with no bubble in a fixed square: static/animated images, muted video loops, or its emoji fallback (including Lottie). */
@Composable
internal fun StickerTile(
    sticker: ChatMessage.Sticker,
    chatKey: String,
    media: ChatMedia,
    isFlashed: Boolean,
) {
    val alt = sticker.alt?.ifBlank { null } ?: "🙂"
    val plays = rememberPlaysAnimated()
    val token = sticker.token
    var inSight by remember(chatKey, token, sticker.format) { mutableStateOf(false) }
    var shown by remember(chatKey, token, sticker.format) { mutableStateOf<StickerShown?>(null) }
    LaunchedEffect(chatKey, token, sticker.format) {
        if (token == null) {
            shown = StickerShown.Alt
            return@LaunchedEffect
        }
        shown = when (sticker.format) {
            "image" -> {
                val bytes = media.readBytes(token, ChatFileForm.FULL)
                val drawable = bytes?.let { decodeStickerDrawable(it) }
                if (drawable != null) StickerShown.Image(drawable) else StickerShown.Alt
            }
            "video" -> {
                val file = media.loopFile(chatKey, token, ChatFileForm.PLAYABLE, "mp4")
                if (file != null) StickerShown.Video(file) else StickerShown.Alt
            }
            // Lottie stickers show their emoji until a Lottie library is approved.
            else -> StickerShown.Alt
        }
    }
    Box(
        Modifier
            .size(STICKER_SIZE)
            .clip(RoundedCornerShape(Brand.control))
            .trackInSight { inSight = it }
            .clearAndSetSemantics { contentDescription = "Sticker $alt" },
        contentAlignment = Alignment.Center,
    ) {
        when (val state = shown) {
            is StickerShown.Image -> StickerDrawableView(state.drawable, plays && inSight)
            is StickerShown.Video -> LoopingVideo(state.file, plays && inSight, fills = false, open = null) { shown = StickerShown.Alt }
            StickerShown.Alt -> BasicText(alt, style = TextStyle(fontSize = 104.sp, textAlign = TextAlign.Center))
            null -> {}
        }
        FlashOverlay(isFlashed)
    }
}

private sealed interface StickerShown {
    class Image(val drawable: Drawable) : StickerShown
    class Video(val file: File) : StickerShown
    data object Alt : StickerShown
}

private suspend fun decodeStickerDrawable(bytes: ByteArray): Drawable? = withContext(Dispatchers.Default) {
    try {
        ImageDecoder.decodeDrawable(ImageDecoder.createSource(ByteBuffer.wrap(bytes)))
    } catch (_: IOException) {
        null
    }
}

@Composable
private fun StickerDrawableView(drawable: Drawable, plays: Boolean) {
    DisposableEffect(drawable) {
        if (drawable is AnimatedImageDrawable) drawable.repeatCount = AnimatedImageDrawable.REPEAT_INFINITE
        onDispose { if (drawable is AnimatedImageDrawable) drawable.stop() }
    }
    AndroidView(
        factory = { context ->
            ImageView(context).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                setImageDrawable(drawable)
            }
        },
        update = { view ->
            if (view.drawable !== drawable) view.setImageDrawable(drawable)
            if (drawable is AnimatedImageDrawable) {
                if (plays) drawable.start() else drawable.stop()
            }
        },
        modifier = Modifier.fillMaxSize(),
    )
}

/** A muted looping MP4 rendered on a `TextureView` with `MediaPlayer`; pauses off screen or when animations are off. */
@Composable
private fun LoopingVideo(
    file: File,
    plays: Boolean,
    fills: Boolean,
    open: ChatOpen?,
    onError: () -> Unit,
) {
    var failed by remember(file.path) { mutableStateOf(false) }
    if (failed) {
        MediaFailed(isVideo = true, "Couldn’t play this video", open, Modifier.padding(8.dp))
        return
    }
    val controller = remember(file.path, fills) { VideoLoopController(file, fills) { failed = true; onError() } }
    DisposableEffect(controller) { onDispose(controller::dispose) }
    LaunchedEffect(controller, plays) { controller.setPlaying(plays) }
    AndroidView(
        factory = { context ->
            TextureView(context).apply {
                isOpaque = false
                surfaceTextureListener = controller.listener(this)
                if (isAvailable) controller.attach(this, surfaceTexture!!)
            }
        },
        update = { controller.applyTransform(it) },
        modifier = Modifier.fillMaxSize(),
    )
}

private class VideoLoopController(
    private val file: File,
    private val fills: Boolean,
    private val onError: () -> Unit,
) {
    private var player: MediaPlayer? = null
    private var surface: Surface? = null
    private var view: TextureView? = null
    private var videoW = 0
    private var videoH = 0
    private var prepared = false
    private var wantsPlay = false
    private var disposed = false

    fun listener(textureView: TextureView) = object : TextureView.SurfaceTextureListener {
        override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) = attach(textureView, st)
        override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) = applyTransform(textureView)
        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
            detachSurface()
            return true
        }
        override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }

    fun attach(textureView: TextureView, st: SurfaceTexture) {
        if (disposed || player != null) return
        view = textureView
        val s = Surface(st)
        surface = s
        val mp = MediaPlayer()
        player = mp
        try {
            mp.setSurface(s)
            mp.setDataSource(file.path)
            mp.isLooping = true
            mp.setVolume(0f, 0f)
            mp.setOnVideoSizeChangedListener { ready, w, h ->
                if (disposed || player !== ready) return@setOnVideoSizeChangedListener
                videoW = w
                videoH = h
                view?.let(::applyTransform)
            }
            mp.setOnPreparedListener { ready ->
                if (disposed || player !== ready) return@setOnPreparedListener
                prepared = true
                videoW = ready.videoWidth
                videoH = ready.videoHeight
                view?.let(::applyTransform)
                if (wantsPlay) ready.start() else ready.seekTo(0)
            }
            mp.setOnErrorListener { failedPlayer, _, _ ->
                if (!disposed && player === failedPlayer) onError()
                true
            }
            mp.prepareAsync()
        } catch (_: Exception) {
            detachSurface()
            onError()
        }
    }

    fun setPlaying(play: Boolean) {
        wantsPlay = play
        val mp = player ?: return
        if (!prepared || disposed) return
        try {
            if (play && !mp.isPlaying) mp.start()
            else if (!play && mp.isPlaying) mp.pause()
        } catch (_: IllegalStateException) {
            // Player already stopped or released.
        }
    }

    fun applyTransform(textureView: TextureView) {
        val vw = textureView.width.toFloat()
        val vh = textureView.height.toFloat()
        if (videoW <= 0 || videoH <= 0 || vw <= 0f || vh <= 0f) return
        val viewRatio = vw / vh
        val videoRatio = videoW.toFloat() / videoH.toFloat()
        val (scaleX, scaleY) = if (fills) {
            if (videoRatio > viewRatio) videoRatio / viewRatio to 1f else 1f to viewRatio / videoRatio
        } else {
            if (videoRatio > viewRatio) 1f to viewRatio / videoRatio else videoRatio / viewRatio to 1f
        }
        textureView.setTransform(Matrix().apply { setScale(scaleX, scaleY, vw / 2f, vh / 2f) })
    }

    /** Temporary teardown when Android destroys the TextureView surface; a later `attach` recreates the player. */
    fun detachSurface() {
        prepared = false
        try {
            player?.release()
        } catch (_: Exception) {
        }
        player = null
        surface?.release()
        surface = null
        view = null
    }

    /** Permanent disposal when the composable leaves the tree. */
    fun dispose() {
        if (disposed) return
        disposed = true
        detachSurface()
    }
}

/** A document or other non-media file inside the network's bubble. */
@Composable
internal fun FileBubbleRow(file: ChatMessage.File, ink: Color, open: ChatOpen?) {
    if (!file.present) {
        CouldntShow(icon = iconForFile(file.kind), words = "Not on your computer", ink = ink, open = open)
        return
    }
    val context = LocalContext.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(
            Modifier.size(36.dp).background(ink.copy(alpha = 0.08f), RoundedCornerShape(Brand.control)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(iconForFile(file.kind)), contentDescription = null, Modifier.size(20.dp), tint = ink)
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(
                file.name?.ifBlank { null } ?: wordOf(file.kind),
                style = body(ink).copy(fontWeight = FontWeight.SemiBold),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            file.size?.takeIf { it > 0 }?.let { bytes ->
                BasicText(Formatter.formatShortFileSize(context, bytes), style = small(ink.copy(alpha = 0.7f)))
            }
        }
    }
}

/** A photo or video tile that failed to load or play, or is not on the computer. */
@Composable
internal fun MediaFailed(isVideo: Boolean, words: String, open: ChatOpen?, modifier: Modifier = Modifier) {
    val muted = Brand.current.muted
    Column(
        modifier.semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painterResource(if (isVideo) R.drawable.ic_play_off else R.drawable.ic_photo),
            contentDescription = null,
            Modifier.size(24.dp),
            tint = muted,
        )
        BasicText(words, style = small(muted).copy(textAlign = TextAlign.Center))
        open?.let { OpenInAppLink(it, Brand.current.ai) }
    }
}

@Composable
internal fun CouldntShow(icon: Int, words: String, ink: Color, open: ChatOpen?) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(icon), contentDescription = null, Modifier.size(18.dp), tint = ink.copy(alpha = 0.75f))
            BasicText(words, style = small(ink.copy(alpha = 0.85f)))
        }
        open?.let { OpenInAppLink(it, ink) }
    }
}

@Composable
private fun OpenInAppLink(open: ChatOpen, colour: Color) {
    val safeUrl = open.openableUrl ?: return
    val openLink = LocalOpenLink.current
    BasicText(
        open.label,
        Modifier
            .clip(RoundedCornerShape(Brand.control))
            .clickable(role = Role.Button) { openLink(safeUrl) }
            .padding(horizontal = 6.dp, vertical = 2.dp),
        style = small(colour).copy(fontWeight = FontWeight.SemiBold),
    )
}

internal fun iconForFile(kind: String): Int = when (kind) {
    "photo" -> R.drawable.ic_photo
    "video" -> R.drawable.ic_play
    "voice" -> R.drawable.ic_wave
    else -> R.drawable.ic_doc
}

internal fun iconForUnavailable(kind: String): Int = when (kind) {
    "photo" -> R.drawable.ic_photo
    "video" -> R.drawable.ic_play_off
    "voice" -> R.drawable.ic_wave
    "file" -> R.drawable.ic_doc
    else -> R.drawable.ic_chat
}
