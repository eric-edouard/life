package com.ericedouard.life.settings

import com.ericedouard.life.connector.PendantPlace
import com.ericedouard.life.settings.SettingsPath.Ai
import com.ericedouard.life.settings.SettingsPath.Area
import com.ericedouard.life.settings.SettingsPath.ComputerSleep
import com.ericedouard.life.settings.SettingsPath.RememberedScreen
import com.ericedouard.life.settings.SettingsPath.Defaults
import com.ericedouard.life.settings.SettingsPath.Developer
import com.ericedouard.life.settings.SettingsPath.GoogleAccounts
import com.ericedouard.life.settings.SettingsPath.MessageNotifications
import com.ericedouard.life.settings.SettingsPath.MessagingNetworks
import com.ericedouard.life.settings.SettingsPath.More
import com.ericedouard.life.settings.SettingsPath.LiveVoice
import com.ericedouard.life.settings.SettingsPath.NewVoices
import com.ericedouard.life.settings.SettingsPath.NotificationSounds
import com.ericedouard.life.settings.SettingsPath.Phone
import com.ericedouard.life.settings.SettingsPath.Privacy
import com.ericedouard.life.settings.SettingsPath.PendantLight
import com.ericedouard.life.settings.SettingsPath.RecordingPrivacy
import com.ericedouard.life.settings.SettingsPath.Section
import com.ericedouard.life.settings.SettingsPath.SpeechToText
import com.ericedouard.life.settings.SettingsPath.Updates
import com.ericedouard.life.settings.SettingsPath.Value

/**
 * Where a setting lives, from its key: the one map from Life's list to the phone's pages, the iPhone's
 * (`LifeNavigation/SettingsMap.swift`). A key it doesn't name goes to More of its section's area, and a section it
 * doesn't know to a page of its own under Computer, so a new setting never needs an app release to be reachable.
 */
object SettingsMap {
    sealed interface Home {
        /** On the area's own page, under its one choice. */
        data class Page(val area: SettingsArea) : Home
        data class More(val area: SettingsArea) : Home
        data class Privacy(val page: PrivacyPage) : Home
        data object Developer : Home
        /** On its own section's page, listed in Computer's More. */
        data class Section(val id: String) : Home

        val inArea: SettingsArea
            get() = when (this) {
                is Page -> area
                is More -> area
                is Privacy -> SettingsArea.Privacy
                Developer, is Section -> SettingsArea.Computer
            }
    }

    /** One row of More: a setting, or a few read as one under `title`. */
    data class Entry(val keys: List<String>, val title: String? = null)

    data class Group(val title: String, val entries: List<Entry>)

    const val INTERRUPTION_LEVEL = "preferences.minInterruptImpact"
    const val MESSAGE_NOTIFICATIONS = "messaging.messageNotifications"
    const val GROUP_NOTIFICATIONS = "messaging.groupNotifications"
    /** Whether See my computer may open. */
    const val SCREEN_ON_PHONE = "host.screenOnPhone"
    /** Turned on and finished in its own sheet, never by its switch alone. */
    const val UNLOCK_FROM_PHONE = "host.unlockFromPhone"
    const val TRANSCRIBER = "voice.transcriber"
    const val KEPT_VOICES = "voice.keptVoices"
    const val KEPT_AUDIO = "voice.keptAudio"
    const val HEY_LIFE = "voice.heyLife"
    const val HEY_LIFE_CHECK = "voice.heyLifeCheck"
    const val PENDANT_LIGHT = "phone.pendantLight"
    const val PENDANT_LIGHT_OFF = "phone.pendantLightOff"
    const val CUSTOM_WORDS = "vocabulary"
    const val LIVE_VOICE_PROVIDER = "liveVoice.provider"
    const val AGENT_AI = "agentService.defaultSelection"
    const val ASK_LIFE_AI = "agentService.roleSelections"
    const val AGENT_ACCESS = "agentAccess"
    const val MEMORY_AI = "engine"
    const val MEMORY_EFFORT = "memoryTier"
    const val OPENROUTER_MODEL = "openrouter.model"
    const val OPENROUTER_SPEED = "openrouter.speed"
    const val SPENDING_LIMIT = "budget.monthlyUsd"
    const val ACCOUNT_DEFAULTS = "agentService.instanceDefaults"
    const val NOTIFICATION_WORDING = "phone.notificationWording"
    /** What each kind of notification plays (`SoundPlace`). */
    const val NOTIFICATION_SOUNDS = "phone.notificationSounds"
    /** The Google account the nightly report is emailed from and to: the page Computer alerts. */
    const val NIGHTLY_REPORT = "nightlyReportAccount"
    /** The sources he hid from memory: Life keeps reading them, and memory's reads leave them out. */
    const val HIDDEN_SOURCES = "memory.hiddenSources"

    val pendantAlerts = listOf("phone.pendantBatteryWarning", "phone.pendantStorageWarning", "openAppAfterMinutes")
    /** The other settings of the Speech to text page, in its order. */
    val speechToText = listOf("voice.heyLifeTranscriber", "transcription")
    /** The two settings of the Recording privacy page. */
    val recordingPrivacy = listOf(KEPT_VOICES, KEPT_AUDIO)
    val speakerNames = listOf("voice.speakers", "voiceNaming", "voiceGuessesShown")
    val limits = listOf(
        "subscriptionReservePercent", "preferences.workSpendingStopPercent", "preferences.importantWorkStopTimes",
        "preferences.pastMonthWakeDelayMinutes", "preferences.callsPastSpendingStop",
    )
    /** The settings an automation level is made of. */
    val automationParts =
        listOf("agentService", "agentService.requestedWorkSince", "messaging.agentReplies", "autoAdd")
    private val chatSignals = listOf("messaging.readReceipts", "messaging.typing")
    val reports = listOf("reporting.diagnostics", "reporting.analytics", "reporting.setup")

    /** The AI usage page a setting is changed on. */
    private fun aiPage(key: String): AiPage? = AiPage.entries.firstOrNull { key in keysOn(it) }

    const val NEVER_SLEEP = "host.neverSleep"
    const val KEEP_AWAKE = "agentService.keepAwake"
    /** The two settings of Computer sleep. */
    val sleep = listOf(NEVER_SLEEP, KEEP_AWAKE)
    const val REMEMBERS_SCREEN = "screen.remembersWords"
    const val EXCLUDED_APPS = "screen.excludedApps"
    /** The two settings of Remember the screen. */
    val rememberedScreen = listOf(REMEMBERS_SCREEN, EXCLUDED_APPS)
    const val UPDATE_CHECKS = "updateChecks"
    const val UPDATE_DOWNLOADS = "updateDownloads"
    const val UPDATE_AGENT_PROGRAMS = "agentService.autoUpdateProviders"
    /** The settings of Updates. */
    val updates = listOf(UPDATE_CHECKS, UPDATE_DOWNLOADS, UPDATE_AGENT_PROGRAMS)
    /** The two settings of Connection. */
    val connection = listOf("connector.origin", "connector")

    /** The settings changed right on an AI usage page, in its order. */
    fun keysOn(page: AiPage): List<String> = when (page) {
        AiPage.Memory -> listOf(MEMORY_AI, MEMORY_EFFORT, OPENROUTER_MODEL, OPENROUTER_SPEED)
        AiPage.Agents -> listOf(AGENT_AI, ASK_LIFE_AI, AGENT_ACCESS)
        AiPage.SpendingLimit -> listOf(SPENDING_LIMIT)
        AiPage.Limits -> limits
        AiPage.Models -> listOf(ACCOUNT_DEFAULTS)
    }

    /** The settings changed right on one of Privacy's pages, never listed among its rows. */
    fun keysOn(page: PrivacyPage): List<String> = privacyInPlace.filterValues { it == page }.keys.toList()

    private fun one(vararg keys: String) = keys.map { Entry(listOf(it)) }
    private fun several(title: String, vararg keys: String) = Entry(keys.asList(), title)

    private val more: Map<SettingsArea, List<Group>> = mapOf(
        SettingsArea.AiUsage to listOf(
            Group("Agents", one(ACCOUNT_DEFAULTS, "agentService.scopes")),
            Group("Memory", one("backfillEngine", "portraitEngine", "search.semanticModel")),
        ),
        SettingsArea.Pendant to listOf(
            Group(
                "",
                listOf(Entry(speakerNames, "Speaker names")) + one(CUSTOM_WORDS),
            ),
        ),
        SettingsArea.Phone to listOf(Group("", one("phone.siri", "agentService.promptSuggestions"))),
        SettingsArea.Interruptions to listOf(
            Group(
                "",
                listOf(Entry(pendantAlerts, "Pendant alerts")) +
                    one("preferences.cardDeadlineMarginHours", NIGHTLY_REPORT, NOTIFICATION_WORDING),
            ),
        ),
        SettingsArea.Automation to listOf(
            Group("Part by part", one(*automationParts.toTypedArray())),
            Group(
                "Default apps",
                one("todoList") + several("Calendars", "appointmentsCalendar", "pastCalendar") +
                    one("preferences.calendarReminderMinutes") +
                    several("Payment apps", "payments.payWith"),
            ),
        ),
        SettingsArea.Computer to listOf(Group("", one(UNLOCK_FROM_PHONE, "openAtLogin"))),
    )

    /** Computer's settings that sit on a page or a sheet of its own, with the pages under it. */
    private val computerPages: Map<String, List<SettingsPath>> = run {
        val computer = Area(SettingsArea.Computer)
        val connection = listOf(computer, More(SettingsArea.Computer), Phone(PhonePage.Connection))
        mapOf(
            NEVER_SLEEP to listOf(computer, ComputerSleep),
            KEEP_AWAKE to listOf(computer, ComputerSleep),
            REMEMBERS_SCREEN to listOf(computer, RememberedScreen),
            EXCLUDED_APPS to listOf(computer, RememberedScreen),
            "connector" to connection,
            "connector.origin" to connection,
            SCREEN_ON_PHONE to listOf(computer),
            "backup" to listOf(computer),
            UPDATE_CHECKS to listOf(computer, Updates),
            UPDATE_DOWNLOADS to listOf(computer, Updates),
            UPDATE_AGENT_PROGRAMS to listOf(computer, Updates),
        )
    }

    /** Changed in a sheet made for that setting alone, over the page that lists it. */
    private val ownSheets =
        setOf("backup", UNLOCK_FROM_PHONE, ASK_LIFE_AI) + limits

    /** The step at the computer a switch does nothing without. Never sleep, backup, speech to text and unlock say theirs
     * on their own page or sheet. */
    fun setupStep(key: String): String? =
        "computer_screen".takeIf { key in listOf(SCREEN_ON_PHONE, REMEMBERS_SCREEN) }

    private val privacy: Map<PrivacyPage, List<Group>> = mapOf(
        PrivacyPage.Sources to listOf(
            Group("", one("backfillFrom", "describePhotos.from", "deviceNames")),
        ),
        PrivacyPage.AboutYou to listOf(
            Group(
                "Written by Life",
                one("memoryLanguage", "personal.aboutMe", "personal.personas", "personal.relationships", "personal.histories"),
            ),
        ),
    )

    /** Privacy's settings drawn as a picture or a table of their page, never as a row. */
    private val privacyInPlace: Map<String, PrivacyPage> =
        listOf("sources", HIDDEN_SOURCES).associateWith { PrivacyPage.Sources } +
            reports.associateWith { PrivacyPage.Diagnostics } + chatSignals.associateWith { PrivacyPage.Receipts }

    private val developer = listOf(
        Group("Agents and AI", one("agentService.claudeLogin", "agentService.backgroundCompaction")),
        Group("Pendant and voice", one("voice.heyLifeThreshold", PENDANT_LIGHT_OFF, "voice.ai", "voice.url")),
        Group(
            "Files and screen",
            one("agentService.agentsRepo", "reposFolder", "githubRepos", "agentReportSenders", "phone.composerScreenCapture"),
        ),
    )

    private val List<Group>.keys get() = flatMap { it.entries }.flatMap { it.keys }

    private val homes: Map<String, Home> = buildMap {
        put(INTERRUPTION_LEVEL, Home.Page(SettingsArea.Interruptions))
        put(MESSAGE_NOTIFICATIONS, Home.Page(SettingsArea.Interruptions))
        put(GROUP_NOTIFICATIONS, Home.Page(SettingsArea.Interruptions))
        put(NOTIFICATION_SOUNDS, Home.Page(SettingsArea.Interruptions))
        put(HEY_LIFE_CHECK, Home.Page(SettingsArea.Security))
        // His default on card alerts, written as an instruction: about when Life notifies him.
        put("instruction.loudness", Home.More(SettingsArea.Interruptions))
        computerPages.keys.forEach { put(it, Home.Page(SettingsArea.Computer)) }
        (listOf(PENDANT_LIGHT, HEY_LIFE, TRANSCRIBER, PhoneSettings.ANDROID_SYNC_ON, "voice.pressInstruction") + speechToText + recordingPrivacy)
            .forEach { put(it, Home.Page(SettingsArea.Pendant)) }
        listOf("phone.appearance", "phone.haptics").forEach { put(it, Home.Page(SettingsArea.Phone)) }
        more.forEach { (area, groups) -> groups.keys.forEach { put(it, Home.More(area)) } }
        privacy.forEach { (page, groups) -> groups.keys.forEach { put(it, Home.Privacy(page)) } }
        privacyInPlace.forEach { (key, page) -> put(key, Home.Privacy(page)) }
        (listOf(MEMORY_AI, MEMORY_EFFORT, OPENROUTER_MODEL, OPENROUTER_SPEED, AGENT_AI, ASK_LIFE_AI, AGENT_ACCESS, SPENDING_LIMIT) + limits)
            .forEach { put(it, Home.Page(SettingsArea.AiUsage)) }
        developer.keys.forEach { put(it, Home.Developer) }
    }

    fun home(key: String, section: String): Home =
        homes[key] ?: if (isLiveVoice(key)) Home.Page(SettingsArea.Pendant) else homeOfSection(section)

    /** Whether a setting is one of the Live voice page's. */
    fun isLiveVoice(key: String): Boolean = key.startsWith("liveVoice.")

    private fun homeOfSection(section: String): Home = when (section) {
        "notifications" -> Home.More(SettingsArea.Interruptions)
        "todosAndCalendar", "payments" -> Home.More(SettingsArea.Automation)
        "sources", "profile" -> Home.More(SettingsArea.Privacy)
        "host", "devicesAndPairing" -> Home.More(SettingsArea.Computer)
        "pendant" -> Home.More(SettingsArea.Pendant)
        "general", "appearance", "messaging" -> Home.More(SettingsArea.Phone)
        "ai", "agents" -> Home.More(SettingsArea.AiUsage)
        "developer" -> Home.Developer
        else -> Home.Section(section)
    }

    /** More's rows for `area`, or Developer's when null: the ones it names, in its order, then every other setting that
     * lives there. A setting Life doesn't send, or this phone doesn't list, is left out. Pendant alerts are hidden unless paired. */
    fun groups(area: SettingsArea?, view: SettingsView, hasPendant: Boolean = true): List<Group> {
        val raw = if (area == null) developer else more[area].orEmpty()
        val filtered = if (area == SettingsArea.Interruptions && !hasPendant) {
            raw.mapNotNull { group ->
                val kept = group.entries.filterNot { it.keys == pendantAlerts }
                if (kept.isEmpty()) null else Group(group.title, kept)
            }
        } else raw
        val place = if (hasPendant) PendantPlace.Here else PendantPlace.None
        val named = sent(filtered, view, place)
        val shown = named.keys.toSet()
        val hiddenKeys = if (area == SettingsArea.Interruptions && !hasPendant) pendantAlerts.toSet() else emptySet()
        val here = if (area == null) Home.Developer else Home.More(area)
        val rest = view.listed(place).filter { it.key !in shown && it.key !in hiddenKeys && home(it.key, it.section) == here }
        return if (rest.isEmpty()) named else named + Group("Other", rest.map { Entry(listOf(it.key)) })
    }

    /** The settings listed on one of Privacy's pages. */
    fun groups(
        page: PrivacyPage,
        view: SettingsView,
        place: PendantPlace,
    ): List<Group> = sent(privacy[page].orEmpty(), view, place)

    private fun sent(
        groups: List<Group>,
        view: SettingsView,
        place: PendantPlace,
    ): List<Group> {
        val known = view.listed(place).map { it.key }.toSet()
        return groups.mapNotNull { group ->
            val entries = group.entries.mapNotNull { entry ->
                entry.keys.filter(known::contains).ifEmpty { null }?.let { Entry(it, entry.title) }
            }
            if (entries.isEmpty()) null else Group(group.title, entries)
        }
    }

    /** The sections this app has no area for, each a row of Computer's More. */
    fun newSections(view: SettingsView): List<SettingsView.Section> =
        view.sections.filter { homeOfSection(it.id) == Home.Section(it.id) }

    /** What he changed in `area`, for its Defaults page. Developer's are Developer's to show. */
    fun changed(
        area: SettingsArea,
        view: SettingsView,
        place: PendantPlace,
    ): List<Setting> = view.listed(place).filter {
        val home = home(it.key, it.section)
        it.isChanged && !it.isUnavailable && home != Home.Developer && home.inArea == area
    }

    /** Changed on its page alone, never in a sheet of its own. */
    fun isInPlace(key: String): Boolean =
        key == INTERRUPTION_LEVEL || key == MESSAGE_NOTIFICATIONS || key == GROUP_NOTIFICATIONS ||
            key == NOTIFICATION_SOUNDS || key == HEY_LIFE_CHECK || key == SCREEN_ON_PHONE || key in privacyInPlace || isLiveVoice(key)

    /** Where a setting, an area or a section is found: its pages, and the setting to open over them. */
    data class Place(val path: List<SettingsPath>, val setting: String? = null)

    /** `raw` is a setting's key, an area or a section; null when Life has none of that name. */
    fun place(raw: String, view: SettingsView): Place? {
        view.setting(raw)?.let { return placeOfSetting(raw, home(raw, it.section)) }
        SettingsArea.entries.firstOrNull { it.id == raw }?.let { return Place(listOf(Area(it))) }
        if (view.sections.none { it.id == raw }) return null
        return Place(
            when (val home = homeOfSection(raw)) {
                is Home.Page -> listOf(Area(home.area))
                is Home.More -> pathOfSection(raw, home.area)
                is Home.Privacy -> listOf(Area(SettingsArea.Privacy), Privacy(home.page))
                Home.Developer -> listOf(Developer)
                is Home.Section -> listOf(Section(home.id))
            },
        )
    }

    private fun placeOfSetting(key: String, home: Home): Place = when (home) {
        is Home.Page -> when (home.area) {
            SettingsArea.Computer -> {
                // One that opens as a sheet over its area is opened there; the others are drawn on their page.
                val path = computerPages[key] ?: listOf(Area(SettingsArea.Computer))
                Place(path, key.takeIf { path.size == 1 && !isInPlace(key) })
            }
            SettingsArea.AiUsage -> {
                val page = aiPage(key)
                // Opened over its page when the page only leads to it.
                val isOver = page == AiPage.Limits || key == MEMORY_EFFORT || key == ASK_LIFE_AI || key == AGENT_ACCESS
                val under = if (page == AiPage.Limits) listOf(More(SettingsArea.AiUsage)) else emptyList()
                Place(listOf(Area(SettingsArea.AiUsage)) + under + listOfNotNull(page?.let(::Ai)), key.takeIf { isOver })
            }
            else -> if (isLiveVoice(key)) Place(listOf(Area(SettingsArea.Pendant), LiveVoice)) else when (key) {
                MESSAGE_NOTIFICATIONS, GROUP_NOTIFICATIONS -> Place(listOf(Area(SettingsArea.Interruptions), MessageNotifications))
                NOTIFICATION_SOUNDS -> Place(listOf(Area(SettingsArea.Interruptions), NotificationSounds))
                PENDANT_LIGHT -> Place(listOf(Area(SettingsArea.Pendant), PendantLight))
                TRANSCRIBER -> Place(listOf(Area(SettingsArea.Pendant), SpeechToText))
                in speechToText -> Place(listOf(Area(SettingsArea.Pendant), SpeechToText), key)
                in recordingPrivacy -> Place(listOf(Area(SettingsArea.Pendant), RecordingPrivacy))
                else -> Place(listOf(Area(home.area)))
            }
        }
        is Home.More ->
            if (key == UNLOCK_FROM_PHONE) Place(listOf(Area(SettingsArea.Computer)), key)
            else Place(listOf(Area(home.area), More(home.area)), key)
        is Home.Privacy -> Place(listOf(Area(SettingsArea.Privacy), Privacy(home.page)), key.takeIf { !isInPlace(key) })
        // Off is a level of the light: changed where the light is.
        Home.Developer -> if (key == PENDANT_LIGHT_OFF) Place(listOf(Area(SettingsArea.Pendant), PendantLight)) else Place(listOf(Developer), key)
        is Home.Section -> Place(listOf(Section(home.id)))
    }

    private fun pathOfSection(section: String, area: SettingsArea): List<SettingsPath> = when (area) {
        SettingsArea.Privacy ->
            listOf(Area(area), Privacy(if (section == "profile") PrivacyPage.AboutYou else PrivacyPage.Sources))
        SettingsArea.Computer -> computerPages.getValue(if (section == "host") "backup" else "connector")
        SettingsArea.Automation -> listOf(Area(area), More(area))
        else -> if (section == "messaging") listOf(Area(area), More(area), MessagingNetworks) else listOf(Area(area))
    }

    /** What his tap on a setting's row opens, from wherever it is listed: a page or a sheet over the one he is on. */
    fun openingOf(setting: Setting): SettingsOpening {
        val key = setting.key
        val page = aiPage(key)
        return when {
            key == MESSAGE_NOTIFICATIONS || key == GROUP_NOTIFICATIONS -> SettingsOpening(listOf(MessageNotifications))
            key == NOTIFICATION_SOUNDS -> SettingsOpening(listOf(NotificationSounds))
            key in ownSheets -> SettingsOpening(sheet = SettingsSheet.Own(key))
            key == PENDANT_LIGHT || key == PENDANT_LIGHT_OFF -> SettingsOpening(listOf(PendantLight))
            key in recordingPrivacy -> SettingsOpening(listOf(RecordingPrivacy))
            isLiveVoice(key) -> SettingsOpening(listOf(LiveVoice))
            page != null && key != MEMORY_EFFORT && key != AGENT_ACCESS -> SettingsOpening(listOf(Ai(page)))
            setting.changesInOneTap -> SettingsOpening(sheet = SettingsSheet.Detail(setting.label, listOf(key)))
            else -> SettingsOpening(listOf(Value(key)))
        }
    }

    /** What his tap on a found setting opens: the setting itself, or its page when it is changed on that page alone. */
    fun openingOfFound(key: String, view: SettingsView): SettingsOpening? {
        val setting = view.setting(key) ?: return null
        val path = place(key, view)?.path ?: return null
        val isOnPageAlone = isInPlace(key) || key == TRANSCRIBER || key == PENDANT_LIGHT || key == PENDANT_LIGHT_OFF ||
            key == PhoneSettings.ANDROID_SYNC_ON || key in recordingPrivacy ||
            path.last() == ComputerSleep || path.last() == RememberedScreen || path.last() == Updates || path.last() == Phone(PhonePage.Connection)
        return if (isOnPageAlone) SettingsOpening(path) else openingOf(setting)
    }

    /** The pages a link names, each with the pages above it: the iPhone's `SettingsLinks.pages`, where this app draws them. */
    private val links: Map<String, List<SettingsPath>> = buildMap {
        for (area in SettingsArea.entries) {
            put(area.id, listOf(Area(area)))
            if (area == SettingsArea.Security) {
                put("${area.id}/defaults", listOf(Area(area), Defaults(area)))
            } else {
                put("${area.id}/more", listOf(Area(area), More(area)))
                put("${area.id}/defaults", listOf(Area(area), More(area), Defaults(area)))
            }
        }
        fun under(area: SettingsArea, name: String, vararg pages: SettingsPath) = put("${area.id}/$name", listOf(Area(area), *pages))
        fun underMore(area: SettingsArea, name: String, vararg pages: SettingsPath) = under(area, name, More(area), *pages)
        PhonePage.entries.forEach { put(it.id, listOf(Phone(it))) }
        put(PhonePage.PhoneBackup.id, listOf(Area(SettingsArea.Computer), Phone(PhonePage.PhoneBackup)))
        put("all-settings", listOf(SettingsPath.All))
        put("developer", listOf(Developer))
        put("plugins", listOf(SettingsPath.Plugins))
        under(SettingsArea.AiUsage, "memory", Ai(AiPage.Memory))
        under(SettingsArea.AiUsage, "agents", Ai(AiPage.Agents))
        under(SettingsArea.AiUsage, "spending-limit", Ai(AiPage.SpendingLimit))
        underMore(SettingsArea.AiUsage, "limits", Ai(AiPage.Limits))
        underMore(SettingsArea.AiUsage, "models", Ai(AiPage.Models))
        underMore(SettingsArea.Automation, "agents", SettingsPath.Agents)
        underMore(SettingsArea.Automation, "earlier-instructions", SettingsPath.History)
        under(SettingsArea.Computer, "screen", RememberedScreen)
        under(SettingsArea.Computer, "setup", SettingsPath.ComputerSetup)
        under(SettingsArea.Computer, "sleep", ComputerSleep)
        under(SettingsArea.Computer, "updates", Updates)
        under(SettingsArea.Interruptions, "message-notifications", MessageNotifications)
        under(SettingsArea.Interruptions, "sounds", NotificationSounds)
        under(SettingsArea.Pendant, "hey-life-practice", SettingsPath.VoiceRecognition, SettingsPath.OwnerVoice)
        under(SettingsArea.Pendant, "light", PendantLight)
        under(SettingsArea.Pendant, "live-voice", LiveVoice)
        under(SettingsArea.Pendant, "new-voices", NewVoices)
        under(SettingsArea.Pendant, "recording-privacy", RecordingPrivacy)
        under(SettingsArea.Pendant, "speech-to-text", SpeechToText)
        under(SettingsArea.Pendant, "voice-recognition", SettingsPath.VoiceRecognition)
        underMore(SettingsArea.Phone, "chat-filters", SettingsPath.ChatFilters)
        underMore(SettingsArea.Phone, "chat-filters/new", SettingsPath.ChatFilters, SettingsPath.ChatFilter(null))
        underMore(SettingsArea.Phone, "messaging-networks", MessagingNetworks)
        underMore(SettingsArea.Phone, "text-size", SettingsPath.TextAndSpacing)
        under(SettingsArea.Privacy, "about-you", Privacy(PrivacyPage.AboutYou))
        for (part in ProfilePart.entries) {
            under(SettingsArea.Privacy, "about-you/${part.name.replaceFirstChar(Char::lowercase)}", Privacy(PrivacyPage.AboutYou), SettingsPath.Profile(part))
        }
        under(SettingsArea.Privacy, "diagnostics", Privacy(PrivacyPage.Diagnostics))
        under(SettingsArea.Privacy, "google-accounts", Privacy(PrivacyPage.Sources), GoogleAccounts)
        under(SettingsArea.Privacy, "hidden", Privacy(PrivacyPage.Hidden))
        under(SettingsArea.Privacy, "other-sources", Privacy(PrivacyPage.Sources), SettingsPath.OtherSources)
        under(SettingsArea.Privacy, "receipts", Privacy(PrivacyPage.Receipts))
        under(SettingsArea.Privacy, "sources", Privacy(PrivacyPage.Sources))
        // Android lists these two under Security.
        put("privacy/connected-apps", listOf(Area(SettingsArea.Security), Privacy(PrivacyPage.ConnectedApps)))
        put("privacy/saved-logins", listOf(Area(SettingsArea.Security), SettingsPath.Vault))
        under(SettingsArea.Security, "vault", SettingsPath.Vault)
        under(SettingsArea.Security, "vault/logins", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.Logins))
        under(SettingsArea.Security, "vault/cards", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.Cards))
        under(SettingsArea.Security, "vault/computer-password", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.ComputerPassword))
        under(SettingsArea.Security, "vault/signed-in-sites", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.Sites))
        under(SettingsArea.Security, "vault/1password", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.OnePassword))
        under(SettingsArea.Security, "vault/sync", SettingsPath.Vault, SettingsPath.VaultPart(VaultSection.Sync))
    }

    /** The pages that show one thing of many, by the name before its id (the iPhone's `SettingsLinks.listed`). */
    private val itemPages: Map<String, (String) -> SettingsPath> = mapOf(
        "automation/agents" to { id: String -> SettingsPath.Agent(id) },
        "phone/chat-filters" to { id: String -> SettingsPath.ChatFilter(id) },
        // What Life's maker gets is Diagnostics' page, as on the map.
        "privacy/shared-with" to { id: String -> if (id == "developer") Privacy(PrivacyPage.Diagnostics) else SettingsPath.SharedWith(id) },
    )

    /** A network's name in a link becomes its page's title, and any app may send a link: a plain name, never words. */
    private val networkName = Regex("[a-z0-9_-]+")

    /** Links that do not depend on Life's loaded `SettingsView` (matching iOS `SettingsLinks.swift`), so cold-start or
     * offline deep links still open their destination instead of stopping on Settings home. */
    fun openingOfStaticLink(raw: String): SettingsOpening? {
        links[raw]?.let { return SettingsOpening(it) }
        if (raw.startsWith("plugins/")) {
            val id = raw.removePrefix("plugins/").trim()
            if (id.isNotEmpty()) return SettingsOpening(listOf(SettingsPath.Plugins, SettingsPath.Plugin(id)))
        }
        // An id only looks its page up, which says when Life has none of it.
        for ((list, page) in itemPages) {
            val id = raw.removePrefix("$list/")
            if (id != raw && id.isNotBlank()) return SettingsOpening((links[list] ?: links.getValue("privacy")) + page(id))
        }
        val networks = "phone/messaging-networks"
        val network = raw.removePrefix("$networks/")
        if (network != raw && networkName.matches(network)) {
            return SettingsOpening(links.getValue(networks) + SettingsPath.MessagingNetwork(network))
        }
        return null
    }

    /** What a link to `settings/<raw>` opens (a page of the phone, an area, a section or a setting's key), its pages under
     * it so back leads up; null when Life has none of that name, for Settings' home. */
    fun openingOfLink(raw: String, view: SettingsView?): SettingsOpening? {
        openingOfStaticLink(raw)?.let { return it }
        if (view == null && raw == "backup") return SettingsOpening(computerPages.getValue(raw), SettingsSheet.Own(raw))
        val loaded = view ?: return null
        val place = place(raw, loaded) ?: return null
        val over = place.setting?.let(loaded::setting)?.let(::openingOf) ?: return SettingsOpening(place.path)
        return SettingsOpening(place.path + over.path, over.sheet)
    }
}
