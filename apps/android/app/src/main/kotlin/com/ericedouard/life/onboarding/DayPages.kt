package com.ericedouard.life.onboarding

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.changeSetting
import com.ericedouard.life.settings.changeSettings
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.phone.KeptAudio
import com.ericedouard.life.settings.phone.KeptVoices
import com.ericedouard.life.settings.phone.RecordingPrivacyChoice
import com.ericedouard.life.settings.phone.RecordingPrivacyExample
import com.ericedouard.life.settings.phone.currentRecordingPrivacy
import com.ericedouard.life.settings.phone.hasCustomRecordingPrivacy
import com.ericedouard.life.settings.pluginSymbolDrawable
import com.ericedouard.life.settings.with
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoiceSampleMode
import java.time.Instant
import kotlinx.coroutines.delay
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
    doneLabel: String = "Next",
    onAtComputer: () -> Unit,
    onDone: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val isGoogle = stepId == "google"
    val addressState = rememberTextFieldState()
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
        read.googleAddress?.let {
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
            if (!isSignedIn && isGoogle && loaded != null) {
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

/**
 * Past page (`PastPage.swift`): chooses which sources Life may read when none are enabled yet, then how far back to
 * read with estimated time and cost words.
 */
@Composable
fun PastPage(
    app: App,
    walk: SetupWalk,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
) {
    val model = app.store.settingsModel
    val scope = rememberCoroutineScope()
    val brand = Brand.current
    var unticked by remember { mutableStateOf(emptySet<String>()) }
    var hasChosenSources by remember { mutableStateOf(false) }
    var pickedFrom by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    val offered = walk.offeredSources
    val showingSources = !isLit && walk.isReadingNothing && offered.isNotEmpty() && !hasChosenSources
    val howFar = model.integrations?.firstOrNull { it.id == "ai" }?.howFarBack
    val choices = howFar?.choices.orEmpty()
    val chosen = choices.firstOrNull { it.from == pickedFrom }
        ?: choices.firstOrNull { it.pick == true }
        ?: choices.firstOrNull()

    LaunchedEffect(choices.isEmpty(), isLit) {
        while (choices.isEmpty() && !isLit) {
            model.refreshIntegrations()
            delay(4_000L)
        }
    }

    fun saveSetting(key: String, value: (com.ericedouard.life.settings.Setting) -> kotlinx.serialization.json.JsonElement, after: () -> Unit) {
        if (isSaving) return
        isSaving = true
        failure = null
        scope.launch {
            val api = app.store.api()
            if (api == null) {
                failure = LifeError.NotPaired.reason
                isSaving = false
                return@launch
            }
            if (model.view?.setting(key) == null) model.refresh()
            val setting = model.view?.setting(key)
            if (setting == null) {
                failure = "Your computer didn’t answer. Try again."
                isSaving = false
                return@launch
            }
            try {
                api.changeSetting(key, value(setting), confirmed = true)
                model.refresh()
                model.refreshIntegrations()
                after()
            } catch (e: LifeError) {
                failure = e.reason
            } finally {
                isSaving = false
            }
        }
    }

    val weeks = (if (isLit) howFar?.picked ?: chosen?.from else chosen?.from)
        ?.let { PastRange.weeks(it, Instant.now()) } ?: 0

    DaySwap(id = showingSources, value = showingSources) { pickingSources ->
        if (pickingSources) {
            val aiName = model.view?.aiOverview?.memory?.provider ?: "Your AI"
            DayPage(
                heading = "What may Life read?",
                lead = "$aiName turns it into your memory,\nnight by night.",
                middle = {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        offered.forEach { source ->
                            val isTicked = source.id !in unticked
                            SourcePickRow(source.name, isTicked) {
                                unticked = if (isTicked) unticked + source.id else unticked - source.id
                            }
                        }
                        failure?.let { BasicText(it, style = small(brand.flag)) }
                    }
                },
                foot = {
                    val anySelected = offered.any { it.id !in unticked }
                    Pill(if (isSaving) "Saving…" else "Read these", primary = anySelected, Modifier.fillMaxWidth()) {
                        if (!anySelected) return@Pill
                        val ids = offered.filter { it.id !in unticked }.mapNotNull { it.source }
                        saveSetting("sources", { setting ->
                            ids.fold(setting.value) { acc, id -> acc.with(JsonPrimitive(id), isIn = true) }
                        }) { hasChosenSources = true }
                    }
                },
            )
        } else {
            DayPage(
                heading = if (isLit) "Reading starts tonight" else "How far back\nshould Life read?",
                lead = if (isLit) "Newest weeks first. Life gets sharper every morning."
                else if (weeks > 0) "About $weeks ${if (weeks == 1) "week" else "weeks"} of your life."
                else "Pick where Life starts reading.",
                picture = { PastPicture(weeks = if (isLit) weeks.coerceAtLeast(1) else weeks) },
                middle = {
                    if (!isLit && chosen != null) {
                        Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            choices.forEach { choice ->
                                ChoiceRow(PastRange.short(choice.label), choice.from == chosen.from) {
                                    pickedFrom = choice.from
                                }
                            }
                            QuietNote(PastRange.words(chosen.hours, chosen.usd))
                            failure?.let { BasicText(it, style = small(brand.flag)) }
                        }
                    }
                },
                foot = {
                    when {
                        isLit -> Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
                        chosen == null -> DayWait("Your computer is counting what it holds")
                        else -> Pill(if (isSaving) "Starting…" else "Start reading", primary = true, Modifier.fillMaxWidth()) {
                            saveSetting("backfillFrom", { JsonPrimitive(chosen.from) }) {}
                        }
                    }
                },
            )
        }
    }
}

@Composable
private fun SourcePickRow(name: String, isTicked: Boolean, onToggle: () -> Unit) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.card)
            .toggleable(value = isTicked, role = Role.Checkbox) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onToggle()
            }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(name, style = heading(brand.ink))
        if (isTicked) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = "Selected", tint = brand.ink, modifier = Modifier.size(20.dp))
        }
    }
}

/**
 * Chats page (`ChatsPage` in `VoiceAndChatsPages.swift`): messaging apps begun at the computer first. Tapping opens
 * phone sign-in (`ReconnectNetwork`) when allowed, else `ComputerStepSheet`.
 */
@Composable
fun ChatsPage(
    app: App,
    walk: SetupWalk,
    isLit: Boolean,
    leave: (DayLeave) -> Unit,
) {
    val offered = walk.chatApps.filter { it.setup != Integration.Setup.Off }
    val apps = offered.ifEmpty { walk.chatApps }
    val hasOne = apps.any { it.setup == Integration.Setup.Connected }
    var sheetStepId by remember { mutableStateOf<String?>(null) }
    val perRow = if (isLargeText) 2 else 4

    DayPage(
        heading = if (isLit) "Your chats are in" else "Where do people\nwrite to you?",
        lead = if (isLit) "Replies wait for your OK, always." else "Life reads them and drafts replies.\nYou send.",
        picture = if (isLit) ({ ChatsPicture(apps.filter { it.setup == Integration.Setup.Connected }) }) else null,
        middle = {
            if (!isLit) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    apps.chunked(perRow).forEach { row ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                            row.forEach { integration ->
                                ChatAppTile(integration, Modifier.weight(1f)) {
                                    val network = integration.network ?: return@ChatAppTile
                                    if (
                                        integration.canAddFromPhone == true ||
                                        integration.setup == Integration.Setup.Unknown ||
                                        (integration.canReconnectFromPhone == true && !integration.needsFullDiskAccess)
                                    ) {
                                        app.openSettings(
                                            SettingsOpening(listOf(SettingsPath.ReconnectNetwork(network, integration.name))),
                                        )
                                    } else {
                                        sheetStepId = integration.id
                                    }
                                }
                            }
                            repeat(perRow - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        },
        foot = {
            if (isLit || hasOne) {
                Pill("Next", primary = true, Modifier.fillMaxWidth()) {
                    leave(if (isLit) DayLeave.Next else DayLeave.Later)
                }
            } else {
                BasicText("Tap one to connect it", style = body(Brand.current.muted))
            }
        },
    )

    sheetStepId?.let { id ->
        ComputerStepSheet(app, stepId = id, opensAtOnce = true) {
            sheetStepId = null
        }
    }
}

@Composable
private fun ChatAppTile(integration: Integration, modifier: Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    val isIn = integration.setup == Integration.Setup.Connected
    val statusWord = when (integration.setup) {
        Integration.Setup.Connected -> "Connected"
        Integration.Setup.Finish -> "Finish it"
        Integration.Setup.SignInAgain -> "Sign in again"
        Integration.Setup.NeedsKeys -> "At your computer"
        Integration.Setup.Offered, Integration.Setup.Off, Integration.Setup.Unknown, null -> null
    }
    Column(
        modifier
            .clip(RoundedCornerShape(Brand.control))
            .clickable(enabled = !isIn, role = Role.Button, onClick = onClick)
            .padding(vertical = 8.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val accent = integration.appearance?.accent
        val fallbackAccent = accent?.resolveArgb(isSystemInDarkTheme())?.let(::Color)
        integration.network?.let { network ->
            NetworkMark(
                network,
                Modifier.size(44.dp),
                fallback = if (accent != null) {
                    {
                        val badgeColor = fallbackAccent ?: brand.muted
                        val iconRes = pluginSymbolDrawable(integration.appearance?.symbol)
                        Box(
                            Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(13.dp))
                                .background(badgeColor.copy(alpha = 0.16f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (iconRes != null) {
                                Icon(
                                    painterResource(iconRes),
                                    contentDescription = null,
                                    modifier = Modifier.size(24.dp),
                                    tint = badgeColor,
                                )
                            } else {
                                BasicText(
                                    integration.name.take(1).uppercase(),
                                    style = heading(badgeColor),
                                )
                            }
                        }
                    }
                } else {
                    null
                },
            )
        }
        BasicText(integration.name, style = small(brand.ink).copy(textAlign = TextAlign.Center))
        statusWord?.let {
            BasicText(it, style = small(if (isIn) brand.ok else brand.muted).copy(textAlign = TextAlign.Center))
        }
    }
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
            val isUnavailable = status?.state == OwnerVoiceStatus.State.Unavailable ||
                status?.state == OwnerVoiceStatus.State.Busy ||
                status?.canRecord == false
            val needsPairing = !isReady && !isUnavailable && activeVoicePairingId == null
            val canRecord = !isReady && !isUnavailable && activeVoicePairingId != null
            DayPage(
                heading = when {
                    isReady -> "Life knows your voice"
                    isUnavailable -> "Voice setup isn’t available"
                    needsPairing -> "Pair again for voice"
                    else -> "Teach Life your voice"
                },
                lead = when {
                    isReady -> "Your pendant knows when you speak."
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
                        } else if (needsPairing) {
                            Pill("Pair again", primary = true, Modifier.fillMaxWidth()) {
                                app.pages.open(PairPage)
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
