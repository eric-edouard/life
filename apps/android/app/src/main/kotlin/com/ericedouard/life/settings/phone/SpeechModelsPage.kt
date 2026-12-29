package com.ericedouard.life.settings.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** Computer page row for Mac local speech models (`ui-proposals.html` screen 1, Gap 71). */
@Composable
internal fun SpeechModelsRow(app: App, state: SettingsView.SpeechModelsState) {
    when (state.state) {
        "needs_consent" -> {
            Row(
                Modifier.fillMaxWidth().inset.padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    BasicText("Speech", style = heading(Brand.current.ink))
                    BasicText("Off. Recordings wait.", style = small(Brand.current.muted))
                }
                val isEnabled = app.isLifeReached != false
                Pill("Download", primary = true, Modifier.alpha(if (isEnabled) 1f else 0.45f)) {
                    if (isEnabled) app.pages.open(SpeechModelsPage)
                }
            }
        }
        "downloading" -> SettingsRow("Speech", state.line ?: "Downloading speech models…") {
            app.pages.open(SpeechModelsPage)
        }
        "failed" -> SettingsRow("Speech", state.reason ?: "Download failed", isFlagged = true) {
            app.pages.open(SpeechModelsPage)
        }
        "ready" -> SettingsRow("Speech", "On") {
            app.pages.open(SpeechModelsPage)
        }
    }
}

/** Consent, download progress, failure, and ready page for Mac local speech models (`ui-proposals.html` screen 1). */
internal data object SpeechModelsPage : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        val model = app.store.settingsModel
        val scope = rememberCoroutineScope()
        var isStarting by remember { mutableStateOf(false) }
        var failure by remember { mutableStateOf<String?>(null) }
        val state = model.view?.speechModels

        LaunchedEffect(state?.state, isStarting) {
            while (true) {
                model.refresh()
                val now = model.view?.speechModels?.state
                if (now != "downloading" && !isStarting) break
                delay(2000)
            }
        }

        PageFrame(app, "Speech") { padding ->
            SettingsColumn(padding) {
                when (state?.state) {
                    "needs_consent" -> {
                        val isRecognitionOnly = state.mode == "recognition"
                        SpeechHeader(
                            title = if (isRecognitionOnly) "Recognize voices here?" else "Turn speech into text here?",
                            subtitle = if (isRecognitionOnly) "This Mac then knows who is speaking."
                            else "Your recordings are then written out on this Mac.",
                        )
                        FactLine("Download", if (isRecognitionOnly) "1.2 GB, once" else "3 GB, once")
                        FactLine("Free space needed", "${state.requiredFreeGb ?: if (isRecognitionOnly) 3 else 6} GB")
                        FactLine("Comes from", "Hugging Face, GitHub")
                        Row(
                            Modifier.fillMaxWidth().inset.padding(top = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Pill("Not now", primary = false, Modifier.weight(1f)) { app.pages.back() }
                            val canDownload = !isStarting && app.isLifeReached != false
                            Pill(
                                if (isStarting) "Starting…" else "Download",
                                primary = true,
                                Modifier.weight(1f).alpha(if (canDownload) 1f else 0.45f),
                            ) {
                                if (!canDownload) return@Pill
                                scope.launch {
                                    isStarting = true
                                    failure = null
                                    val saved = model.save("voice.speechModelsConsent", JsonPrimitive(true), confirmed = true)
                                    when (saved) {
                                        is SettingSave.Refused -> failure = saved.why
                                        is SettingSave.Unknown -> failure = saved.why
                                        SettingSave.Passed -> failure = "Try again."
                                        SettingSave.Saved -> model.refresh()
                                    }
                                    isStarting = false
                                }
                            }
                        }
                    }
                    "downloading" -> {
                        val pct = (state.percent ?: 0).coerceIn(0, 100)
                        SpeechHeader(
                            title = "Downloading speech models",
                            subtitle = "You can close this. It carries on.",
                        )
                        Box(
                            Modifier.fillMaxWidth().inset.height(8.dp)
                                .clip(RoundedCornerShape(99.dp))
                                .background(Brand.current.card),
                        ) {
                            Box(
                                Modifier.fillMaxWidth((pct / 100f).coerceAtLeast(0.04f))
                                    .height(8.dp)
                                    .clip(RoundedCornerShape(99.dp))
                                    .background(Brand.current.ink),
                            )
                        }
                        Row(
                            Modifier.fillMaxWidth().inset.padding(top = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            BasicText(speechSizeLabel(state.line), style = small(Brand.current.muted))
                            BasicText("$pct%", style = small(Brand.current.muted))
                        }
                        Pill("Close", primary = false, Modifier.fillMaxWidth().inset.padding(top = 12.dp)) {
                            app.pages.back()
                        }
                    }
                    "failed" -> {
                        val reason = state.reason ?: "The speech download didn’t finish."
                        val isSpace = reason.contains("Free ", ignoreCase = true) || reason.contains("GB")
                        SpeechHeader(
                            title = if (isSpace) "Not enough space" else "Download failed",
                            subtitle = reason,
                        )
                        Pill("Close", primary = false, Modifier.fillMaxWidth().inset.padding(top = 12.dp)) {
                            app.pages.back()
                        }
                    }
                    else -> {
                        SpeechHeader(
                            title = "Speech is ready",
                            subtitle = "New recordings are written out on this Mac.",
                        )
                        Pill("Done", primary = true, Modifier.fillMaxWidth().inset.padding(top = 12.dp)) {
                            app.pages.back()
                        }
                    }
                }
                failure?.let { Said(it, isProblem = true) }
            }
        }
    }
}

@Composable
private fun SpeechHeader(title: String, subtitle: String) {
    Column(
        Modifier.fillMaxWidth().inset.padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(
            title,
            Modifier.semantics { heading() },
            style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
        )
        BasicText(subtitle, style = body(Brand.current.muted).copy(textAlign = TextAlign.Center))
    }
}

@Composable
private fun FactLine(label: String, value: String) {
    Row(
        Modifier.fillMaxWidth().inset.padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        BasicText(label, style = body(Brand.current.muted))
        BasicText(value, style = heading(Brand.current.ink))
    }
}

internal fun speechSizeLabel(line: String?): String {
    if (line == null) return "Preparing…"
    val stripped = line.removePrefix("Downloading speech models… ")
    val idx = stripped.indexOf(" (")
    return if (idx >= 0) stripped.substring(0, idx) else stripped
}
