package com.ericedouard.life.connection

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/**
 * Replaces `AskField` on the Life tab while the paired computer is moving (twin of iOS `HostMovePausedBar`):
 * explains Ask Life is paused, reassures local voice recordings stay safe, and launches the pairing scanner
 * or manual code entry directly without hunting through Settings or unpairing first.
 */
@Composable
fun HostMovePausedBar(
    isMac: Boolean,
    pendingRecordings: Int,
    onConnect: () -> Unit,
    onManualCode: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val computer = if (isMac) "Mac" else "computer"
    val recordingsNote = if (pendingRecordings > 0) {
        val noun = if (pendingRecordings == 1) "recording waits" else "recordings wait"
        "$pendingRecordings local $noun safely on this phone to sync once your new $computer connects."
    } else {
        "Local voice recordings stay safe on this phone until your new $computer connects."
    }

    Box(modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Panel {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BasicText("Moving your Life", style = heading(brand.ink))
                    BasicText(HostMoveState.pausedMessage(isMac), style = body(brand.muted))
                    BasicText(recordingsNote, style = small(brand.muted))
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Pill(HostMoveState.connectActionTitle(isMac), primary = true, Modifier.fillMaxWidth(), onClick = onConnect)
                    Pill("I see a code", primary = false, Modifier.fillMaxWidth(), onClick = onManualCode)
                }
            }
        }
    }
}
