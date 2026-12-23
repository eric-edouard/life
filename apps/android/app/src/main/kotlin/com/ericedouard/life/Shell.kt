package com.ericedouard.life

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.recorderTone
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title

/** What draws over the thread: these two sheets, nothing else. */
enum class Sheet { Recorder, Pairing }

/** The title, and the two ways out of the thread, each with its status dot. */
@Composable
fun TopBar(pendant: PendantStatus, pairing: PairingStatus, open: (Sheet) -> Unit) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText("Life", Modifier.weight(1f), style = title(brand.ink))
        Chip("Recorder", recorderTone(pendant, brand)) { open(Sheet.Recorder) }
        Chip("Pair", if (pairing.life != null) brand.ok else brand.muted) { open(Sheet.Pairing) }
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
