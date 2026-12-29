package com.ericedouard.life.settings.networks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.title
import kotlinx.coroutines.launch

private sealed interface RemoveNetworkStage {
    data object Ask : RemoveNetworkStage
    data object Removing : RemoveNetworkStage
    data class Removed(val logoutWarning: String?) : RemoveNetworkStage
    data class Failed(val message: String) : RemoveNetworkStage
}

/** Removing a bridged messaging network (`ui-proposals.html` screen 2, Gap 116). */
@Composable
internal fun RemoveNetworkContent(
    padding: PaddingValues,
    label: String,
    isOffline: Boolean,
    remove: suspend () -> NetworkRemoveReply,
    onCancel: () -> Unit,
    onDone: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var stage by remember { mutableStateOf<RemoveNetworkStage>(RemoveNetworkStage.Ask) }

    fun runRemove() {
        stage = RemoveNetworkStage.Removing
        scope.launch {
            try {
                val reply = remove()
                stage = RemoveNetworkStage.Removed(reply.logoutWarning)
            } catch (e: Throwable) {
                val msg = e.message?.takeIf { it.isNotBlank() }
                    ?: "Life no longer reads $label, but some files are left on your computer."
                stage = RemoveNetworkStage.Failed(msg)
            }
        }
    }

    SettingsColumn(padding) {
        Column(
            Modifier.fillMaxWidth().inset.padding(vertical = 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (val current = stage) {
                RemoveNetworkStage.Ask -> {
                    BasicText(
                        "Remove $label?",
                        Modifier.semantics { heading() },
                        style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                    )
                    BasicText(
                        "Life stops reading and sending there. Messages it already has stay. To come back, sign in again.",
                        style = body(Brand.current.muted).copy(textAlign = TextAlign.Center),
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Pill("Cancel", primary = false, Modifier.weight(1f), onClick = onCancel)
                        Pill("Remove", primary = true, Modifier.weight(1f).alpha(if (isOffline) 0.45f else 1f)) {
                            if (!isOffline) runRemove()
                        }
                    }
                }
                RemoveNetworkStage.Removing -> {
                    BasicText(
                        "Removing $label",
                        Modifier.semantics { heading() },
                        style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                    )
                    CircularProgressIndicator(Modifier.size(28.dp), color = Brand.current.muted, strokeWidth = 3.dp)
                }
                is RemoveNetworkStage.Removed -> {
                    BasicText(
                        "$label is removed",
                        Modifier.semantics { heading() },
                        style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                    )
                    BasicText(
                        if (current.logoutWarning == null) "Your older messages are still in Life."
                        else "$label didn’t confirm the sign out. Check Linked devices in $label.",
                        style = body(Brand.current.muted).copy(textAlign = TextAlign.Center),
                    )
                    Pill("Done", primary = true, Modifier.fillMaxWidth(), onClick = onDone)
                }
                is RemoveNetworkStage.Failed -> {
                    BasicText(
                        "Not fully removed",
                        Modifier.semantics { heading() },
                        style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                    )
                    BasicText(
                        current.message,
                        style = body(Brand.current.muted).copy(textAlign = TextAlign.Center),
                    )
                    Pill("Try again", primary = true, Modifier.fillMaxWidth().alpha(if (isOffline) 0.45f else 1f)) {
                        if (!isOffline) runRemove()
                    }
                }
            }
        }
    }
}
