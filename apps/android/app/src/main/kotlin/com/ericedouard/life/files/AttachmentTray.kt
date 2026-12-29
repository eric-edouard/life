package com.ericedouard.life.files

import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.io.File

/** One item shown in the composer's attachment tray, shared by Life's [FileTray] and the side chat. */
data class TrayAttachment(
    val id: String,
    val name: String,
    val type: String,
    val size: Long,
    val bytes: File,
    val isReady: Boolean,
    val share: Float = if (isReady) 1f else 0f,
    val failure: String? = null,
    val isWaitingForLife: Boolean = false,
    val cachePicture: Boolean = true,
    val onRemove: () -> Unit,
    val onRetry: (() -> Unit)? = null,
) {
    val isUploading: Boolean get() = !isReady && failure == null
}

/** What he added to the field of `subject`, over its words: each photo a square, each other file a card with its name
 * and size, how far it is, and its way out. It moves sideways past the field's width. */
@Composable
fun AttachmentTray(tray: FileTray, subject: String) {
    val held = tray.of(subject)
    if (held.isEmpty()) return
    val items = held.map { attachment ->
        TrayAttachment(
            id = attachment.id,
            name = attachment.name,
            type = attachment.type,
            size = attachment.size,
            bytes = attachment.bytes,
            isReady = attachment.sent != null,
            share = attachment.share,
            failure = attachment.failure,
            isWaitingForLife = tray.isWaitingForLife,
            cachePicture = true,
            onRemove = { tray.remove(attachment) },
            onRetry = if (attachment.failure != null) ({ tray.retry(attachment) }) else null,
        )
    }
    AttachmentTrayItems(items = items, isWaitingForLife = tray.isWaitingForLife)
}

/** Shared horizontal tray of waiting attachments over a composer field. */
@Composable
fun AttachmentTrayItems(
    items: List<TrayAttachment>,
    isWaitingForLife: Boolean = false,
) {
    if (items.isEmpty()) return
    // The phone's own lock would cut a long one again and again.
    val isGoing = items.any { it.isUploading } && !isWaitingForLife
    Column(if (isGoing) Modifier.keepScreenOn() else Modifier) {
        Row(
            Modifier.horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, top = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items.forEach { item -> key(item.id) { TrayTile(item) } }
        }
        val problem = items.firstNotNullOfOrNull { it.failure }
        when {
            problem != null -> BasicText("$problem Tap it to try again.", Modifier.padding(horizontal = 18.dp, vertical = 6.dp), style = small(Brand.current.flag))
            isWaitingForLife && items.any { it.isUploading } ->
                BasicText("Goes once your computer answers", Modifier.padding(horizontal = 18.dp, vertical = 6.dp), style = small(Brand.current.muted))
        }
    }
}

@Composable
private fun TrayTile(attachment: TrayAttachment) {
    val brand = Brand.current
    val picture = if (attachment.type.startsWith("image/")) {
        smallPicture(attachment.id, cache = attachment.cachePicture) { attachment.bytes }
    } else null
    val retry = attachment.onRetry
    Box {
        Box(
            Modifier.clip(RoundedCornerShape(Brand.block)).background(brand.card)
                .then(if (retry != null) Modifier.clickable(onClick = retry) else Modifier)
                // Its words, how it goes and what a tap does, said as one.
                .clearAndSetSemantics {
                    contentDescription = attachment.name
                    stateDescription = when {
                        attachment.failure != null -> attachment.failure
                        attachment.isReady -> "Ready"
                        attachment.isWaitingForLife -> "Waiting for your computer"
                        else -> "Uploading, ${(attachment.share * 100).toInt()}%"
                    }
                    if (retry != null) onClick("Try again") { retry(); true }
                },
        ) {
            if (picture != null) {
                Image(picture, contentDescription = null, Modifier.size(TILE), contentScale = ContentScale.Crop)
                if (!attachment.isReady) Box(Modifier.size(TILE).background(brand.page.copy(alpha = 0.6f)), Alignment.Center) { Mark(attachment.failure != null, attachment.share) }
            } else {
                Column(Modifier.width(TILE * 1.8f).heightIn(min = TILE).padding(12.dp), Arrangement.spacedBy(4.dp)) {
                    if (!attachment.isReady) Mark(attachment.failure != null, attachment.share)
                    else Icon(painterResource(R.drawable.ic_doc), contentDescription = null, Modifier.size(20.dp), tint = brand.muted)
                    FileWords(attachment.name, attachment.size)
                }
            }
        }
        IconButton(attachment.onRemove, Modifier.align(Alignment.TopEnd)) {
            Box(Modifier.size(24.dp).background(brand.page, CircleShape), Alignment.Center) {
                Icon(painterResource(R.drawable.ic_close), contentDescription = "Remove ${attachment.name}", Modifier.size(14.dp), tint = brand.ink)
            }
        }
    }
}

/** How much of it went, as a ring that fills; after a failure, the way to try again. */
@Composable
private fun Mark(isFailed: Boolean, share: Float) {
    val brand = Brand.current
    if (isFailed) Icon(painterResource(R.drawable.ic_undo), contentDescription = null, Modifier.size(20.dp), tint = brand.ink)
    else CircularProgressIndicator({ share }, Modifier.size(20.dp), color = brand.ink, trackColor = brand.tint, strokeWidth = 2.dp)
}

@Composable
private fun FileWords(name: String, size: Long?) {
    val brand = Brand.current
    BasicText(name, style = body(brand.ink), maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
    size?.let { BasicText(Formatter.formatShortFileSize(LocalContext.current, it), style = small(brand.muted)) }
}

/** The photos and files of his sent ask, over his words: the phone's copy, else Life's. A tap opens one full page. */
@Composable
fun SentFiles(files: List<ThreadFile>, tray: FileTray, open: (ThreadFile) -> Unit) =
    SentFiles(files = files, loadFile = tray::onPhone, open = open, cachePictures = true)

/** Shared sent-file chips used by both the Life thread and the side chat. `open` null draws read-only chips (e.g. while sending). */
@Composable
fun SentFiles(
    files: List<ThreadFile>,
    loadFile: suspend (ThreadFile) -> File?,
    open: ((ThreadFile) -> Unit)? = null,
    cachePictures: Boolean = true,
) {
    val brand = Brand.current
    Row(Modifier.horizontalScroll(rememberScrollState(), reverseScrolling = true), Arrangement.spacedBy(8.dp)) {
        files.forEach { file ->
            val picture = if (file.isImage) smallPicture(file.id, cache = cachePictures) { loadFile(file) } else null
            Box(
                Modifier
                    .clip(RoundedCornerShape(Brand.block))
                    .background(brand.tint)
                    .then(if (open != null) Modifier.clickable { open(file) } else Modifier)
                    .clearAndSetSemantics {
                        contentDescription = file.name
                        if (open != null) {
                            role = Role.Button
                            onClick("Open") { open(file); true }
                        }
                    },
            ) {
                if (picture != null) Image(picture, contentDescription = null, Modifier.size(TILE * 1.4f), contentScale = ContentScale.Crop)
                else Row(Modifier.width(TILE * 2.4f).padding(12.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Icon(painterResource(if (file.isImage) R.drawable.ic_photo else R.drawable.ic_doc), contentDescription = null, Modifier.size(24.dp), tint = brand.muted)
                    Column { FileWords(file.name, file.size) }
                }
            }
        }
    }
}

private val TILE = 88.dp
