package com.ericedouard.life.messaging

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.FileProvider
import com.ericedouard.life.R
import com.ericedouard.life.files.ChatFileForm
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.io.File
import java.util.UUID
import kotlinx.coroutines.delay

/**
 * Long-press focus dialog (`MessageFocus.swift` + `ReactionBar.swift`):
 * quick reactions capsule above (with `mine` highlighted so tapping unreacts, `+` for any emoji when allowed),
 * and per-chat action menu below (time, Reply, Unsend destructive, Copy, Hide/Show in Life).
 */
@Composable
internal fun MessageFocusOverlay(
    time: String,
    quick: QuickReactions?,
    mine: String?,
    acts: List<MessageAct>,
    onReact: (String) -> Unit,
    onMoreEmoji: () -> Unit,
    onAct: (MessageAct) -> Unit,
    onDismiss: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val reducedMotion = isReducedMotion
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        val view = LocalView.current
        SideEffect {
            (view.parent as? DialogWindowProvider)?.window?.setDimAmount(0f)
        }
        var shown by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) { shown = true }

        val scrimAlpha by animateFloatAsState(
            targetValue = if (shown) 0.56f else 0f,
            animationSpec = if (reducedMotion) snap() else tween(200),
            label = "focusScrim",
        )
        val menuScale by animateFloatAsState(
            targetValue = if (shown) 1f else 0.88f,
            animationSpec = if (reducedMotion) snap() else spring(dampingRatio = 0.82f, stiffness = Spring.StiffnessMedium),
            label = "focusMenuScale",
        )
        val menuAlpha by animateFloatAsState(
            targetValue = if (shown) 1f else 0f,
            animationSpec = if (reducedMotion) snap() else tween(160),
            label = "focusMenuAlpha",
        )

        Box(Modifier.fillMaxSize()) {
            Box(
                Modifier
                    .fillMaxSize()
                    .graphicsLayer { alpha = scrimAlpha }
                    .background(Color.Black)
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = onDismiss,
                    ),
            )
            Column(
                Modifier
                    .align(Alignment.Center)
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (quick != null) {
                    Row(
                        Modifier
                            .graphicsLayer { alpha = menuAlpha }
                            .clip(CircleShape)
                            .background(brand.card)
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 6.dp, vertical = 4.dp)
                            .semantics { contentDescription = "Reactions" },
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        quick.keys.forEachIndexed { index, key ->
                            val isMine = key == mine
                            StaggeredReactionItem(order = index, reducedMotion = reducedMotion) {
                                Box(
                                    Modifier
                                        .size(48.dp)
                                        .clip(CircleShape)
                                        .background(if (isMine) brand.tint else brand.card)
                                        .clickable(role = Role.Button) {
                                            haptics.performHapticFeedback(
                                                if (isMine) HapticFeedbackType.ContextClick else HapticFeedbackType.Confirm,
                                            )
                                            onDismiss()
                                            onReact(key)
                                        }
                                        .semantics { contentDescription = if (isMine) "Remove your $key" else "React with $key" },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    BasicText(key, style = body(brand.ink).copy(fontSize = 22.sp))
                                }
                            }
                        }
                        if (quick.hasMore) {
                            StaggeredReactionItem(order = quick.keys.size, reducedMotion = reducedMotion) {
                                Box(
                                    Modifier
                                        .size(48.dp)
                                        .clip(CircleShape)
                                        .background(brand.tint)
                                        .clickable(role = Role.Button) {
                                            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                                            onDismiss()
                                            onMoreEmoji()
                                        }
                                        .semantics { contentDescription = "More reactions" },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(painterResource(R.drawable.ic_plus), contentDescription = null, Modifier.size(18.dp), tint = brand.ink)
                                }
                            }
                        }
                    }
                }

                Column(
                    Modifier
                        .graphicsLayer {
                            scaleX = menuScale
                            scaleY = menuScale
                            alpha = menuAlpha
                        }
                        .widthIn(min = 240.dp, max = 300.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(brand.card)
                        .padding(vertical = 8.dp),
                ) {
                    BasicText(
                        time,
                        Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                        style = small(brand.muted).copy(fontFeatureSettings = "tnum"),
                    )
                    for (act in acts) {
                        val (label, icon, isDestructive) = when (act) {
                            MessageAct.Reply -> Triple("Reply", R.drawable.ic_reply, false)
                            MessageAct.Edit -> Triple("Edit", R.drawable.ic_reply, false)
                            is MessageAct.Unsend -> Triple("Unsend", R.drawable.ic_close, true)
                            MessageAct.Forward -> Triple("Forward", R.drawable.ic_send, false)
                            MessageAct.CopyWords -> Triple("Copy", R.drawable.ic_copy, false)
                            MessageAct.CopyPhoto -> Triple("Copy photo", R.drawable.ic_photo, false)
                            is MessageAct.Hide -> Triple(if (act.toHidden) "Hide in Life" else "Show in Life again", R.drawable.ic_muted, false)
                        }
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .clickable(role = Role.Button) {
                                    haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onDismiss()
                                    onAct(act)
                                }
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Icon(
                                painterResource(icon),
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                                tint = if (isDestructive) brand.flag else brand.ink,
                            )
                            BasicText(
                                label,
                                style = body(if (isDestructive) brand.flag else brand.ink),
                            )
                        }
                    }
                }
            }
        }
    }
}

/** One emoji button popping in from 0.3x with a 25 ms stagger (`ReactionBar.swift`), instant under reduced motion. */
@Composable
private fun StaggeredReactionItem(order: Int, reducedMotion: Boolean, content: @Composable () -> Unit) {
    val progress = remember { Animatable(if (reducedMotion) 1f else 0f) }
    LaunchedEffect(reducedMotion) {
        if (reducedMotion) {
            progress.snapTo(1f)
        } else {
            if (order > 0) delay(order * 25L)
            progress.animateTo(1f, spring(dampingRatio = 0.68f, stiffness = Spring.StiffnessMediumLow))
        }
    }
    Box(
        Modifier.graphicsLayer {
            val p = progress.value
            val s = if (reducedMotion) 1f else 0.3f + 0.7f * p
            scaleX = s
            scaleY = s
            alpha = p.coerceIn(0f, 1f)
        },
    ) { content() }
}

/** Confirmation before unsending for everyone, explicitly naming the network's time limit. */
@Composable
internal fun UnsendConfirmDialog(
    windowSeconds: Int?,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Unsend for everyone?") },
        text = { Text(unsendConfirmText(windowSeconds)) },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text("Unsend", color = Brand.current.flag)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}

/** Sheet listing who added a reaction pill. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReactionWhoSheet(reaction: ChatMessage.Reaction, onDismiss: () -> Unit) {
    val brand = Brand.current
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = brand.page) {
        Column(
            Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText("${reaction.key}  ${reaction.count}", style = heading(brand.ink))
            if (reaction.names.isEmpty()) {
                BasicText(if (reaction.mine) "You" else "${reaction.count}", style = body(brand.muted))
            } else {
                reaction.names.forEach { name ->
                    BasicText(name, style = body(brand.ink))
                }
            }
        }
    }
}

/** Lightweight emoji picker dialog (accepts any emoji via system emoji keyboard, zero extra deps). */
@Composable
internal fun EmojiPickDialog(onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val brand = Brand.current
    var input by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("React with emoji") },
        text = {
            BasicTextField(
                value = input,
                onValueChange = { input = it },
                textStyle = body(brand.ink).copy(fontSize = 24.sp),
                cursorBrush = SolidColor(brand.ink),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = {
                    val trimmed = input.trim()
                    if (trimmed.isNotEmpty()) {
                        onDismiss()
                        onPick(trimmed)
                    }
                }),
                modifier = Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(12.dp)).padding(12.dp),
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val trimmed = input.trim()
                    if (trimmed.isNotEmpty()) {
                        onDismiss()
                        onPick(trimmed)
                    }
                },
            ) { Text("React", fontWeight = FontWeight.SemiBold) }
        },
    )
}

/** Copies plain text to Android's clipboard. */
internal fun copyWordsToClipboard(context: Context, text: String) {
    val cm = context.getSystemService(ClipboardManager::class.java) ?: return
    cm.setPrimaryClip(ClipData.newPlainText("Message", text))
}

internal const val COPIED_PHOTOS_DIR = "opened/copied"

/** Unique per-copy cache path so copied photos never collide and can be wiped cleanly on unpair. */
internal fun copiedPhotoFile(cacheDir: File, mime: String): File {
    val dir = File(cacheDir, COPIED_PHOTOS_DIR).apply { mkdirs() }
    val ext = when {
        mime.contains("png") -> "png"
        mime.contains("webp") -> "webp"
        else -> "jpg"
    }
    return File(dir, "${UUID.randomUUID()}.$ext")
}

/** Deletes all copied photos from cache on unpair or pairing change. */
internal fun clearCopiedPhotos(cacheDir: File) {
    File(cacheDir, COPIED_PHOTOS_DIR).deleteRecursively()
}

/** Downloads `file`'s full bytes via `ChatMedia` into cache and shares a `FileProvider` URI via `ClipData.newUri`. */
internal suspend fun copyPhotoToClipboard(
    context: Context,
    media: ChatMedia,
    file: ChatMessage.File,
): Boolean {
    val token = file.token ?: return false
    val bytes = media.readBytes(token, ChatFileForm.FULL) ?: return false
    return runCatching {
        val target = copiedPhotoFile(context.cacheDir, file.mime).apply { writeBytes(bytes) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", target)
        val cm = context.getSystemService(ClipboardManager::class.java) ?: return@runCatching false
        cm.setPrimaryClip(ClipData.newUri(context.contentResolver, file.name ?: "Photo", uri))
        true
    }.getOrDefault(false)
}
