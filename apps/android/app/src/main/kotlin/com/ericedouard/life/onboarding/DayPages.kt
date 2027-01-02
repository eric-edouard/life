package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import com.ericedouard.life.settings.ComputerStepStage
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.OpenUpdates
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.changeSetting
import com.ericedouard.life.settings.changeSettings
import com.ericedouard.life.settings.ComputerStepSheet
import com.ericedouard.life.settings.phone.KeptAudio
import com.ericedouard.life.settings.phone.KeptVoices
import com.ericedouard.life.settings.phone.RecordingPrivacyChoice
import com.ericedouard.life.settings.phone.RecordingPrivacyExample
import com.ericedouard.life.settings.phone.currentRecordingPrivacy
import com.ericedouard.life.settings.phone.hasCustomRecordingPrivacy
import com.ericedouard.life.settings.with
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.openInCustomTab
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoiceSampleMode
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** Copy for a setup moment completed on the computer or via phone OAuth sign-in. */
data class ComputerMomentWords(
    val title: String,
    val lead: String,
    val doneTitle: String,
    val doneLead: String,
)

/**
 * A moment driven by the computer (`awake`, `backup`, `answers`, `google`, `transcription`). For `agents` and `google`,
 * offers direct phone OAuth sign-in via Custom Tab + loopback when supported, falling back cleanly to `ComputerStepSheet`.
 */
@Composable
fun ComputerMomentPage(
    app: App,
    words: ComputerMomentWords,
    stepId: String,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
    picture: (@Composable (Boolean) -> Unit)? = null,
) {
    val canSignInOnPhone = stepId in ComputerSignInOffer.steps
    val scope = rememberCoroutineScope()
    var showSheet by remember(stepId) { mutableStateOf(false) }
    var usePhoneSignIn by remember(stepId) { mutableStateOf(false) }
    var isTurningOn by remember(stepId) { mutableStateOf(false) }

    // Mirror iOS `ComputerPages.swift:56-67`: if `host.neverSleep` was turned off earlier,
    // automatically re-enable it before opening the computer sheet for the Awake/power step.
    fun openComputerStep() {
        if (isTurningOn) return
        val isNeverSleepStep = stepId == "power" || stepId == "neverSleep"
        val never = if (isNeverSleepStep) app.store.settingsModel.view?.setting("host.neverSleep") else null
        if (never != null && never.value == JsonPrimitive(false)) {
            isTurningOn = true
            scope.launch {
                runCatching {
                    app.store.api()?.changeSetting("host.neverSleep", JsonPrimitive(true), confirmed = true)
                    app.store.settingsModel.refresh()
                }
                isTurningOn = false
                showSheet = true
            }
        } else {
            showSheet = true
        }
    }

    val showingPhoneSignIn = usePhoneSignIn && !isLit
    DaySwap(id = showingPhoneSignIn, value = showingPhoneSignIn) { inPhoneSignIn ->
        if (inPhoneSignIn) {
            PhoneSignInStep(
                app = app,
                words = words,
                stepId = stepId,
                picture = picture,
                onAtComputer = {
                    usePhoneSignIn = false
                    openComputerStep()
                },
                onDone = { leave(DayLeave.Next) },
            )
        } else {
            DayPage(
                heading = if (isLit) words.doneTitle else words.title,
                lead = if (isLit) words.doneLead else words.lead,
                picture = picture?.let { draw -> { draw(isLit) } },
                foot = {
                    if (isLit) {
                        Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
                    } else if (canSignInOnPhone) {
                        Pill("Sign in", primary = true, Modifier.fillMaxWidth()) { usePhoneSignIn = true }
                    } else {
                        Pill(
                            if (isTurningOn) "Opening…" else "Open it on my computer",
                            primary = true,
                            Modifier.fillMaxWidth(),
                        ) { openComputerStep() }
                    }
                },
            )
        }
    }

    if (showSheet) {
        ComputerStepSheet(app, stepId = stepId, opensAtOnce = true) {
            showSheet = false
        }
    }
}

@Composable
internal fun PhoneSignInStep(
    app: App,
    words: ComputerMomentWords,
    stepId: String,
    picture: (@Composable (Boolean) -> Unit)? = null,
    /** From Google accounts: the account to sign in to again, empty for one more. */
    googleAddress: String? = null,
    doneLabel: String = "Next",
    onAtComputer: () -> Unit,
    onDone: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val isGoogle = stepId == "google"
    val isKnown = !googleAddress.isNullOrEmpty()
    val addressState = rememberTextFieldState(googleAddress.orEmpty())
    var offer by remember(stepId) { mutableStateOf<ComputerSignInOffer?>(null) }
    var isSigningIn by remember(stepId) { mutableStateOf(false) }
    var isSignedIn by remember(stepId) { mutableStateOf(false) }
    var failure by remember(stepId) { mutableStateOf<String?>(null) }

    val runner = remember(app, context) {
        PhoneSignInRunner(
            currentPairingId = { app.store.pairing.load()?.pairingId },
            startRemote = { id, body ->
                app.store.api()?.takeIf { it.pairingId == id }?.startComputerSignIn(body)
                    ?: throw LifeError.NotPaired
            },
            finishRemote = { id, flow, callback ->
                app.store.api()?.takeIf { it.pairingId == id }?.finishComputerSignIn(flow, callback)
                    ?: throw LifeError.NotPaired
            },
            cancelRemote = { id, flow ->
                app.store.api()?.takeIf { it.pairingId == id }?.cancelComputerSignIn(flow)
            },
            openBrowser = { url -> openInCustomTab(context, url) },
        )
    }

    LaunchedEffect(stepId) {
        val api = app.store.api() ?: return@LaunchedEffect onAtComputer()
        val read = runCatching { api.readComputerSignIn() }.getOrNull()
        if (read == null || (!isGoogle && read.accounts.isEmpty())) {
            onAtComputer()
            return@LaunchedEffect
        }
        offer = read
        if (googleAddress == null) read.googleAddress?.let {
            addressState.edit { replace(0, length, it) }
        }
    }

    fun start(body: Map<String, String>) {
        if (isSigningIn) return
        isSigningIn = true
        failure = null
        scope.launch {
            when (val end = runner.run(body)) {
                PhoneSignInEnd.Done -> {
                    isSignedIn = true
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    app.store.settingsModel.refresh()
                }
                PhoneSignInEnd.AtComputer -> onAtComputer()
                is PhoneSignInEnd.Failed -> failure = end.reason
                PhoneSignInEnd.Stopped -> {}
            }
            isSigningIn = false
        }
    }

    val loaded = offer
    val accounts = loaded?.accounts.orEmpty()
    DayPage(
        heading = if (isSignedIn) words.doneTitle else words.title,
        lead = if (isSignedIn) "You’re signed in." else words.lead,
        picture = picture?.let { draw -> { draw(isSignedIn) } },
        middle = {
            if (!isSignedIn && isGoogle && !isKnown && loaded != null) {
                TextField(
                    state = addressState,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Your Google address") },
                    keyboardOptions = KeyboardOptions(
                        autoCorrectEnabled = false,
                        keyboardType = KeyboardType.Email,
                        imeAction = ImeAction.Done,
                    ),
                    lineLimits = TextFieldLineLimits.SingleLine,
                )
            }
            failure?.let { BasicText(it, style = small(Brand.current.flag)) }
        },
        foot = {
            when {
                isSignedIn -> Pill(doneLabel, primary = true, Modifier.fillMaxWidth(), onClick = onDone)
                loaded == null || isSigningIn -> DayWait(if (isSigningIn) "Waiting for sign-in" else "Checking your computer")
                isGoogle -> {
                    Pill("Sign in", primary = true, Modifier.fillMaxWidth()) {
                        val typed = addressState.text.toString().trim()
                        if ('@' !in typed) failure = "Type your Google address first."
                        else start(mapOf("address" to typed, "what" to stepId))
                    }
                    Pill("Finish at my computer", primary = false, Modifier.fillMaxWidth(), onClick = onAtComputer)
                }
                else -> {
                    accounts.forEachIndexed { idx, account ->
                        val label = if (accounts.size > 1) "Sign in to ${account.label}" else "Sign in"
                        Pill(label, primary = idx == 0, Modifier.fillMaxWidth()) {
                            start(mapOf("account" to account.id, "what" to stepId))
                        }
                    }
                    Pill("Finish at my computer", primary = false, Modifier.fillMaxWidth(), onClick = onAtComputer)
                }
            }
        },
    )
}

/** Voice page: speech-to-text computer step first if needed, then record a voice sample or continue (rows C61, C69). */
@Composable
fun VoicePage(
    app: App,
    walk: SetupWalk,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
) {
    val needsTranscription = !isLit && walk.isToDo("transcription")
    DaySwap(id = needsTranscription, value = needsTranscription) { onTranscription ->
        if (onTranscription) {
            ComputerMomentPage(
                app = app,
                words = ComputerMomentWords(
                    title = "Turn speech into words",
                    lead = "Your computer needs a service for this.\nPick one there, once.",
                    doneTitle = "Speech becomes words",
                    doneLead = "Next, your voice.",
                ),
                stepId = "transcription",
                isLit = false,
                leave = leave,
                picture = { KnownVoicePicture(isKnown = it) },
            )
        } else {
            val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
            WhileInFront { app.voice.readStatus() }
            val status = app.voice.status
            val isReady = isLit || status?.state == OwnerVoiceStatus.State.Ready
            val needsUpdate = app.voice.needsUpdate.takeIf { !isReady }
            val isUnavailable = status?.state == OwnerVoiceStatus.State.Unavailable ||
                status?.state == OwnerVoiceStatus.State.Busy ||
                status?.canRecord == false
            val needsPairing = !isReady && !isUnavailable && needsUpdate == null && activeVoicePairingId == null
            val canRecord = !isReady && !isUnavailable && needsUpdate == null && activeVoicePairingId != null
            DayPage(
                heading = when {
                    isReady -> "Life knows your voice"
                    needsUpdate != null -> "Update Life first"
                    isUnavailable -> "Voice setup isn’t available"
                    needsPairing -> "Pair again for voice"
                    else -> "Teach Life your voice"
                },
                lead = when {
                    isReady -> "Your pendant knows when you speak."
                    needsUpdate != null -> needsUpdate
                    isUnavailable -> status?.unknownLine ?: "Try again in a moment."
                    needsPairing -> "This phone needs to pair with your computer again for this."
                    else -> "Read a few lines aloud.\nIt takes 20 seconds, somewhere quiet."
                },
                picture = { KnownVoicePicture(isKnown = isReady) },
                foot = {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (canRecord) {
                            Pill("Record your voice", primary = true, Modifier.fillMaxWidth()) {
                                app.pages.open(RecordVoicePage(VoiceSampleMode.Phrase, activeVoicePairingId))
                            }
                            Pill("Continue", primary = false, Modifier.fillMaxWidth()) {
                                leave(DayLeave.Later)
                            }
                        } else if (needsUpdate != null) {
                            OpenUpdates(app, primary = true, Modifier.fillMaxWidth())
                            Pill("Continue", primary = false, Modifier.fillMaxWidth()) {
                                leave(DayLeave.Later)
                            }
                        } else if (needsPairing) {
                            Pill("Pair again", primary = true, Modifier.fillMaxWidth()) {
                                app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(PhonePage.Pair))))
                            }
                            Pill("Continue", primary = false, Modifier.fillMaxWidth()) {
                                leave(DayLeave.Later)
                            }
                        } else {
                            Pill(if (isReady) "Next" else "Continue", primary = true, Modifier.fillMaxWidth()) {
                                leave(if (isReady) DayLeave.Next else DayLeave.Later)
                            }
                        }
                    }
                },
            )
        }
    }
}

/**
 * Recording privacy onboarding page (`docs/design/2026-12-28-recording-privacy/build.md` §3):
 * shown right after the owner's voice is taught when `myConversationsNeeds == nothing` and no choice differs from
 * the defaults. Saves both settings in one `change_setting` call on Continue; skipping saves nothing.
 */
@Composable
fun RecordingPrivacyOnboardingPage(
    app: App,
    leave: (DayLeave) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val model = app.store.settingsModel
    // Back on this page, what he saved, here or in Settings; My conversations is only the first suggestion.
    val saved = app.setup.recordingPrivacyAnswer
        ?: currentRecordingPrivacy(model.view, model::shown)?.takeIf { hasCustomRecordingPrivacy(model.view) }
    var voices by remember { mutableStateOf(saved?.voices ?: KeptVoices.MyConversations) }
    var keepAudio by remember { mutableStateOf(saved?.audio != KeptAudio.Words) }
    var isSaving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    val choice = RecordingPrivacyChoice(
        voices = voices,
        audio = if (keepAudio) KeptAudio.AudioAndWords else KeptAudio.Words,
    )

    DayPage(
        heading = "Whose voices should Life keep?",
        lead = choice.voicesLine,
        picture = { RecordingPrivacyExample(voices = choice.voices, audio = choice.audio) },
        middle = {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ChoiceSelector(
                    label = "Whose voices should Life keep?",
                    choices = KeptVoices.entries.map { it to it.label },
                    selection = voices,
                    isEnabled = !isSaving,
                ) { voices = it }
                SwitchRow(
                    title = "Keep the audio",
                    detail = choice.onboardingAudioLine,
                    isOn = keepAudio,
                    isEnabled = !isSaving,
                ) { keepAudio = it }
                failure?.let { BasicText(it, style = small(Brand.current.flag)) }
            }
        },
        foot = {
            Pill(if (isSaving) "Saving…" else "Continue", primary = true, Modifier.fillMaxWidth()) {
                if (isSaving) return@Pill
                isSaving = true
                failure = null
                scope.launch {
                    val outcome = model.changeTogether { api ->
                        api.changeSettings(choice.changesFrom(saved = null), confirmed = true)
                    }
                    isSaving = false
                    if (outcome == null) {
                        failure = LifeError.NotPaired.reason
                        return@launch
                    }
                    val (result, _) = outcome
                    result.fold(
                        onSuccess = {
                            if (!choice.isEverythingKept) app.store.clearClipCache()
                            app.setup.recordingPrivacyAnswer = choice
                            leave(DayLeave.Next)
                        },
                        onFailure = { error ->
                            failure = (error as? LifeError)?.reason ?: error.message ?: "Couldn’t save this setting."
                        },
                    )
                }
            }
        },
    )
}

/** A sign-in to Google or an AI account (`stepId`) over the page. `address`: the account it is for, empty for one more, null for the one the computer knows. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PhoneSignInSheet(
    app: App, words: ComputerMomentWords, address: String? = null, stepId: String = "google", atComputer: () -> Unit, close: () -> Unit,
) = ModalBottomSheet(
    onDismissRequest = close,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = Brand.current.page,
) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 28.dp)) {
        PhoneSignInStep(
            app, words, stepId = stepId, googleAddress = address, doneLabel = "Done", onAtComputer = atComputer, onDone = close,
        )
    }
}

/** His AI account's sign-in over the page, here or at the computer where it can't be done here. */
@Composable
internal fun AiSignInSheet(app: App, close: () -> Unit) {
    var isAtComputer by remember { mutableStateOf(false) }
    val words = remember {
        val view = app.store.settingsModel.view
        val stage = ComputerStepStage.of("agents", view, isOutOfReach = false)
        ComputerMomentWords(title = stage.title, lead = stage.lead, doneTitle = stage.title, doneLead = "")
    }
    if (isAtComputer) ComputerStepSheet(app, "agents", opensAtOnce = true, close = close)
    else PhoneSignInSheet(app, words, stepId = "agents", atComputer = { isAtComputer = true }, close = close)
}
