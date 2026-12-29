package com.ericedouard.life.settings.networks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import com.ericedouard.life.App
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.title
import kotlinx.coroutines.launch

/** Removing a bridged messaging network (`ui-proposals.html` screen 2, Gap 116). */
internal data class RemoveNetworkPage(val source: String, val label: String) : SettingsPlace {
    private sealed interface Stage {
        data object Ask : Stage
        data object Removing : Stage
        data class Removed(val logoutWarning: String?) : Stage
        data class Failed(val message: String) : Stage
    }

    @Composable
    override fun Content(app: App) {
        val scope = rememberCoroutineScope()
        var stage by remember { mutableStateOf<Stage>(Stage.Ask) }
        val isOffline = app.isLifeReached == false

        fun runRemove() {
            stage = Stage.Removing
            scope.launch {
                try {
                    val api = app.store.api() ?: throw IllegalStateException("Not connected")
                    val reply = api.removeMessagingNetwork(source)
                    app.store.networks.readAgain()
                    app.store.settingsModel.refresh()
                    stage = Stage.Removed(reply.logoutWarning)
                } catch (e: Throwable) {
                    val msg = e.message?.takeIf { it.isNotBlank() }
                        ?: "Life no longer reads $label, but some files are left on your computer."
                    stage = Stage.Failed(msg)
                }
            }
        }

        PageFrame(app, label) { padding ->
            SettingsColumn(padding) {
                Column(
                    Modifier.fillMaxWidth().inset.padding(vertical = 12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    when (val current = stage) {
                        Stage.Ask -> {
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
                                Pill("Cancel", primary = false, Modifier.weight(1f)) { app.pages.back() }
                                Pill("Remove", primary = true, Modifier.weight(1f).alpha(if (isOffline) 0.45f else 1f)) {
                                    if (!isOffline) runRemove()
                                }
                            }
                        }
                        Stage.Removing -> {
                            BasicText(
                                "Removing $label",
                                Modifier.semantics { heading() },
                                style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                            )
                            CircularProgressIndicator(Modifier.size(28.dp), color = Brand.current.muted, strokeWidth = 3.dp)
                        }
                        is Stage.Removed -> {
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
                            Pill("Done", primary = true, Modifier.fillMaxWidth()) {
                                app.pages.back()
                                app.pages.back()
                            }
                        }
                        is Stage.Failed -> {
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
    }
}
