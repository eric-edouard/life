package com.ericedouard.life

import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.withTimeoutOrNull
import android.text.format.DateUtils
import java.net.URI
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** What draws over the thread: these two sheets, nothing else. */
enum class Sheet { Recorder, Pairing }

/** What the last pairing did, in words; a problem is said in `flag`. */
data class PairNote(val words: String, val isProblem: Boolean)

/** The title, and the two ways out of the thread, each with its status dot. */
@Composable
fun TopBar(status: Status, open: (Sheet) -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText("Life", Modifier.weight(1f), style = title(brand.ink))
        Chip("Recorder", recorderTone(status, brand)) { open(Sheet.Recorder) }
        Chip("Pair", if (status.life != null) brand.ok else brand.muted) { open(Sheet.Pairing) }
    }
}

@Composable
private fun Chip(label: String, tone: Color, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.background(brand.tint, RoundedCornerShape(50)).clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).background(tone, CircleShape))
        BasicText(label, Modifier.padding(start = 8.dp), style = small(brand.ink))
    }
}

private fun recorderTone(status: Status, brand: Brand) = when {
    status.uploadError != null -> brand.flag
    status.recorderConnected || status.syncing -> brand.ok
    else -> brand.muted
}

/** A sheet over the thread: the thread dims behind it, a tap there closes it. */
@Composable
fun OutsideThread(close: () -> Unit, content: @Composable () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.4f))
            .clickable(MutableInteractionSource(), indication = null, onClick = close),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            Modifier.fillMaxWidth()
                .background(brand.page, RoundedCornerShape(topStart = Brand.panel, topEnd = Brand.panel))
                .clickable(MutableInteractionSource(), indication = null) {}
                .safeDrawingPadding().imePadding().padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) { content() }
    }
}

/** The Omi: what the last drain did, the last upload, the queue, and the sync switch. */
@Composable
fun RecorderSheet(status: Status, sync: (Boolean) -> Unit) {
    val brand = Brand.current
    BasicText("Recorder", style = title(brand.ink))
    BasicText(
        "Say “Hey Life” and make a request with your Omi. Life can reply after the recording syncs and is transcribed. Android doesn’t give instant feedback yet.",
        style = small(brand.muted),
    )
    Panel {
        Line("Recorder", recorderTone(status, brand), if (status.syncing) status.recorder else "Sync off")
        Line(
            "Last upload",
            if (status.uploadError != null) brand.flag else if (status.lastUpload != null) brand.ok else brand.muted,
            status.uploadError
                ?: status.lastUpload?.let { DateUtils.getRelativeTimeSpanString(it).toString() }
                ?: "None yet",
        )
        Line("Queue", if (status.queued > 0) brand.ai else brand.ok, "${status.queued} records")
        Line("Voice server", if (status.server != null) brand.ok else brand.muted, status.server ?: "Not paired")
    }
    val context = LocalContext.current
    val store = Store.of(context)
    var saved by remember { mutableStateOf(store.recorder) }
    if (status.syncing && saved == null) {
        var devices by remember { mutableStateOf(setOf<String>()) }
        var scanning by remember { mutableStateOf(true) }
        LaunchedEffect(scanning) {
            if (scanning) {
                devices = emptySet()
                withTimeoutOrNull(SCAN_MILLIS) {
                    nearbyOmis(context).catch { }.collect { devices += it.address }
                }
                scanning = false
            }
        }
        devices.forEach { address ->
            Pill("Use Omi $address", primary = false, Modifier.fillMaxWidth()) {
                store.recorder = address
                saved = address
            }
        }
        if (scanning) BasicText("Looking for your Omi…", style = title(brand.muted))
        else Pill("Scan again", primary = false, Modifier.fillMaxWidth()) { scanning = true }
    }
    Pill(if (status.syncing) "Stop syncing" else "Start syncing", primary = !status.syncing, Modifier.fillMaxWidth()) {
        sync(!status.syncing)
    }
}

/** Pairing: where each half stands, a link waiting for his yes, and the ways to bring one (scan, paste). */
@Composable
fun PairingSheet(
    status: Status,
    offered: PairLink?,
    note: PairNote?,
    scan: () -> Unit,
    paste: (String) -> Unit,
    confirm: (PairLink) -> Unit,
    dismiss: () -> Unit,
) {
    val brand = Brand.current
    BasicText("Pair", style = title(brand.ink))
    Panel {
        Line("Life", if (status.life != null) brand.ok else brand.muted, status.life ?: "Not paired")
        Line("Voice server", if (status.server != null) brand.ok else brand.muted, status.server ?: "Not paired")
    }
    note?.let { BasicText(it.words, style = small(if (it.isProblem) brand.flag else brand.muted)) }
    if (offered != null) {
        BasicText("Pair this phone with:", style = body(brand.ink))
        Panel {
            offered.life?.let { Line("Life", brand.ai, URI(it.origin).host) }
            offered.server?.let { Line("Voice server", brand.ai, it.host) }
        }
        Pill("Pair", primary = true, Modifier.fillMaxWidth()) { confirm(offered) }
        Pill("Cancel", primary = false, Modifier.fillMaxWidth(), onClick = dismiss)
        return
    }
    Pill("Scan the code", primary = status.life == null, Modifier.fillMaxWidth(), onClick = scan)
    var link by remember { mutableStateOf("") }
    Row(
        Modifier.fillMaxWidth().background(brand.tint, RoundedCornerShape(50)).padding(start = 18.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
            if (link.isEmpty()) BasicText("Or paste a pairing link", style = body(brand.muted))
            BasicTextField(link, { link = it }, Modifier.fillMaxWidth(), singleLine = true, textStyle = body(brand.ink), cursorBrush = SolidColor(brand.ink))
        }
        if (link.isNotBlank()) Pill("Use", primary = true) { paste(link).also { link = "" } }
    }
}

@Composable
private fun Panel(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(Brand.current.card, RoundedCornerShape(Brand.block)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) { content() }
}

/** A label, then a status dot paired with its word. */
@Composable
private fun Line(label: String, tone: Color, value: String) {
    val brand = Brand.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        BasicText(label, style = body(brand.muted))
        // Right-aligned; a long value wraps beside its dot and the label keeps its width.
        Row(
            Modifier.weight(1f).padding(start = 16.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(8.dp).background(tone, CircleShape))
            BasicText(
                value, Modifier.padding(start = 8.dp).weight(1f, fill = false),
                style = TextStyle(fontFamily = Brand.mono, fontWeight = FontWeight.Medium, fontSize = 13.sp, color = brand.ink),
            )
        }
    }
}
