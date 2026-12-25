package com.ericedouard.life.sealedpage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote

/**
 * Isolated offline preview of a private artifact revision (`life:artifact:<id>/<rev>`, A099),
 * ported from `ArtifactPreviewPage.swift`.
 * Verifies manifest + wrapper + inner `srcdoc` SHA-256 digests before rendering; scripts run ONLY for `html` drafts
 * whose host sandbox permits `allow-scripts`, never for `markdown`.
 */
data class ArtifactPreviewPage(val ref: ArtifactRef, val title: String? = null) : Page {
    private sealed interface State {
        data object Loading : State
        data object Failed : State
        data class Ready(
            val title: String,
            val prepared: PreparedArtifactPreview,
            val allowsScripts: Boolean,
        ) : State
    }

    @Composable
    override fun Content(app: App) {
        var state by remember(ref) { mutableStateOf<State>(State.Loading) }
        var attempt by remember(ref) { mutableIntStateOf(0) }
        val isOutOfReach = app.thread.outOfReachSince != null
        var wasOutOfReach by remember { mutableStateOf(isOutOfReach) }

        LaunchedEffect(isOutOfReach) {
            if (wasOutOfReach && !isOutOfReach && state is State.Failed) attempt++
            wasOutOfReach = isOutOfReach
        }

        LaunchedEffect(ref, attempt) {
            state = State.Loading
            val api = app.store.api()
            if (api == null) {
                state = State.Failed
                return@LaunchedEffect
            }
            val payload = try {
                api.readArtifactPreview(ref)
            } catch (_: LifeError) {
                null
            }
            // Paired again meanwhile: never draw another Life's artifact.
            if (app.store.api()?.pairingId != api.pairingId) {
                state = State.Failed
                return@LaunchedEffect
            }
            val prepared = payload?.let(ArtifactPreviewSecurity::prepare)
            state = if (payload != null && prepared != null) {
                State.Ready(
                    title = payload.manifest.title.ifBlank { title ?: "Preview" },
                    prepared = prepared,
                    allowsScripts = payload.manifest.format == "html" && prepared.sandboxAllowsScripts,
                )
            } else {
                State.Failed
            }
        }

        val pageTitle = (state as? State.Ready)?.title ?: title ?: "Preview"
        PageFrame(app, pageTitle) { padding ->
            Box(Modifier.fillMaxSize().padding(padding), Alignment.Center) {
                androidx.compose.runtime.LaunchedEffect(state) {
                    when (state) {
                        State.Failed -> app.store.reportUiFailure("artifact_preview", "shown")
                        is State.Ready -> app.store.uiFailures.clear("artifact_preview")
                        State.Loading -> {}
                    }
                }
                when (val shown = state) {
                    State.Loading -> QuietNote("Reading…")
                    State.Failed -> Column(
                        Modifier.padding(24.dp),
                        Arrangement.spacedBy(12.dp),
                        Alignment.CenterHorizontally,
                    ) {
                        QuietNote("Life couldn’t open this private preview.")
                        Pill("Try again", primary = false) {
                            app.store.reportUiFailure("artifact_preview", "retry")
                            attempt++
                        }
                    }
                    is State.Ready -> SealedPreviewWebView(
                        prepared = shown.prepared,
                        allowsScripts = shown.allowsScripts,
                        proxy = app.store.sealedProxy,
                        onFailed = { state = State.Failed },
                    )
                }
            }
        }
    }
}
