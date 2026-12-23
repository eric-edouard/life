package com.ericedouard.life.pairing

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.dp
import com.ericedouard.life.PairLink
import com.ericedouard.life.addressWords
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Line
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** What the last pairing did, in words; a problem is said in `flag`. */
data class PairNote(val words: String, val isProblem: Boolean)

/** Pairing: where each half stands, a link waiting for his yes, and the ways to bring one (scan, paste). */
@Composable
fun PairingSheet(
    status: PairingStatus,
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
            offered.life?.let { Line("Life", brand.ai, addressWords(it.origin)) }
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
