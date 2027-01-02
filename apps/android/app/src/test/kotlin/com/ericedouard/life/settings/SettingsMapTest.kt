package com.ericedouard.life.settings

import com.ericedouard.life.settings.SettingsFind

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.settings.SettingsMap.Place
import com.ericedouard.life.settings.SettingsPath.Ai
import com.ericedouard.life.settings.SettingsPath.Area
import com.ericedouard.life.settings.SettingsPath.ComputerSleep
import com.ericedouard.life.settings.SettingsPath.MessagingNetworks
import com.ericedouard.life.settings.SettingsPath.More
import com.ericedouard.life.settings.SettingsPath.NewVoices
import com.ericedouard.life.settings.SettingsPath.Phone
import com.ericedouard.life.settings.SettingsPath.Privacy
import com.ericedouard.life.settings.SettingsPath.RecordingPrivacy
import com.ericedouard.life.settings.SettingsPath.RememberedScreen
import com.ericedouard.life.settings.SettingsPath.Section
import com.ericedouard.life.settings.SettingsPath.SpeechToText
import com.ericedouard.life.settings.SettingsPath.Updates
import com.ericedouard.life.settings.SettingsPath.Value
import com.ericedouard.life.settings.agents.AgentPage
import com.ericedouard.life.settings.hub.PairPage
import com.ericedouard.life.settings.hub.SettingsPage
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.hub.settingsPageOf
import com.ericedouard.life.settings.networks.ChatFilterPage
import com.ericedouard.life.settings.networks.MessagingNetworkPage
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.settings.privacy.OtherSourcesPage
import com.ericedouard.life.settings.privacy.ProfilePage
import com.ericedouard.life.settings.privacy.SharedWithPage
import com.ericedouard.life.shell.TabbedPages
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where each setting is found, by the cases of the iPhone's `SettingsMapTests`, on the server's own list of settings. */
class SettingsMapTest {
    @Serializable private data class Row(val key: String, val section: String)

    private val rows: List<Row> =
        LifeAPI.json.decodeFromString(File("../../server/src/wire/settings/setting-rows.json").readText())

    private val sections = listOf(
        "general", "notifications", "messaging", "appearance", "todosAndCalendar", "payments", "pendant", "sources", "ai",
        "agents", "profile", "devicesAndPairing", "host", "developer", "somethingNew",
    ).map { SettingsView.Section(it, it) }

    /** Each `key to section` as Life would send it, changed. */
    private fun view(vararg settings: Pair<String, String>) = SettingsView(
        sections = sections,
        settings = settings.map { (key, section) ->
            Setting(key = key, given = key, section = section, isChanged = true, value = JsonPrimitive(1))
        },
    )

    private fun List<SettingsMap.Group>.keys() = flatMap { it.entries }.flatMap { it.keys }

    @Test fun everySettingOfLifeHasAPlaceAndIsListedThere() {
        assertTrue(rows.size > 80)
        // How chats are grouped is picked in the chat list, Siri is the iPhone's, noPendant is replaced by Add/Pair/I don't use one.
        val shown = rows.filter { it.key != "phone.messagingRows" && it.key != "phone.siri" && it.key != PhoneSettings.NO_PENDANT }
        val view = view(*rows.map { it.key to it.section }.toTypedArray())
        val listed = SettingsArea.entries.flatMap { SettingsMap.groups(it, view).keys() } + SettingsMap.groups(null, view).keys()
        assertEquals("a setting is listed twice", listed.distinct(), listed)
        for ((key, section) in shown) {
            val place = SettingsMap.place(key, view)
            assertNotNull("$key opens nowhere", place)
            // More is only ever under the setting he asked for, never where he is left.
            if (place!!.path.last() is More) assertEquals(key, place.setting)
            assertNotNull(key, SettingsMap.openingOfFound(key, view))
            assertTrue(key, SettingsMap.openingOfLink(key, view)!!.path.isNotEmpty())
            when (val home = SettingsMap.home(key, section)) {
                is SettingsMap.Home.Page -> {}
                is SettingsMap.Home.Privacy ->
                    assertTrue("$key is on no page", (key in SettingsMap.groups(home.page, view, com.ericedouard.life.connector.PendantPlace.Here).keys()) != SettingsMap.isInPlace(key))
                is SettingsMap.Home.More, SettingsMap.Home.Developer -> assertTrue("$key is on no page", key in listed)
                is SettingsMap.Home.Section -> throw AssertionError("$key's section ${home.id} is in no area")
            }
        }
        assertFalse("phone.siri" in listed || "phone.messagingRows" in listed || PhoneSettings.NO_PENDANT in listed)
        // Its switch is on the Pendant page alone.
        assertFalse(PhoneSettings.ANDROID_SYNC_ON in SettingsMap.groups(SettingsArea.Pendant, view).keys())
        assertEquals(SettingsOpening(listOf(Area(SettingsArea.Pendant))), SettingsMap.openingOfFound(PhoneSettings.ANDROID_SYNC_ON, view))
        // Interruptions -> More hides Pendant alerts unless Paired.
        assertTrue(SettingsMap.pendantAlerts.any { it in SettingsMap.groups(SettingsArea.Interruptions, view, hasPendant = true).keys() })
        assertTrue(SettingsMap.pendantAlerts.none { it in SettingsMap.groups(SettingsArea.Interruptions, view, hasPendant = false).keys() })
        // The names and the map hold nothing Life no longer has.
        assertEquals(emptySet<String>(), SettingNames.all.keys + SettingNames.unset.keys + SettingNames.choices.keys - rows.map { it.key }.toSet())
    }

    @Test fun aSettingOrSectionLifeAddsLaterIsStillReached() {
        val view = view("brandNew" to "notifications", "newer" to "somethingNew")
        assertEquals(
            Place(listOf(Area(SettingsArea.Interruptions), More(SettingsArea.Interruptions)), "brandNew"),
            SettingsMap.place("brandNew", view),
        )
        assertEquals(listOf("brandNew"), SettingsMap.groups(SettingsArea.Interruptions, view).last().entries.first().keys)
        assertEquals(Place(listOf(Section("somethingNew"))), SettingsMap.place("newer", view))
        assertEquals(listOf("somethingNew"), SettingsMap.newSections(view).map { it.id })
    }

    @Test fun aComputerSettingOpensWhereItIsDrawn() {
        val view = view(
            "host.neverSleep" to "host", "backup" to "host", "openAtLogin" to "host", "connector.origin" to "devicesAndPairing",
            "brandNew" to "host", "host.screenOnPhone" to "host", "screen.excludedApps" to "host", "updateChecks" to "host",
            "updateDownloads" to "host",
        )
        val computer = Area(SettingsArea.Computer)
        assertEquals(Place(listOf(computer, ComputerSleep)), SettingsMap.place("host.neverSleep", view))
        assertEquals(
            Place(listOf(computer, More(SettingsArea.Computer), Phone(PhonePage.Connection))),
            SettingsMap.place("connector.origin", view),
        )
        assertEquals(Place(listOf(computer), "backup"), SettingsMap.place("backup", view))
        assertEquals(Place(listOf(computer, Updates)), SettingsMap.place("updateChecks", view))
        assertEquals(Place(listOf(computer, Updates)), SettingsMap.place("updateDownloads", view))
        assertEquals(SettingsOpening(listOf(computer, Updates)), SettingsMap.openingOfFound("updateChecks", view))
        assertEquals(SettingsOpening(listOf(computer, Updates)), SettingsMap.openingOfLink("computer/updates", view))
        assertEquals(Place(listOf(computer)), SettingsMap.place("host.screenOnPhone", view))
        assertEquals(Place(listOf(computer, RememberedScreen)), SettingsMap.place("screen.excludedApps", view))
        assertEquals(SettingsOpening(listOf(computer, RememberedScreen)), SettingsMap.openingOfFound("screen.excludedApps", view))
        assertEquals(SettingsOpening(listOf(computer, RememberedScreen)), SettingsMap.openingOfLink("computer/screen", view))
        assertEquals(listOf("openAtLogin", "brandNew"), SettingsMap.groups(SettingsArea.Computer, view).keys())
        assertEquals("computer_screen", SettingsMap.setupStep("host.screenOnPhone"))
        assertNull(SettingsMap.setupStep("openAtLogin"))
    }

    // The pages Life's agents link to when an account isn't connected (`notConnected`).
    @Test fun aLinkOpensWhereAnAccountIsConnected() {
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Computer), SettingsPath.ComputerSetup)),
            SettingsMap.openingOfLink("computer/setup", null),
        )
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Phone), SettingsPath.More(SettingsArea.Phone), SettingsPath.MessagingNetworks)),
            SettingsMap.openingOfLink("phone/messaging-networks", null),
        )
    }

    @Serializable private data class LinkNames(val pages: List<String>, val listed: List<String>)

    /** The names Life's agents are given. One added there opens here. */
    @Test fun everyPageAnAgentCanLinkToOpensBeforeSettingsLoad() {
        val names: LinkNames = LifeAPI.json.decodeFromString(File("../../server/src/wire/settings/settings-links.json").readText())
        assertEquals(emptyList<String>(), names.pages.filter { SettingsMap.openingOfLink(it, null) == null })
        // `SettingsPathContent` draws the rest: these it doesn't, so each needs its own page.
        val own = (names.pages + names.listed.map { "$it/line" })
            .associateWith { link -> settingsPageOf(SettingsMap.openingOfLink(link, null)!!.path.last()) { "" } }
            .filterValues { it !is SettingsPathPage }
        val parts = ProfilePart.entries.associate { "privacy/about-you/${it.name.replaceFirstChar(Char::lowercase)}" to ProfilePage(it) }
        assertEquals(
            parts + mapOf(
                "pair" to PairPage, "pendant" to PendantPage, "phone-backup" to BackupPage,
                "phone/chat-filters/new" to ChatFilterPage(null), "privacy/other-sources" to OtherSourcesPage,
                "automation/agents/line" to AgentPage("line"), "phone/chat-filters/line" to ChatFilterPage("line"),
                "phone/messaging-networks/line" to MessagingNetworkPage("line", "LINE"),
                "privacy/shared-with/line" to SharedWithPage("line"),
            ),
            own,
        )
        assertEquals(emptyList<String>(), names.listed.filter { SettingsMap.openingOfLink("$it/line", null) == null })
        // A page's name never hides a setting.
        assertEquals(emptySet<String>(), names.pages.intersect(rows.map { it.key }.toSet()))
    }

    /** With no read of the settings, as while his computer is away: the page shows this phone's key, Back leads to Computer. */
    @Test fun phoneBackupOpensBackupOverComputer() {
        val pages = TabbedPages(nowMillis = { 0L })
        pages.replace(SettingsPage)
        val opening = SettingsMap.openingOfLink("phone-backup", null)!!
        // No sheet and no step: a link only shows the page.
        assertNull(opening.sheet)
        opening.path.forEach { path -> pages.open(settingsPageOf(path) { "" }) }
        assertEquals(BackupPage, pages.top.page)
        pages.back()
        assertEquals(SettingsPathPage(Area(SettingsArea.Computer)), pages.top.page)
        pages.back()
        assertEquals(SettingsPage, pages.top.page)

        val none = com.ericedouard.life.connector.PendantPlace.None
        for (words in listOf("backup key", "phone backup")) {
            val found = SettingsFind.matching(words, null, none).single()
            assertEquals(words, BackupPage, settingsPageOf(found.openingIn(null)!!.path.single()) { "" })
        }
        val recoveryMatches = SettingsFind.matching("recovery key", null, none).map { it.title }
        assertTrue("Backup key" in recoveryMatches)
        assertTrue("Sync" in recoveryMatches)
    }

    @Test fun vaultLinksOpenEachVaultPartWithVaultAndSecurityBackStack() {
        val security = Area(SettingsArea.Security)
        assertEquals(listOf(security, SettingsPath.Vault), SettingsMap.openingOfLink("security/vault", null)?.path)
        assertEquals(listOf(security, SettingsPath.Vault), SettingsMap.openingOfLink("privacy/saved-logins", null)?.path)
        val expected = mapOf(
            "security/vault/logins" to VaultSection.Logins,
            "security/vault/cards" to VaultSection.Cards,
            "security/vault/computer-password" to VaultSection.ComputerPassword,
            "security/vault/signed-in-sites" to VaultSection.Sites,
            "security/vault/1password" to VaultSection.OnePassword,
            "security/vault/sync" to VaultSection.Sync,
        )
        for ((link, part) in expected) {
            assertEquals(
                link,
                SettingsOpening(listOf(security, SettingsPath.Vault, SettingsPath.VaultPart(part))),
                SettingsMap.openingOfLink(link, null),
            )
        }
    }

    @Test fun aSetupLinkOpensItsOwnStep() {
        fun path(raw: String) = SettingsMap.openingOfLink(raw, null)?.path
        val networks = listOf(Area(SettingsArea.Phone), More(SettingsArea.Phone), MessagingNetworks)
        assertEquals(networks + SettingsPath.MessagingNetwork("line"), path("phone/messaging-networks/line"))
        assertEquals(listOf(Area(SettingsArea.AiUsage), Ai(AiPage.Memory)), path("ai-usage/memory"))
        assertEquals(listOf(Area(SettingsArea.AiUsage), Ai(AiPage.Agents)), path("ai-usage/agents"))
        assertEquals(listOf(Area(SettingsArea.Pendant), SpeechToText), path("pendant/speech-to-text"))
        assertEquals(
            listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Sources), SettingsPath.OtherSources), path("privacy/other-sources"),
        )
    }

    @Test fun aLinkToOneThingOpensItOverItsList() {
        fun path(raw: String) = SettingsMap.openingOfLink(raw, null)?.path
        val filters = listOf(Area(SettingsArea.Phone), More(SettingsArea.Phone), SettingsPath.ChatFilters)
        assertEquals(filters + SettingsPath.ChatFilter("quiet"), path("phone/chat-filters/quiet"))
        assertEquals(filters + SettingsPath.ChatFilter(null), path("phone/chat-filters/new"))
        assertEquals(
            listOf(Area(SettingsArea.Automation), More(SettingsArea.Automation), SettingsPath.Agents, SettingsPath.Agent("writer")),
            path("automation/agents/writer"),
        )
        assertEquals(listOf(Area(SettingsArea.Privacy), SettingsPath.SharedWith("maker")), path("privacy/shared-with/maker"))
        assertEquals(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Diagnostics)), path("privacy/shared-with/developer"))
        assertEquals(
            listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.AboutYou), SettingsPath.Profile(ProfilePart.MayKeep)),
            path("privacy/about-you/mayKeep"),
        )
    }

    @Test fun aMalformedLinkOpensNothing() {
        val broken = listOf(
            "automation/agents/", "phone/chat-filters/ ", "privacy/shared-with/", "privacy/shared-with", "privacy/about-you/MayKeep",
            "", "/", "phone/messaging-networks/", "phone/messaging-networks//", "phone/messaging-networks/line/reconnect",
            "phone/messaging-networks/Your account is locked", "phone/messaging-networks/line\n", "phone/messaging-networksline",
            "ai-usage/memory/", "ai-usage/unknown", "AI-usage/memory", " ai-usage/memory",
        )
        for (raw in broken) for (view in listOf(null, view())) assertNull(raw, SettingsMap.openingOfLink(raw, view))
    }

    @Test fun everyLiveVoiceSettingOpensItsOnePage() {
        val keys = listOf(SettingsMap.LIVE_VOICE_PROVIDER, "liveVoice.openai.voice", "liveVoice.gemini.softTicks")
        val view = view(*keys.map { it to "pendant" }.toTypedArray())
        val page = listOf(Area(SettingsArea.Pendant), SettingsPath.LiveVoice)
        for (key in keys) {
            assertEquals(Place(page), SettingsMap.place(key, view))
            assertEquals(SettingsOpening(page), SettingsMap.openingOfFound(key, view))
        }
        assertEquals(SettingsOpening(page), SettingsMap.openingOfLink("pendant/live-voice", null))
        assertTrue(SettingsMap.groups(SettingsArea.Pendant, view).keys().none(SettingsMap::isLiveVoice))
    }

    @Test fun thePendantsLightOpensItsOwnPage() {
        val view = view(SettingsMap.PENDANT_LIGHT to "pendant", SettingsMap.PENDANT_LIGHT_OFF to "developer")
        val page = listOf(Area(SettingsArea.Pendant), SettingsPath.PendantLight)
        assertEquals(Place(page), SettingsMap.place(SettingsMap.PENDANT_LIGHT, view))
        assertEquals(Place(page), SettingsMap.place(SettingsMap.PENDANT_LIGHT_OFF, view))
        assertEquals(SettingsOpening(page), SettingsMap.openingOfFound(SettingsMap.PENDANT_LIGHT, view))
        assertEquals(SettingsOpening(page), SettingsMap.openingOfFound(SettingsMap.PENDANT_LIGHT_OFF, view))
        assertEquals(SettingsOpening(page), SettingsMap.openingOfLink("pendant/light", null))
    }

    @Test fun speechAndAiSettingsOpenOnTheirOwnPages() {
        val view = view(
            "voice.transcriber" to "developer",
            "transcription" to "pendant",
            "engine" to "ai",
            "memoryTier" to "ai",
            SettingsMap.AGENT_ACCESS to "agents",
            SettingsMap.limits[1] to "ai",
        )
        val speech = listOf(Area(SettingsArea.Pendant), SpeechToText)
        assertEquals(Place(speech), SettingsMap.place("voice.transcriber", view))
        assertEquals(Place(speech, "transcription"), SettingsMap.place("transcription", view))
        val privacyView = view("voice.keptVoices" to "pendant", "voice.keptAudio" to "pendant")
        val privacy = listOf(Area(SettingsArea.Pendant), RecordingPrivacy)
        assertEquals(Place(privacy), SettingsMap.place("voice.keptVoices", privacyView))
        assertEquals(Place(privacy), SettingsMap.place("voice.keptAudio", privacyView))
        assertEquals(SettingsOpening(privacy), SettingsMap.openingOfFound("voice.keptVoices", privacyView))
        assertEquals(SettingsOpening(privacy), SettingsMap.openingOfFound("voice.keptAudio", privacyView))
        assertTrue(SettingsMap.groups(SettingsArea.Pendant, privacyView).keys().none { it in SettingsMap.recordingPrivacy })
        assertEquals(SettingsOpening(privacy), SettingsMap.openingOfLink("pendant/recording-privacy", null))
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Pendant), NewVoices)),
            SettingsMap.openingOfLink("pendant/new-voices", null),
        )
        val ai = Area(SettingsArea.AiUsage)
        assertEquals(Place(listOf(ai, Ai(AiPage.Memory))), SettingsMap.place("engine", view))
        assertEquals(Place(listOf(ai, Ai(AiPage.Memory)), "memoryTier"), SettingsMap.place("memoryTier", view))
        assertEquals(
            Place(listOf(ai, Ai(AiPage.Agents)), SettingsMap.AGENT_ACCESS),
            SettingsMap.place(SettingsMap.AGENT_ACCESS, view),
        )
        assertEquals(
            Place(listOf(ai, More(SettingsArea.AiUsage), Ai(AiPage.Limits)), SettingsMap.limits[1]),
            SettingsMap.place(SettingsMap.limits[1], view),
        )
    }

    @Test fun aLinkToASectionAnAreaOrAPhonePageOpensIt() {
        val view = view()
        fun path(raw: String) = SettingsMap.openingOfLink(raw, view)?.path
        assertEquals(listOf(Area(SettingsArea.Interruptions)), path("notifications"))
        assertEquals(listOf(Area(SettingsArea.Automation), More(SettingsArea.Automation)), path("payments"))
        assertEquals(listOf(Area(SettingsArea.Computer)), path("host"))
        assertEquals(listOf(Area(SettingsArea.Computer), More(SettingsArea.Computer), Phone(PhonePage.Connection)), path("devicesAndPairing"))
        assertEquals(listOf(Area(SettingsArea.Pendant)), path("pendant"))
        assertEquals(listOf(Area(SettingsArea.Phone)), path("appearance"))
        assertEquals(listOf(Area(SettingsArea.Phone), More(SettingsArea.Phone), MessagingNetworks), path("messaging"))
        assertEquals(listOf(Area(SettingsArea.AiUsage)), path("ai-usage"))
        assertEquals(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Sources)), path("sources"))
        assertEquals(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.AboutYou)), path("profile"))
        assertEquals(listOf(Phone(PhonePage.Connection)), path("connection"))
        assertNull(path("nothing"))
        // Cold-start / offline links that do not depend on a loaded SettingsView still resolve directly.
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Computer), Updates)),
            SettingsMap.openingOfLink("computer/updates", null),
        )
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Computer), RememberedScreen)),
            SettingsMap.openingOfLink("computer/screen", null),
        )
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Hidden))),
            SettingsMap.openingOfLink("privacy/hidden", null),
        )
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Sources), SettingsPath.GoogleAccounts)),
            SettingsMap.openingOfLink("privacy/google-accounts", null),
        )
        assertEquals(
            SettingsOpening(listOf(Phone(PhonePage.Connection))),
            SettingsMap.openingOfLink("connection", null),
        )
        assertNull(SettingsMap.openingOfLink("vocabulary", null))
    }

    @Test fun backupOpensOfflineBeforeSettingsLoad() {
        val backup = SettingsOpening(listOf(Area(SettingsArea.Computer)), SettingsSheet.Own("backup"))
        assertEquals(backup, SettingsMap.openingOfLink("backup", null))
        assertEquals(backup, SettingsMap.openingOfLink("backup", wireSettings()))
        assertNull(SettingsMap.openingOfLink("backup", view()))
        assertNull(SettingsMap.openingOfLink("unknown", null))
    }

    @Test fun agentAccessOpensTheSamePickerInAllModes() {
        val access = wireSettings().setting(SettingsMap.AGENT_ACCESS)!!
        val modes = listOf(
            JsonPrimitive("full") to "Full Access",
            JsonPrimitive("ask") to "Ask me first",
            JsonPrimitive("isolated") to "Isolated",
        )
        assertEquals(modes, access.choices?.map { it.value to it.label })
        for ((value, label) in modes) {
            val current = access.copy(value = value)
            assertEquals(label, current.now(current.value))
            assertEquals(
                SettingsOpening(sheet = SettingsSheet.Detail("Access for new agent work", listOf(SettingsMap.AGENT_ACCESS))),
                SettingsMap.openingOf(current),
            )
        }
    }

    @Test fun aTapOpensASheetForOneTapAndAPageForTheRest() {
        val view = wireSettings()
        fun tap(key: String) = SettingsMap.openingOf(view.setting(key)!!)
        assertEquals(SettingsOpening(sheet = SettingsSheet.Detail("Haptics", listOf("phone.haptics"))), tap("phone.haptics"))
        assertEquals(SettingsOpening(listOf(Value("vocabulary"))), tap("vocabulary"))
        assertEquals(SettingsOpening(sheet = SettingsSheet.Own("backup")), tap("backup"))
        assertEquals(SettingsOpening(sheet = SettingsSheet.Own(SettingsMap.ASK_LIFE_AI)), tap(SettingsMap.ASK_LIFE_AI))
        assertEquals(SettingsOpening(listOf(Ai(AiPage.Memory))), tap("engine"))
        // Found by a search: one drawn on its page alone opens there.
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Privacy), Privacy(PrivacyPage.Sources))),
            SettingsMap.openingOfFound("sources", view),
        )
        // From a link, the pages above it are under it.
        assertEquals(
            SettingsOpening(listOf(Area(SettingsArea.Pendant), More(SettingsArea.Pendant), Value("vocabulary"))),
            SettingsMap.openingOfLink("vocabulary", view),
        )
    }

    @Test fun whatHeChangedIsListedInItsArea() {
        val view = designSettings()
        val none = com.ericedouard.life.connector.PendantPlace.None
        val changed = SettingsArea.entries.associateWith { area -> SettingsMap.changed(area, view, none) }
        assertTrue(changed.getValue(SettingsArea.Phone).any { it.key == "phone.appearance" })
        assertTrue(changed.values.flatten().all { it.isChanged && !it.isUnavailable && it.section != "developer" })
    }

    @Test fun aSearchFindsSettingsAndPagesByAnyName() {
        val view = wireSettings()
        val none = com.ericedouard.life.connector.PendantPlace.None
        fun titles(words: String) = SettingsFind.matching(words, view, none).map { it.title }
        assertTrue("New to-dos" in titles("to-dos i mention"))
        assertTrue("1Password" in titles("1password"))
        assertTrue("found, and its page is there", SettingsFind.matching("1password", view, none).single().isBuilt)
        assertTrue("Developer settings are found hidden or not", "Hey Life sensitivity" in titles("sensitivity"))
        val all = SettingsFind.all(view, withDeveloper = false, place = none)
        assertFalse(all.any { it.detail == "Developer" })
        assertEquals(all.map { it.title.lowercase() }.sorted(), all.map { it.title.lowercase() })
        assertTrue(all.all { it.openingIn(view) != null })
        // Before Settings was ever read, its pages are still there.
        assertTrue(SettingsFind.all(null, withDeveloper = false, place = none).any { it.title == "Permissions" })
    }

    /** Until a page is drawn no row, search or link to a setting may end on it. */
    @Test fun everySettingOpensOnAPageThisAppDraws() {
        val view = view(*rows.map { it.key to it.section }.toTypedArray())
        for (setting in view.listed(com.ericedouard.life.connector.PendantPlace.None)) {
            val openings = listOfNotNull(
                SettingsMap.openingOf(setting), SettingsMap.openingOfFound(setting.key, view), SettingsMap.openingOfLink(setting.key, view),
            )
            assertEquals(3, openings.size)
            openings.forEach { opening -> assertTrue("${setting.key}: ${opening.path}", opening.path.all { it.isBuilt }) }
        }
        // A page that changes settings in place never sends him to itself.
        for (page in AiPage.entries) assertTrue(SettingsMap.keysOn(page).isNotEmpty())
        assertEquals(listOf("sources", SettingsMap.HIDDEN_SOURCES), SettingsMap.keysOn(PrivacyPage.Sources))
    }
}
