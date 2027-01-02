package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import android.text.format.DateFormat
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.App
import com.ericedouard.life.shell.LocalAskField
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ChatFaceView
import com.ericedouard.life.OwnerCodesContent
import com.ericedouard.life.livesScene
import com.ericedouard.life.wantChatPictures
import com.ericedouard.life.answers.Party
import com.ericedouard.life.pendant.PendantState
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.pendant.pendantState
import com.ericedouard.life.people.PartyFace
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.livevoice.changeLiveVoiceKey
import com.ericedouard.life.settings.lives.ConnectLifeSteps
import com.ericedouard.life.settings.lives.ConnectedLifeHistoryRows
import com.ericedouard.life.settings.lives.ConnectedLifeRows
import com.ericedouard.life.settings.lives.ConnectedLivesRows
import com.ericedouard.life.settings.lives.LifeInstructionsRows
import com.ericedouard.life.settings.lives.LivesScene
import com.ericedouard.life.signin.VaultPage
import com.ericedouard.life.update.UpdatesPage
import com.ericedouard.life.update.summary
import com.ericedouard.life.settings.privacy.AboutYouRows
import com.ericedouard.life.settings.agents.AgentsContent
import com.ericedouard.life.settings.agents.AgentsRow
import com.ericedouard.life.settings.ai.AiAccountsPage
import com.ericedouard.life.settings.ai.AiChoiceContent
import com.ericedouard.life.settings.ai.AiScopesRows
import com.ericedouard.life.settings.ai.AiUsageArea
import com.ericedouard.life.settings.networks.ChatFiltersContent
import com.ericedouard.life.settings.networks.ChatFiltersRow
import com.ericedouard.life.settings.phone.ComputerArea
import com.ericedouard.life.settings.phone.COMPUTER_SCREEN_STEP
import com.ericedouard.life.settings.phone.NewVoicesContent
import com.ericedouard.life.settings.phone.RecordingPrivacyRows
import com.ericedouard.life.settings.phone.RememberedScreenContent
import com.ericedouard.life.settings.phone.RememberedScreenRow
import com.ericedouard.life.settings.privacy.ConnectedAppsRows
import com.ericedouard.life.settings.phone.ConnectionAndSetupPage
import com.ericedouard.life.settings.phone.ConnectionContent
import com.ericedouard.life.settings.phone.DiagnosticsContent
import com.ericedouard.life.settings.phone.HeyLifeContent
import com.ericedouard.life.settings.privacy.DataSharing
import com.ericedouard.life.settings.privacy.RecentAIActivity
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import com.ericedouard.life.settings.privacy.DataSourcesRows
import com.ericedouard.life.settings.privacy.GoogleAccountsContent
import com.ericedouard.life.settings.privacy.DiagnosticsRows
import com.ericedouard.life.settings.phone.InterruptionsArea
import com.ericedouard.life.settings.networks.MessageNotificationsBody
import com.ericedouard.life.settings.networks.MessagingNetwork
import com.ericedouard.life.settings.networks.MessagingNetworksContent
import com.ericedouard.life.settings.networks.MessagingNetworksRow
import com.ericedouard.life.settings.networks.NetworkSignInContent
import com.ericedouard.life.settings.phone.NotificationSoundRows
import com.ericedouard.life.settings.phone.NotificationSoundsRows
import com.ericedouard.life.settings.privacy.OtherServicesPage
import com.ericedouard.life.settings.phone.PendantChange
import com.ericedouard.life.settings.phone.PendantLightRows
import com.ericedouard.life.settings.phone.VoicesAndWordsRows
import com.ericedouard.life.settings.phone.PermissionsContent
import com.ericedouard.life.settings.phone.PhoneLook
import com.ericedouard.life.settings.networks.ReadReceiptsContent
import com.ericedouard.life.settings.phone.SetupRows
import com.ericedouard.life.settings.phone.SleepRows
import com.ericedouard.life.settings.phone.SpeechRow
import com.ericedouard.life.settings.phone.SpeechToTextRows
import com.ericedouard.life.settings.phone.TEXT_AND_SPACING
import com.ericedouard.life.settings.phone.TextAndSpacingContent
import com.ericedouard.life.settings.phone.TextPart
import com.ericedouard.life.settings.phone.VoiceRecognitionRows
import com.ericedouard.life.connectionWord
import com.ericedouard.life.isLifeReached
import com.ericedouard.life.settings.ai.limitsSummary
import com.ericedouard.life.settings.phone.NewPhone
import com.ericedouard.life.settings.phone.NewPhoneStage
import com.ericedouard.life.settings.phone.permissionsSummary
import com.ericedouard.life.settings.privacy.sourcesLine
import com.ericedouard.life.shell.PageFrame
import java.util.Date

@Composable
internal fun SettingsPathContent(app: App, path: SettingsPath) = when (path) {
    SettingsPath.Area(SettingsArea.Pendant) -> com.ericedouard.life.pendant.PendantPage.Content(app)
    SettingsPath.Area(SettingsArea.Computer) -> ComputerArea(app) { AreaRows(app, it, SettingsArea.Computer) }
    SettingsPath.Area(SettingsArea.Interruptions) -> InterruptionsArea(
        app,
        blockedChannels = { view -> BlockedChannelRows(INTERRUPTING_CHANNELS, view, app.store.sounds, app.store.reminderRingerStore) },
    ) { AreaRows(app, it, SettingsArea.Interruptions) }
    SettingsPath.Area(SettingsArea.Automation) -> AutomationArea(app)
    SettingsPath.Area(SettingsArea.Security) -> SecurityArea(app)
    SettingsPath.Area(SettingsArea.AiUsage) -> AiUsageArea(app)
    SettingsPath.Area(SettingsArea.Privacy) -> key(app.store.api()?.pairingId) {
        val model = app.store.settingsModel
        val offline by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
        var attempt by remember { mutableIntStateOf(0) }
        val retry = { attempt += 1 }
        val fresh = rememberPrivacyFreshness(offline, attempt) {
            (!offline || model.view == null) && model.refresh() != null
        }
        SettingsFrame(app, SettingsArea.Privacy.title, ask = SettingsAsk.of(SettingsArea.Privacy), retry = retry) { view ->
            DataSharing(app, view)
            val live = fresh && model.failure == null && view.readFrom == app.store.api()?.pairingId
            RecentAIActivity(if (live) view.aiOverview?.privacy else null, retry)
            AreaRows(app, view, SettingsArea.Privacy)
        }
    }
    is SettingsPath.Area -> SettingsFrame(app, path.area.title, ask = SettingsAsk.of(path.area)) { AreaRows(app, it, path.area) }
    SettingsPath.More(SettingsArea.Computer) -> ConnectionAndSetupPage(app)
    is SettingsPath.More -> SettingsFrame(app, path.area.placeTitle, ask = SettingsAsk.of(path.area)) { MoreRows(app, it, path.area) }
    is SettingsPath.Defaults -> SettingsFrame(app, "Defaults", path.area.title, SettingsAsk.of(path.area)) { view ->
        val changed = SettingsMap.changed(path.area, view, com.ericedouard.life.pendant.pendantPlace(app).presence)
        if (changed.isEmpty()) Said(view.unreadLine ?: "Everything here is as Life came.")
        changed.forEach { SettingEditorOf(app, view, it, isNamed = true) }
    }
    is SettingsPath.Ai -> AiChoiceContent(app, path.page)
    SettingsPath.Privacy(PrivacyPage.Sources) ->
        SettingsFrame(app, PrivacyPage.Sources.title, "What can Life read?", SettingsAsk.of(SettingsArea.Privacy)) { DataSourcesRows(app, it) }
    SettingsPath.GoogleAccounts -> GoogleAccountsContent(app)
    SettingsPath.Privacy(PrivacyPage.ConnectedApps) ->
        SettingsFrame(app, PrivacyPage.ConnectedApps.title, "What can reach Life?", SettingsAsk.of(SettingsArea.Security)) { ConnectedAppsRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.AboutYou) ->
        SettingsFrame(app, PrivacyPage.AboutYou.title, ask = SettingsAsk.of(SettingsArea.Privacy)) { AboutYouRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.Hidden) -> HiddenInLifeContent(app)
    SettingsPath.Privacy(PrivacyPage.ConnectedLives) ->
        SettingsFrame(app, PrivacyPage.ConnectedLives.title, ask = SettingsAsk.of(SettingsArea.Privacy)) { ConnectedLivesRows(app.livesScene()) }
    is SettingsPath.ConnectedLife -> {
        val life = app.store.connectedLives.lives?.get(path.id)
        SettingsFrame(app, life?.let { "${it.name}’s Life" } ?: PrivacyPage.ConnectedLives.title, ask = SettingsAsk.of(SettingsArea.Privacy)) {
            ConnectedLifeRows(app.livesScene(), path.id)
        }
    }
    is SettingsPath.ConnectedLifeHistory ->
        SettingsFrame(app, "History", ask = SettingsAsk.of(SettingsArea.Privacy)) { ConnectedLifeHistoryRows(app.livesScene(), path.id) }
    is SettingsPath.LifeInstructions ->
        SettingsFrame(app, "Instructions", ask = SettingsAsk.of(SettingsArea.Privacy)) { LifeInstructionsRows(app.livesScene(), path.id) }
    is SettingsPath.ConnectLife -> SettingsFrame(app, PrivacyPage.ConnectedLives.title, ask = SettingsAsk.of(SettingsArea.Privacy)) {
        val scene = app.livesScene()
        val person = path.person?.let { ref -> scene.people.firstOrNull { it.ref == ref } ?: Party(ref, path.name.orEmpty(), Party.Kind.PERSON) }
        ConnectLifeSteps(scene, person, path.hasCode)
    }
    SettingsPath.Privacy(PrivacyPage.Diagnostics) ->
        SettingsFrame(app, PrivacyPage.Diagnostics.title, "What can Life’s developer see?", SettingsAsk.of(SettingsArea.Privacy)) { DiagnosticsRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.Receipts) -> ReadReceiptsContent(app)
    is SettingsPath.Privacy -> SettingsFrame(app, path.page.title, ask = SettingsAsk.of(SettingsArea.Privacy)) {
        Editors(app, it, SettingsMap.keysOn(path.page))
        SettingGroups(app, it, SettingsMap.groups(path.page, it, com.ericedouard.life.pendant.pendantPlace(app).presence))
    }
    is SettingsPath.Section -> {
        val title = app.store.settingsModel.view?.sections?.firstOrNull { it.id == path.id }?.title.orEmpty()
        SettingsFrame(app, title) { view ->
            view.listed(com.ericedouard.life.pendant.pendantPlace(app).presence)
                .filter { it.section == path.id }
                .forEach { SettingLine(app, view, it) }
        }
    }
    SettingsPath.SpeechToText -> SettingsFrame(app, "Speech to text", "Where are recordings transcribed?", SettingsAsk.of(SettingsArea.Pendant)) {
        SpeechToTextRows(app, it)
    }
    SettingsPath.PendantChange -> PendantChange(app)
    SettingsPath.PendantLight -> SettingsFrame(app, "Light", ask = SettingsAsk.of(SettingsArea.Pendant)) { PendantLightRows(app, it) }
    SettingsPath.RecordingPrivacy -> SettingsFrame(app, "Recording privacy", ask = SettingsAsk.of(SettingsArea.Pendant)) {
        RecordingPrivacyRows(
            it, app.store.settingsModel, app.newVoices, app.store::clearClipCache,
            teachVoice = { app.openSettings(SettingsOpening(listOf(SettingsPath.VoiceRecognition))) },
            tryAgain = { TryAgain(app, "Check again") },
        )
    }
    SettingsPath.NewVoices -> PageFrame(app, "New voices") { padding ->
        NewVoicesContent(
            app.store.settingsModel, app.newVoices, app.store.playback, app.store.voicePairingIdFlow, app.store::newVoices, padding,
        )
    }
    SettingsPath.OwnerVoice -> HeyLifeContent(app)
    SettingsPath.VoiceRecognition ->
        SettingsFrame(app, "Voice recognition", "Does Life know your voice?", SettingsAsk.of(SettingsArea.Pendant)) { VoiceRecognitionRows(app, it) }
    SettingsPath.ComputerSleep -> SettingsFrame(app, "Computer sleep", "When can it sleep?", SettingsAsk.of(SettingsArea.Computer)) { SleepRows(app, it) }
    SettingsPath.RememberedScreen ->
        SettingsFrame(app, "Remember the screen", "Find anything you saw on your computer.", SettingsAsk.of(SettingsArea.Computer)) {
            RememberedScreenContent(
                it, app.store.settingsModel, app.store.screenToday,
                system = app.computerSystem,
                isOff = app.isLifeReached == false,
                isUpdatingComputer = app.hostUpdates.isUpdatingComputer,
                outOfReachReason = app.thread.outOfReachReason,
                excludeOther = { app.openSettings(SettingsOpening(listOf(SettingsPath.Value(SettingsMap.EXCLUDED_APPS)))) },
            ) { words -> OnComputer(app, COMPUTER_SCREEN_STEP, words, isPrimary = true) }
        }
    SettingsPath.ComputerSetup ->
        SettingsFrame(app, "Computer setup", "These steps finish at the computer", SettingsAsk.of(SettingsArea.Computer)) {
            SetupRows(app, it)
            if (!app.setup.isInterviewAsked) {
                SettingsRow("Start setup interview", "Tell Life what matters most right now") {
                    app.setup.askInterview()
                    app.pages.closeAll(com.ericedouard.life.shell.Tab.Life)
                }
            }
        }
    SettingsPath.Updates -> UpdatesPage(app)
    SettingsPath.Codes -> PageFrame(app, "Codes and passwords", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
        app.OwnerCodesContent(padding)
    }
    SettingsPath.Vault -> VaultPage(app)
    is SettingsPath.VaultPart -> com.ericedouard.life.signin.VaultPartContent(
        app = app,
        part = path.part,
        isAtComputerOnly = app.store.unlockStore.state(app.store.settingsModel.view) == com.ericedouard.life.unlock.UnlockState.AtComputerOnly,
        openUnlock = { app.pages.open(com.ericedouard.life.unlock.UnlockPage) },
        forgetComputerPassword = { expected -> app.store.pairedMacLink() == expected && app.store.unlockStore.forget(expected) },
    )
    SettingsPath.Phone(PhonePage.Connection) -> ConnectionContent(app)
    SettingsPath.Phone(PhonePage.Diagnostics) -> DiagnosticsContent(app)
    SettingsPath.Phone(PhonePage.Permissions) -> PermissionsContent(app)
    SettingsPath.TextAndSpacing -> TextAndSpacingContent(app)
    SettingsPath.NewPhone -> SettingsFrame(app, NewPhoneStage.NAME, ask = SettingsAsk.of(SettingsArea.Phone)) { view ->
        NewPhone(view, app.store::api, app.store.ownerPrompt::check, { app.store.settingsModel.refresh() }) { app.pages.back() }
    }
    SettingsPath.History -> SettingsFrame(app, "Earlier instructions", "What you changed or ended", SettingsAsk.of(SettingsArea.Automation)) { EarlierInstructions(app) }
    SettingsPath.Agents -> AgentsContent(app)
    is SettingsPath.ReconnectNetwork -> NetworkSignInContent(app, path.network, path.name)
    SettingsPath.MessageNotifications -> MessageNotificationsScreen(app)
    SettingsPath.NotificationSounds -> {
        WhileInFront { app.store.networks.refresh() }
        WhileInFront { app.store.settingsModel.refreshIntegrations() }
        SettingsFrame(app, "Sounds", ask = SettingsAsk.of(SettingsArea.Interruptions)) { view ->
            val model = app.store.settingsModel
            NotificationSoundsRows(
                view = view,
                model = model,
                onWantPictures = { app.wantChatPictures(it) },
                face = { name, picture, partyKind, isGroup -> app.ChatFaceView(name, picture, partyKind, isGroup) },
                hasPendant = pendantPlace(app) != ReportedPendant.Place.None,
                networks = MessagingNetwork.all(app.store.networks.reaches.orEmpty(), model.integrations),
                isReachable = app.thread.outOfReachSince == null,
                loadSound = { app.store.sounds.audio(it) },
                onOpen = { app.openSettings(SettingsOpening(listOf(SettingsPath.NotificationSound(it)))) },
                onNewSound = { app.pages.open(SettingsAskPage(SettingsAsk.sound(it))) },
            )
        }
    }
    is SettingsPath.NotificationSound -> SettingsFrame(app, path.place.name, "What should it sound like?", SettingsAsk.of(SettingsArea.Interruptions)) { view ->
        NotificationSoundRows(
            place = path.place,
            view = view,
            model = app.store.settingsModel,
            isReachable = app.thread.outOfReachSince == null,
            loadSound = { app.store.sounds.audio(it) },
            onNewSound = { app.pages.open(SettingsAskPage(SettingsAsk.sound(it))) },
        )
    }
    SettingsPath.MessagingNetworks -> MessagingNetworksContent(app)
    SettingsPath.ChatFilters -> ChatFiltersContent(app)
    SettingsPath.All -> SettingsFrame(app, "All settings", "A to Z") { AllRows(app, it) }
    SettingsPath.AiScopes -> SettingsFrame(app, "Different AI for one thing", "Use another AI for Ask Life, an area or a project.", SettingsAsk.of(SettingsArea.AiUsage)) {
        AiScopesRows(app, it)
    }
    SettingsPath.Preferences -> SettingsFrame(app, "Preferences", "Tell Life what you prefer, or edit the words it uses here.") {
        PreferencesRows(app)
    }
    is SettingsPath.Preference -> PreferenceDetailContent(app, path.key)
    is SettingsPath.LearnedSkill -> LearnedSkillContent(app, path.id)
    SettingsPath.Plugins -> SettingsFrame(app, "Plugins", "Extra things Life can do", SettingsAsk.of(SettingsArea.Security)) { view ->
        PluginsAreaRows(
            view = view,
            model = app.store.settingsModel,
            onOpenPlugin = { id -> app.openSettings(SettingsOpening(listOf(SettingsPath.Plugin(id)))) },
        )
    }
    is SettingsPath.Plugin -> {
        val plugin = app.store.settingsModel.view?.plugin(path.id)
        val title = when {
            plugin?.error != null -> "${plugin.name} can’t run"
            plugin?.needsApproval == true -> "Turn on ${plugin.name}?"
            else -> plugin?.name ?: "Plugin"
        }
        SettingsFrame(app, title) { view ->
            PluginDetailRows(
                view = view,
                pluginId = path.id,
                model = app.store.settingsModel,
                onOpenSetting = { setting -> app.openSettings(SettingsMap.openingOf(setting)) },
                onClose = { app.pages.back() },
            )
        }
    }
    SettingsPath.LiveVoice -> SettingsFrame(app, "Live voice", ask = SettingsAsk.of(SettingsArea.Pendant)) { view ->
        // The voice bar follows who he talks with.
        LaunchedEffect(view.liveVoice.firstOrNull { it.isOn }?.id) { app.store.liveVoice.refreshAvailability() }
        LiveVoiceRows(
            view, app.store.settingsModel, app.store::api,
            open = { app.openSettings(SettingsOpening(listOf(it))) },
            openLanguage = { app.pages.open(SettingDetailPage("Language", listOf(it.key))) },
        )
    }
    SettingsPath.LiveVoiceVoices -> LiveVoiceVoicesPage(app)
    is SettingsPath.LiveVoiceKey -> {
        val name = app.store.settingsModel.view?.liveVoice?.firstOrNull { it.id == path.provider }?.company
        SettingsFrame(app, if (name == null) "Live voice" else "$name key", ask = SettingsAsk.of(SettingsArea.Pendant)) { view ->
            val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
            view.liveVoice.firstOrNull { it.id == path.provider }?.let { provider ->
                LiveVoiceKeyRows(
                    provider, isOutOfReach,
                    change = { key ->
                        val (sent, _) = app.store.settingsModel.changeTogether { it.changeLiveVoiceKey(provider.id, key) } ?: return@LiveVoiceKeyRows null
                        if (key != null && sent.isSuccess) app.store.liveVoice.keyTaken(provider.id)
                        app.store.liveVoice.refreshAvailability()
                        (sent.exceptionOrNull() as LifeError?)?.reason
                    },
                    close = { if (app.pages.top.page == SettingsPathPage(path)) app.pages.back() },
                )
            }
        }
    }
    SettingsPath.Developer -> SettingsFrame(app, "Developer", "For building and testing Life") { DeveloperRows(app, it) }
    else -> SettingsFrame(app, "Settings") { Said("This page isn’t on Android yet.", isLarge = true) }
}

/** The voices of the one he talks with: language, filters, and each with its sample. */
@Composable
private fun LiveVoiceVoicesPage(app: App) {
    val model = app.store.settingsModel
    WhileInFront { model.refresh() }
    val view = model.view
    val provider = view?.liveVoice?.firstOrNull { it.isOn }
    val talk by app.store.liveVoice.state.collectAsStateWithLifecycle()

    PageFrame(app, "Voice", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Pendant)) }) { padding ->
        if (view == null || provider == null) {
            SettingsColumn(padding) {
                val problem = if (view == null) model.problem else "Choose who you talk with first."
                Said(problem ?: "One moment", isProblem = view == null && problem != null)
                if (view == null && problem != null) TryAgain(app, "Try again")
            }
        } else {
            LiveVoicePickerBody(
                view = view,
                providerId = provider.id,
                model = model,
                api = app.store::api,
                contentPadding = padding,
                isTalking = talk.isLive,
                onEndTalk = { app.store.liveVoice.end() },
                onOpenLanguages = { options, currentLanguage ->
                    app.pages.open(
                        LiveVoiceLanguagePage(
                            options = options,
                            selectedCode = currentLanguage,
                            onPick = { picked ->
                                LiveVoiceCache.setFilter(provider.id, VoiceFilter(language = picked))
                                app.pages.back()
                            },
                        ),
                    )
                },
            )
        }
    }
}

/** Language selection subpage opened from the voice picker's top language button. */
internal class LiveVoiceLanguagePage(
    private val options: List<VoiceLanguageOption>,
    private val selectedCode: String?,
    private val onPick: (String?) -> Unit,
) : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        PageFrame(app, "Language") { padding -> LiveVoiceLanguageRows(options, selectedCode, padding, onPick) }
    }
}

private val PrivacyPage.title
    get() = when (this) {
        PrivacyPage.Sources -> "Data sources"
        PrivacyPage.AboutYou -> "About you"
        PrivacyPage.Hidden -> "Hidden"
        PrivacyPage.ConnectedLives -> "Connected Lives"
        PrivacyPage.ConnectedApps -> "Connected apps"
        PrivacyPage.Receipts -> "Read receipts and typing"
        PrivacyPage.Diagnostics -> "Usage and diagnostics"
    }

/** Settings changed right on the page, each under its name when there are several. */
@Composable
private fun Editors(app: App, view: SettingsView, keys: List<String>) {
    val visible = view.listed(com.ericedouard.life.pendant.pendantPlace(app).presence)
    val settings = keys.mapNotNull(view::setting).filter { it in visible }
    settings.forEach { SettingEditorOf(app, view, it, isNamed = settings.size > 1) }
    if (settings.isEmpty()) Said("Your computer doesn’t have these settings.")
}

@Composable
internal fun AreaRows(app: App, view: SettingsView, area: SettingsArea) {
    val model = app.store.settingsModel
    val visible = view.listed(com.ericedouard.life.pendant.pendantPlace(app).presence)
    val listed = visible.filter { SettingsMap.home(it.key, it.section) == SettingsMap.Home.Page(area) }

    @Composable
    fun lines(vararg inPlace: String, except: List<String> = emptyList()) {
        inPlace.forEach { key -> listed.firstOrNull { it.key == key }?.let { SettingEditorOf(app, view, it, isNamed = it.label != area.title) } }
        listed.filter { it.key !in inPlace && it.key !in except }.forEach { SettingLine(app, view, it) }
    }
    when (area) {
        // `PendantPage` draws its own.
        SettingsArea.Pendant -> {}
        SettingsArea.Phone -> {
            listed.firstOrNull { it.key == PhoneSettings.APPEARANCE }?.let {
                SettingEditorOf(app, view, it, isNamed = true)
                PhoneLook(model.shown(it), isHapticsOn = view.setting("phone.haptics")?.let(model::shown)?.isOn == true)
            }
            lines(except = listOf(PhoneSettings.APPEARANCE))
            SettingsRow(app, SettingsPath.NewPhone, NewPhoneStage.NAME, "Show its pairing code here")
        }
        SettingsArea.Computer -> {
            val sleep = ComputerSleep.of(view, model::shown)
            SettingsRow("Computer sleep", sleep.line) { app.pages.open(SettingsPathPage(SettingsPath.ComputerSleep)) }
            SettingsRow("Backup", com.ericedouard.life.settings.privacy.ComputerBackup.of(view).words) {
                app.pages.open(com.ericedouard.life.settings.privacy.BackupPage)
            }
            SettingsRow("Encryption", view.storageEncryption?.words ?: "Unknown", detailColor = view.storageEncryption?.color) { app.pages.open(EncryptionPage) }
            WhileInFront { app.hostUpdates.refresh() }
            SettingsRow(app, SettingsPath.Updates, "Updates", app.hostUpdates.summary, isFlagged = app.hostUpdates.hasFailed)
            RememberedScreenRow(
                view, model, app.store.screenToday, app.computerSystem,
                open = { app.openSettings(SettingsOpening(listOf(SettingsPath.RememberedScreen))) },
            ) { close -> ComputerStepSheet(app, COMPUTER_SCREEN_STEP, opensAtOnce = true, close = close) }
            view.setting(SettingsMap.TRANSCRIBER)?.takeIf { it in visible }?.let { SpeechRow(app, it) }
            lines(except = listOf("backup") + SettingsMap.sleep + SettingsMap.updates + SettingsMap.connection + SettingsMap.rememberedScreen)
        }
        SettingsArea.Interruptions -> lines(
            except = listOf(
                SettingsMap.INTERRUPTION_LEVEL, SettingsMap.MESSAGE_NOTIFICATIONS, SettingsMap.GROUP_NOTIFICATIONS, SettingsMap.NOTIFICATION_SOUNDS,
            ),
        )
        // Its choice, drawn by `AutomationArea`.
        SettingsArea.Automation -> {}
        SettingsArea.Privacy -> {
            PrivacyPage.entries.filter { it != PrivacyPage.ConnectedApps }.forEach {
                val line = when (it) {
                    PrivacyPage.Sources -> sourcesLine(view, model)
                    PrivacyPage.Hidden -> "People, chats, and matters"
                    PrivacyPage.ConnectedLives -> "Whose Life can ask yours"
                    else -> null
                }
                SettingsRow(app, SettingsPath.Privacy(it), it.title, line)
            }
            SettingsRow("Other services", "Connection, updates, downloads") { app.pages.open(OtherServicesPage) }
            val uriHandler = LocalUriHandler.current
            SettingsRow("Privacy policy", "What Life keeps and shares") {
                runCatching { uriHandler.openUri("https://hostedbyme.app/privacy") }
            }
        }
        // Its rows stand under `SecurityArea`.
        SettingsArea.Security -> {}
        // Its rows stand under the picture of `AiUsageArea`.
        SettingsArea.AiUsage -> {}
    }
    SettingsRow(app, SettingsPath.More(area), area.placeTitle)
}

@Composable
private fun MoreRows(app: App, view: SettingsView, area: SettingsArea) {
    val isPaired = pendantState(app) == PendantState.Paired || pendantPlace(app) is ReportedPendant.Place.Elsewhere
    if (area == SettingsArea.Pendant && isPaired) VoicesAndWordsRows(app, view)
    if (area == SettingsArea.Phone) {
        SettingsRow(app, SettingsPath.TextAndSpacing, TEXT_AND_SPACING, TextPart.summary(app.look.shown(app.design)))
        SettingsRow(app, SettingsPath.Phone(PhonePage.Permissions), "Permissions", permissionsSummary(app))
        SettingsRow(app, SettingsPath.Phone(PhonePage.Diagnostics), "Diagnostics", "Checks and report")
        MessagingNetworksRow(app)
        ChatFiltersRow(app)
    }
    if (area == SettingsArea.Computer) {
        SettingsRow(app, SettingsPath.Phone(PhonePage.Connection), "Connection", app.connectionWord, isFlagged = app.isLifeReached == false)
        SettingsRow(app, SettingsPath.ComputerSetup, "Computer setup", MacStep.summary(view.macSteps))
    }
    if (area == SettingsArea.Automation) AgentsRow(app)
    SettingGroups(app, view, SettingsMap.groups(area, view, hasPendant = isPaired))
    InstructionDefaultRows(app, area)
    if (area == SettingsArea.Automation) SettingsRow(app, SettingsPath.History, "Earlier instructions", "What you changed or ended")
    if (area == SettingsArea.AiUsage) {
        SettingsRow("AI accounts", view.aiOverview?.accounts?.let { "${it.size} signed in" }) { app.pages.open(AiAccountsPage) }
        SettingsRow(app, SettingsPath.Ai(AiPage.Limits), "Limits", limitsSummary(view))
    }
    if (area == SettingsArea.Computer) {
        SettingsMap.newSections(view).forEach { SettingsRow(app, SettingsPath.Section(it.id), it.title) }
        if (app.store.settings.isDeveloperShown) SettingsRow(app, SettingsPath.Developer, "Developer", "For building and testing Life")
    }
    val place = com.ericedouard.life.pendant.pendantPlace(app).presence
    val changed = SettingsMap.changed(area, view, place).size
    SettingsRow(
        app, SettingsPath.Defaults(area), "Defaults",
        when (changed) {
            0 -> "Nothing changed"
            1 -> "1 setting changed"
            else -> "$changed settings changed"
        },
    )
    view.unreadLine?.let { Said(it, isProblem = true) }
}

@Composable
private fun AllRows(app: App, view: SettingsView) {
    val search = rememberTextFieldState()
    SettingField(search, "Search settings", isOneLine = true)
    val words = search.text.trim().toString()
    val withDeveloper = app.store.settings.isDeveloperShown
    val place = com.ericedouard.life.pendant.pendantPlace(app).presence
    val found = remember(view, words, withDeveloper, place) {
        if (words.isEmpty()) SettingsFind.all(view, withDeveloper, place).filter { it.isBuilt }
        else SettingsFind.matching(words, view, place)
    }
    view.unreadLine?.let { Said(it, isProblem = true) }
    Found(app, view, found)
}

@Composable
internal fun Found(app: App, view: SettingsView?, found: List<SettingsFind>) {
    if (found.isEmpty()) Said("No setting has that name.", isLarge = true)
    for (item in found) {
        if (item.isBuilt) SettingsRow(item.title, item.detail) { item.openingIn(view)?.let(app::openSettings) }
        else PlainRow(item.title, SettingNames.NOT_YET)
    }
}

@Composable
private fun DeveloperRows(app: App, view: SettingsView) {
    SettingGroups(app, view, SettingsMap.groups(null, view))
}

@Composable
private fun MessageNotificationsScreen(app: App) {
    val context = LocalContext.current
    fun areOn() = NotificationManagerCompat.from(context).areNotificationsEnabled()
    var isAllowed by remember { mutableStateOf(areOn()) }
    WhileInFront {
        isAllowed = areOn()
        app.store.networks.refresh()
    }
    WhileInFront { app.store.settingsModel.refreshIntegrations() }
    SettingsFrame(
        app,
        title = "Message notifications",
        question = "Which apps can Life notify you about?",
        ask = SettingsAsk.of(SettingsArea.Interruptions),
    ) { view ->
        MessageNotificationsBody(
            view = view,
            settingsModel = app.store.settingsModel,
            networksModel = app.store.networks,
            integrations = app.store.settingsModel.integrations,
            isOutOfReach = app.thread.outOfReachSince != null,
            isNotificationsAllowed = isAllowed,
            openPermissions = { app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(PhonePage.Permissions)))) },
            openNetworks = { app.openSettings(SettingsOpening(listOf(SettingsPath.MessagingNetworks))) },
            blockedChannels = { BlockedChannelRows(MESSAGE_CHANNELS, view, app.store.sounds, app.store.reminderRingerStore) },
        )
    }
}

/** Only the foreground read for this connection and attempt can reveal activity. */
@Composable
internal fun rememberPrivacyFreshness(offline: Boolean, attempt: Int, read: suspend () -> Boolean): Boolean =
    key(offline, attempt) {
        var fresh by remember { mutableStateOf(false) }
        WhileInFront {
            if (read() && !offline) {
                currentCoroutineContext().ensureActive()
                try {
                    fresh = true
                    awaitCancellation()
                } finally {
                    fresh = false
                }
            }
        }
        fresh
    }


data object EncryptionPage : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, "Encryption", ask = SettingsAsk.of(SettingsArea.Computer)) { view ->
        val target = remember { app.store.pairing.load() }
        EncryptionContent(view, app.store.adminRuns, target?.endpoint?.macLink?.mac, target?.pairingId,
            { app.store.api() }, app::refreshSettings)
    }
}

/** Any change, in his words: they go to Life as an ordinary ask with the page he was on, and the answer shows in the
 * thread. Typing also finds settings by any of their names. */
data class SettingsAskPage(val ask: SettingsAsk) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val draft = app.draft(ask.screen)
        PageFrame(
            app, ask.title,
            field = { LocalAskField.current(app, ask.askedFrom, ask.prompt, false, null, null) { app.pages.closeAll(Tab.Life) } },
        ) { padding ->
            SettingsColumn(padding) {
                val view = app.store.settingsModel.view
                val typed = draft.text.trim().toString()
                if (typed.isEmpty()) {
                    ask.lead?.let { Said(it, isLarge = true) }
                    ask.examples.forEach { example ->
                        BasicText(
                            example,
                            Modifier.fillMaxWidth()
                                .clickable(onClickLabel = "Put these words in the field") { draft.setTextAndPlaceCursorAtEnd(example) }
                                .inset.padding(vertical = 14.dp),
                            style = body(Brand.current.ink),
                        )
                    }
                    if (ask.findsSettings) SettingsRow(app, SettingsPath.All, "All settings", "A to Z")
                } else if (ask.findsSettings) {
                    val place = com.ericedouard.life.pendant.pendantPlace(app).presence
                    val found = remember(view, typed, place) { SettingsFind.matching(typed, view, place) }
                    if (found.isNotEmpty()) Found(app, view, found)
                }
            }
        }
    }
}
