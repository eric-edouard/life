package com.ericedouard.life.settings.phone

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.pendant.PairPendantPage
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.listed
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoiceRing
import com.ericedouard.life.voice.VoiceSampleMode
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/**
 * Unified Hey Life page (Order V6 — rows C28, C33, C35, C70, C87, C88, C159):
 * readiness hero with one-tap blocker fix, 7-day wake counts, Sound Journey, live "Just heard" feed, and settings.
 * A paused pendant is a choice, NEVER a warning.
 */
@Composable
internal fun HeyLifeContent(app: App) {
    val brand = Brand.current
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val model = app.store.settingsModel
    val view = model.view
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    val chosenPendant by app.store.pendant.chosen.collectAsStateWithLifecycle()
    val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
    val lifeStatus by app.store.pairing.status.collectAsStateWithLifecycle()
    val lifePairingId = lifeStatus.life
    val place = com.ericedouard.life.pendant.pendantPlace(app)
    val isElsewhere = place is com.ericedouard.life.pendant.ReportedPendant.Place.Elsewhere
    val hasPendant = chosenPendant != null || isElsewhere
    val timeFormat = remember(context) { DateFormat.getTimeFormat(context) }

    var readiness by remember(activeVoicePairingId, lifePairingId) { mutableStateOf<HeyLifeReadiness?>(null) }
    var latestTurns by remember(activeVoicePairingId, lifePairingId) { mutableStateOf<LatestTurns?>(null) }
    var isReading by remember(activeVoicePairingId, lifePairingId) { mutableStateOf(true) }
    var refreshNonce by remember(activeVoicePairingId, lifePairingId) { mutableIntStateOf(0) }

    LaunchedEffect(lifecycleOwner, activeVoicePairingId, lifePairingId, refreshNonce) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val expectedVoice = activeVoicePairingId
            val expectedLife = app.store.pairing.load()?.pairingId
            fun samePairing(): Boolean =
                app.store.currentVoicePairingId() == expectedVoice && app.store.pairing.load()?.pairingId == expectedLife

            isReading = true
            model.refresh()
            app.voice.readStatus()
            model.refreshIntegrations()
            val nextReadiness = try {
                app.store.api()?.takeIf { it.pairingId == expectedLife }?.readHeyLifeReadiness()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            val nextTurns = try {
                app.store.latestTurnsFor(expectedVoice)?.latest()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (!samePairing()) return@repeatOnLifecycle
            readiness = nextReadiness
            latestTurns = nextTurns
            isReading = false

            while (true) {
                delay(2_000L)
                val polled = try {
                    app.store.latestTurnsFor(expectedVoice)?.latest()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                if (!samePairing()) return@repeatOnLifecycle
                latestTurns = polled
            }
        }
    }

    val voiceState = when (app.voice.status?.state) {
        OwnerVoiceStatus.State.Ready -> HeyLifeSetup.Voice.Known
        OwnerVoiceStatus.State.Needed, OwnerVoiceStatus.State.Retry -> HeyLifeSetup.Voice.Unknown
        else -> null
    }
    val needsWords = if (view?.setupSteps != null) {
        view.setupStep("transcription")?.state in setOf(
            ListedSetupStep.State.Needed,
            ListedSetupStep.State.Waiting,
            ListedSetupStep.State.Broken,
        )
    } else {
        val speechStep = view?.macStep("transcription")
        speechStep != null && (speechStep.needsHim || speechStep.status == MacStep.Status.Waiting)
    }
    val heyLifeSetting = view?.setting(SettingsMap.HEY_LIFE)
    val isHeyLifeOn = heyLifeSetting?.let(model::shown)?.isOn
    val isComputerAway = app.isLifeReached == false
    val betweenSyncs = chosenPendant != null && pendant.link == PendantLink.Resting
    val isPendantAway = chosenPendant != null && !pendant.link.isUp && pendant.link != PendantLink.Resting
    val isAiSignedOut = HeyLifeSetup.isAiSignedOut(model.integrations?.firstOrNull { it.id == "ai" })
    val setup = HeyLifeSetup(
        needsWords = needsWords,
        voice = voiceState,
        hasPendant = hasPendant,
        isOn = isHeyLifeOn,
        readiness = readiness,
        isComputerAway = isComputerAway,
        isPendantAway = isPendantAway,
        isAiSignedOut = isAiSignedOut,
    )
    val step = setup.next
    val journey = SoundJourney.compute(
        status = pendant,
        hasPendant = hasPendant,
        wordless = latestTurns?.wordless,
        isPaired = activeVoicePairingId != null,
        isComputerAway = isComputerAway,
        nowMillis = System.currentTimeMillis(),
        betweenSyncs = betweenSyncs,
        formatTime = { ms -> timeFormat.format(Date(ms)) },
    )

    PageFrame(app, "Hey Life") { padding ->
        ScrollingColumn(padding) {
            Column(
                Modifier.fillMaxWidth().padding(vertical = 8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                VoiceRing(
                    sampleCount = app.voice.status?.samples ?: 0,
                    isConfirmed = step == HeyLifeSetup.Step.Ready,
                )
                BasicText(
                    setup.line(isReading),
                    style = heading(if (step.needsHim) brand.flag else brand.ink).copy(textAlign = TextAlign.Center),
                )
                step.fixLabel?.let { label ->
                    Pill(label, primary = step.needsHim, Modifier.fillMaxWidth()) {
                        when (step) {
                            HeyLifeSetup.Step.Words -> app.openSettings(SettingsOpening(listOf(SettingsPath.SpeechToText)))
                            HeyLifeSetup.Step.ComputerAway, HeyLifeSetup.Step.Unread -> refreshNonce += 1
                            HeyLifeSetup.Step.Voice, HeyLifeSetup.Step.MoreVoice ->
                                app.pages.open(RecordVoicePage(VoiceSampleMode.Phrase, activeVoicePairingId))
                            HeyLifeSetup.Step.NeedsPendant -> app.pages.open(PairPendantPage)
                            HeyLifeSetup.Step.PendantAway -> app.pages.open(PendantPage)
                            HeyLifeSetup.Step.AiSignedOut -> app.openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.AiUsage))))
                            HeyLifeSetup.Step.TryIt ->
                                app.pages.open(RecordVoicePage(VoiceSampleMode.WakeSeed, activeVoicePairingId))
                            HeyLifeSetup.Step.Off, HeyLifeSetup.Step.Ready -> Unit
                        }
                    }
                }
            }

            readiness?.let { r ->
                SettingsHeading("Last ${r.wakes.windowDays} days")
                Panel {
                    PlainRow("Verified wakes", "${r.wakes.verified}")
                    PlainRow("Refused for voice", "${r.wakes.refusedForVoice}")
                    if (r.missedWakeTurns.isNotEmpty()) {
                        PlainRow("Missed wake turns (30 days)", "${r.missedWakeTurns.size}")
                    }
                }
            }

            SettingsHeading("Sound’s journey")
            SoundJourneyView(journey)

            SettingsHeading("Just heard")
            JustHeardSection(latestTurns, formatTime = { ms -> timeFormat.format(Date(ms)) })

            if (view != null) {
                SettingsHeading("Settings")
                heyLifeSetting?.takeIf { it in view.listed(place) }?.let { SettingLine(app, view, it) }
                SettingsRow(
                    app,
                    SettingsPath.VoiceRecognition,
                    "Voice recognition",
                    when (app.voice.status?.isConfirmed) {
                        true -> "Knows your voice"
                        false -> "Not confirmed"
                        null -> null
                    },
                )
            }
        }
    }
}

@Composable
internal fun JustHeardSection(latest: LatestTurns?, formatTime: (Long) -> String) {
    val brand = Brand.current
    val wordless = latest?.wordless
    if (wordless != null && wordless.seconds > 0.0 && wordless.blockedBy == null) {
        val duration = SoundJourney.heldWords((wordless.seconds * 1_000.0).toLong())
        val label = when {
            wordless.writingSeconds > 0.0 -> "Transcribing, $duration of audio left"
            wordless.queuedSeconds > 0.0 -> "$duration of audio waiting for transcription"
            else -> "Receiving audio, $duration"
        }
        Panel { BasicText(label, style = body(brand.muted)) }
    }
    val passages = latest?.passages?.filter { it.lines.isNotEmpty() }.orEmpty()
    if (passages.isEmpty()) {
        QuietNote(
            if (latest == null) "Waiting for your computer…"
            else "Words appear here after your computer transcribes speech.",
        )
        return
    }
    for (passage in passages) {
        key(passage.jobId) {
            var mediaOpen by remember(passage.jobId) { mutableStateOf(false) }
            Panel {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        BasicText(
                            passage.startMillis?.let(formatTime) ?: "",
                            style = small(brand.muted),
                        )
                        val voiceStatus = when (passage.voices) {
                            LatestTurns.Listening.Waiting -> "Waiting to identify"
                            LatestTurns.Listening.Identifying -> "Identifying voices"
                            LatestTurns.Listening.Off -> "Voices aren’t identified"
                            LatestTurns.Listening.Done, LatestTurns.Listening.Unknown -> null
                        }
                        voiceStatus?.let { BasicText(it, style = small(brand.muted)) }
                    }
                    if (passage.isMediaStretch && !mediaOpen) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable(role = Role.Button) { mediaOpen = true }
                                .padding(vertical = 8.dp),
                        ) {
                            BasicText(passage.mediaFoldLabel, style = small(brand.muted))
                        }
                    } else {
                        for (line in passage.lines) {
                            JustHeardLine(line)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun JustHeardLine(line: LatestTurns.Turn) {
    val brand = Brand.current
    val isGuess = line.speaker.state == LatestTurns.VoiceState.Guess
    val label = line.speaker.displayName
    Row(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {
                contentDescription = "${line.speaker.spokenName}. ${line.text}"
            },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier
                .size(28.dp)
                .clip(CircleShape)
                .background(if (isGuess) brand.ai.copy(alpha = 0.16f) else brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(R.drawable.ic_person),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = if (isGuess) brand.ai else brand.ink,
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            if (label != null) {
                BasicText(label, style = small(if (isGuess) brand.ai else brand.ink))
            }
            BasicText(line.text, style = body(brand.ink))
        }
    }
}
