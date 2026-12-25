package com.ericedouard.life.settings

import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.ericedouard.life.App
import com.ericedouard.life.signin.SavedLoginsPage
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
import com.ericedouard.life.settings.phone.ComputerSleep
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.phone.ComputerSystem
import com.ericedouard.life.settings.phone.RememberedScreenContent
import com.ericedouard.life.settings.phone.RememberedScreenRow
import com.ericedouard.life.settings.privacy.ConnectedAppsRows
import com.ericedouard.life.settings.phone.ConnectionAndSetupPage
import com.ericedouard.life.settings.phone.ConnectionContent
import com.ericedouard.life.settings.phone.DiagnosticsContent
import com.ericedouard.life.settings.phone.HeyLifeContent
import com.ericedouard.life.settings.privacy.DataSharing
import com.ericedouard.life.settings.privacy.DataSourcesRows
import com.ericedouard.life.settings.privacy.DiagnosticsRows
import com.ericedouard.life.settings.phone.InterruptionsArea
import com.ericedouard.life.settings.networks.MessagingNetworksContent
import com.ericedouard.life.settings.networks.MessagingNetworksRow
import com.ericedouard.life.settings.networks.NetworkSignInContent
import com.ericedouard.life.settings.privacy.OtherServicesPage
import com.ericedouard.life.settings.phone.PendantMoreRows
import com.ericedouard.life.settings.phone.PendantRows
import com.ericedouard.life.settings.phone.PermissionsContent
import com.ericedouard.life.settings.phone.PhoneLook
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.networks.ReadReceiptsContent
import com.ericedouard.life.settings.phone.SetupRows
import com.ericedouard.life.settings.phone.SleepRows
import com.ericedouard.life.settings.phone.SpeechToTextRows
import com.ericedouard.life.settings.phone.TEXT_AND_SPACING
import com.ericedouard.life.settings.phone.TextAndSpacingContent
import com.ericedouard.life.settings.phone.TextPart
import com.ericedouard.life.settings.phone.VoiceRecognitionRows
import com.ericedouard.life.settings.phone.connectionWord
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.settings.ai.limitsSummary
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.phone.permissionsSummary
import com.ericedouard.life.settings.privacy.sourcesLine

/** Whether this app draws the page: until it does, no row and no search leads there. */
val SettingsPath.isBuilt: Boolean
    get() = when (this) {
        is SettingsPath.Phone -> page != PhonePage.PhoneBackup
        else -> true
    }

@Composable
internal fun SettingsPathContent(app: App, path: SettingsPath) = when (path) {
    SettingsPath.Area(SettingsArea.Computer) -> ComputerArea(app)
    SettingsPath.Area(SettingsArea.Interruptions) -> InterruptionsArea(app)
    SettingsPath.Area(SettingsArea.Automation) -> AutomationArea(app)
    SettingsPath.Area(SettingsArea.Security) -> SecurityArea(app)
    SettingsPath.Area(SettingsArea.AiUsage) -> AiUsageArea(app)
    is SettingsPath.Area -> SettingsFrame(app, path.area.title, ask = SettingsAsk.of(path.area)) { AreaRows(app, it, path.area) }
    SettingsPath.More(SettingsArea.Computer) -> ConnectionAndSetupPage(app)
    is SettingsPath.More -> SettingsFrame(app, path.area.placeTitle, ask = SettingsAsk.of(path.area)) { MoreRows(app, it, path.area) }
    is SettingsPath.Defaults -> SettingsFrame(app, "Defaults", path.area.title, SettingsAsk.of(path.area)) { view ->
        val changed = SettingsMap.changed(path.area, view)
        if (changed.isEmpty()) Said(view.unreadLine ?: "Everything here is as Life came.")
        changed.forEach { SettingEditorOf(app, view, it, isNamed = true) }
    }
    is SettingsPath.Ai -> AiChoiceContent(app, path.page)
    SettingsPath.Privacy(PrivacyPage.Sources) ->
        SettingsFrame(app, PrivacyPage.Sources.title, "What can Life read?", SettingsAsk.of(SettingsArea.Privacy)) { DataSourcesRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.ConnectedApps) ->
        SettingsFrame(app, PrivacyPage.ConnectedApps.title, "What can reach Life?", SettingsAsk.of(SettingsArea.Security)) { ConnectedAppsRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.AboutYou) ->
        SettingsFrame(app, PrivacyPage.AboutYou.title, ask = SettingsAsk.of(SettingsArea.Privacy)) { AboutYouRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.Hidden) -> HiddenInLifeContent(app)
    SettingsPath.Privacy(PrivacyPage.Diagnostics) ->
        SettingsFrame(app, PrivacyPage.Diagnostics.title, "What can Life’s developer see?", SettingsAsk.of(SettingsArea.Privacy)) { DiagnosticsRows(app, it) }
    SettingsPath.Privacy(PrivacyPage.Receipts) -> ReadReceiptsContent(app)
    is SettingsPath.Privacy -> SettingsFrame(app, path.page.title, ask = SettingsAsk.of(SettingsArea.Privacy)) {
        Editors(app, it, SettingsMap.keysOn(path.page))
        SettingGroups(app, it, SettingsMap.groups(path.page, it))
    }
    is SettingsPath.Section -> {
        val title = app.store.settingsModel.view?.sections?.firstOrNull { it.id == path.id }?.title.orEmpty()
        SettingsFrame(app, title) { view -> view.listed.filter { it.section == path.id }.forEach { SettingLine(app, view, it) } }
    }
    SettingsPath.SpeechToText -> SettingsFrame(app, "Speech to text", "Where are recordings transcribed?", SettingsAsk.of(SettingsArea.Pendant)) {
        SpeechToTextRows(app, it)
    }
    SettingsPath.OwnerVoice -> HeyLifeContent(app)
    SettingsPath.VoiceRecognition ->
        SettingsFrame(app, "Voice recognition", "Does Life know your voice?", SettingsAsk.of(SettingsArea.Pendant)) { VoiceRecognitionRows(app, it) }
    SettingsPath.ComputerSleep -> SettingsFrame(app, "Computer sleep", "When can it sleep?", SettingsAsk.of(SettingsArea.Computer)) { SleepRows(app, it) }
    SettingsPath.RememberedScreen ->
        SettingsFrame(app, "Remember the screen", "Find anything you saw on your computer.", SettingsAsk.of(SettingsArea.Computer)) {
            RememberedScreenContent(
                it, app.store.settingsModel, app.store.screenToday,
                computer = if (ComputerSystem.of(app.hostUpdates.status?.platform) == ComputerSystem.Windows) "PC" else "Mac",
                isOff = app.isLifeReached == false,
                excludeOther = { app.openSettings(SettingsOpening(listOf(SettingsPath.Value(SettingsMap.EXCLUDED_APPS)))) },
            ) { OnComputer(app, COMPUTER_SCREEN_STEP, "Allow", isPrimary = true) }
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
    SettingsPath.Vault -> SavedLoginsPage(app)
    SettingsPath.Phone(PhonePage.Connection) -> ConnectionContent(app)
    SettingsPath.Phone(PhonePage.Diagnostics) -> DiagnosticsContent(app)
    SettingsPath.Phone(PhonePage.Permissions) -> PermissionsContent(app)
    SettingsPath.TextAndSpacing -> TextAndSpacingContent(app)
    SettingsPath.History -> SettingsFrame(app, "Earlier instructions", "What you changed or ended", SettingsAsk.of(SettingsArea.Automation)) { EarlierInstructions(app) }
    SettingsPath.Agents -> AgentsContent(app)
    is SettingsPath.ReconnectNetwork -> NetworkSignInContent(app, path.network, path.name)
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
    SettingsPath.Developer -> SettingsFrame(app, "Developer", "For building and testing Life") { DeveloperRows(app, it) }
    else -> SettingsFrame(app, "Settings") { Said("This page isn’t on Android yet.", isLarge = true) }
}

private val PrivacyPage.title
    get() = when (this) {
        PrivacyPage.Sources -> "Data sources"
        PrivacyPage.AboutYou -> "About you"
        PrivacyPage.Hidden -> "Hidden"
        PrivacyPage.ConnectedApps -> "Connected apps"
        PrivacyPage.Receipts -> "Read receipts and typing"
        PrivacyPage.Diagnostics -> "Usage and diagnostics"
    }

/** Settings changed right on the page, each under its name when there are several. */
@Composable
private fun Editors(app: App, view: SettingsView, keys: List<String>) {
    val settings = keys.mapNotNull(view::setting).filter { it in view.listed }
    settings.forEach { SettingEditorOf(app, view, it, isNamed = settings.size > 1) }
    if (settings.isEmpty()) Said("Your computer doesn’t have these settings.")
}

@Composable
internal fun AreaRows(app: App, view: SettingsView, area: SettingsArea) {
    val model = app.store.settingsModel
    val listed = view.listed.filter { SettingsMap.home(it.key, it.section) == SettingsMap.Home.Page(area) }

    @Composable
    fun lines(vararg inPlace: String, except: List<String> = emptyList()) {
        inPlace.forEach { key -> listed.firstOrNull { it.key == key }?.let { SettingEditorOf(app, view, it, isNamed = it.label != area.title) } }
        listed.filter { it.key !in inPlace && it.key !in except }.forEach { SettingLine(app, view, it) }
    }
    when (area) {
        SettingsArea.Pendant -> PendantRows(app, view, listed)
        SettingsArea.Phone -> {
            listed.firstOrNull { it.key == PhoneSettings.APPEARANCE }?.let {
                SettingEditorOf(app, view, it, isNamed = true)
                PhoneLook(model.shown(it), isHapticsOn = view.setting("phone.haptics")?.let(model::shown)?.isOn == true)
            }
            lines(except = listOf(PhoneSettings.APPEARANCE))
        }
        SettingsArea.Computer -> {
            val sleep = ComputerSleep.of(view, model::shown)
            SettingsRow("Computer sleep", sleep.line, isFlagged = sleep.needsSetup) { app.pages.open(SettingsPathPage(SettingsPath.ComputerSleep)) }
            WhileInFront { app.hostUpdates.refresh() }
            SettingsRow(app, SettingsPath.Updates, "Updates", app.hostUpdates.summary, isFlagged = app.hostUpdates.hasFailed)
            RememberedScreenRow(
                view, model, app.store.screenToday,
                open = { app.openSettings(SettingsOpening(listOf(SettingsPath.RememberedScreen))) },
            ) { close -> ComputerStepSheet(app, COMPUTER_SCREEN_STEP, opensAtOnce = true, close = close) }
            lines(except = SettingsMap.sleep + SettingsMap.updates + SettingsMap.connection + SettingsMap.rememberedScreen)
        }
        SettingsArea.Interruptions -> lines(except = listOf(SettingsMap.INTERRUPTION_LEVEL))
        // Its choice, drawn by `AutomationArea`.
        SettingsArea.Automation -> {}
        SettingsArea.Privacy -> {
            DataSharing(app, view)
            PrivacyPage.entries.filter { it != PrivacyPage.ConnectedApps }.forEach {
                val line = when (it) {
                    PrivacyPage.Sources -> sourcesLine(view, model)
                    PrivacyPage.Hidden -> "People, chats, and matters"
                    else -> null
                }
                SettingsRow(app, SettingsPath.Privacy(it), it.title, line)
            }
            SettingsRow("Other services", "Connection, updates, downloads") { app.pages.open(OtherServicesPage) }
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
    if (area == SettingsArea.Pendant) PendantMoreRows(app, view)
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
    SettingGroups(app, view, SettingsMap.groups(area, view))
    InstructionDefaultRows(app, area)
    if (area == SettingsArea.Interruptions) SettingsRow(app, SettingsPath.MessagingNetworks, "Messages", "Alerts from each app")
    if (area == SettingsArea.Automation) SettingsRow(app, SettingsPath.History, "Earlier instructions", "What you changed or ended")
    if (area == SettingsArea.AiUsage) {
        SettingsRow("AI accounts", view.aiOverview?.accounts?.let { "${it.size} signed in" }) { app.pages.open(AiAccountsPage) }
        SettingsRow(app, SettingsPath.Ai(AiPage.Limits), "Limits", limitsSummary(view))
    }
    if (area == SettingsArea.Computer) {
        SettingsMap.newSections(view).forEach { SettingsRow(app, SettingsPath.Section(it.id), it.title) }
        if (app.store.settings.isDeveloperShown) SettingsRow(app, SettingsPath.Developer, "Developer", "For building and testing Life")
    }
    val changed = SettingsMap.changed(area, view).size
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
    val found = remember(view, words, withDeveloper) {
        if (words.isEmpty()) SettingsFind.all(view, withDeveloper).filter { it.isBuilt } else SettingsFind.matching(words, view)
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
