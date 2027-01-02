package com.ericedouard.life.settings

import com.ericedouard.life.search.GlobalSearch
import com.ericedouard.life.settings.phone.CHANGE_PENDANT_TITLE
import com.ericedouard.life.settings.phone.ComputerSleep
import com.ericedouard.life.settings.phone.NewPhoneStage
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.thread.AskedFrom

/** One line of All settings and of a search: a setting, or a page no setting leads to. */
data class SettingsFind(
    val title: String,
    val detail: String?,
    /** The setting's key; null for a page. */
    val key: String? = null,
    val path: SettingsPath? = null,
    /** Other words it is found by. */
    private val also: List<String> = emptyList(),
) {
    val searchID get() = key ?: "page:$title"

    /** False for a page this app doesn't draw yet: a search says so, and nothing leads there. */
    val isBuilt: Boolean get() = path?.isBuilt != false

    fun openingIn(view: SettingsView?): SettingsOpening? =
        if (path != null) SettingsOpening(listOf(path)) else view?.let { SettingsMap.openingOfFound(key!!, it) }

    companion object {
        private fun page(title: String, area: SettingsArea, path: SettingsPath, vararg also: String) =
            SettingsFind(title, area.title, path = path, also = also.asList())

        private val pages = listOf(
            page("AI usage", SettingsArea.AiUsage, SettingsPath.Area(SettingsArea.AiUsage), "AI", "AI accounts", "Backup AI", "Plenty of AI left", "Limits"),
            page("Agents", SettingsArea.Automation, SettingsPath.Agents, "Run agents", "AI accounts"),
            page("Earlier instructions", SettingsArea.Automation, SettingsPath.History, "Preferences", "History"),
            page("Text size and spacing", SettingsArea.Phone, SettingsPath.TextAndSpacing, "Text and spacing", "Font", "Size"),
            page(NewPhoneStage.NAME, SettingsArea.Phone, SettingsPath.NewPhone, "Change phones", "Switch phone", "Pair a phone", "Pairing code", "QR code"),
            page("Permissions", SettingsArea.Phone, SettingsPath.Phone(PhonePage.Permissions), "This phone allows"),
            page("Connection", SettingsArea.Computer, SettingsPath.Phone(PhonePage.Connection), "Server", "Offline"),
            page("Diagnostics", SettingsArea.Phone, SettingsPath.Phone(PhonePage.Diagnostics), "Log", "Report a problem"),
            page("Recordings on this phone", SettingsArea.Phone, SettingsPath.Phone(PhonePage.PhoneBackup), "Backup", "Phone backup"),
            page("Voice recognition", SettingsArea.Pendant, SettingsPath.VoiceRecognition, "Your voice", "Hey Life"),
            page("Recording privacy", SettingsArea.Pendant, SettingsPath.RecordingPrivacy, "Whose voices are kept", "What is kept", "My conversations", "Words only"),
            page(CHANGE_PENDANT_TITLE, SettingsArea.Pendant, SettingsPath.PendantChange, "Replace this pendant", "Forget this pendant", "New pendant", "New phone"),
            page("Live voice", SettingsArea.Pendant, SettingsPath.LiveVoice, "ChatGPT", "Gemini", "Talk out loud", "Conversation"),
            page("Practice “Hey Life”", SettingsArea.Pendant, SettingsPath.OwnerVoice, "Instant feedback", "Voice setup"),
            page("Pair with your computer", SettingsArea.Computer, SettingsPath.Phone(PhonePage.Pair), "Pairing code"),
            page("Computer sleep", SettingsArea.Computer, SettingsPath.ComputerSleep, "Sleep", "Stay awake"),
            page("Remember the screen", SettingsArea.Computer, SettingsPath.RememberedScreen, "Computer screen", "Screen history", "Forget", "Exclude an app"),
            page("Computer setup", SettingsArea.Computer, SettingsPath.ComputerSetup, "Steps on the computer", "macOS permissions"),
            page("Message notifications", SettingsArea.Interruptions, SettingsPath.MessageNotifications, "Messages", "Group chats", "Alerts from each app"),
            page("Messaging networks", SettingsArea.Phone, SettingsPath.MessagingNetworks, "Sign in", "Reconnect", "Draft notifications"),
            page("Chat filters", SettingsArea.Phone, SettingsPath.ChatFilters, "Keep out of my list"),
            page("Updates", SettingsArea.Computer, SettingsPath.Updates, "Computer updates", "Phone updates", "Version"),
            page("Codes and passwords", SettingsArea.Security, SettingsPath.Codes, "Gate", "Door", "Wi-Fi", "Recovery phrase"),
            page("Your Vault", SettingsArea.Security, SettingsPath.Vault, "Saved logins", "1Password", "Logins", "Passwords", "Payment cards", "Credit card"),
            page("About you", SettingsArea.Privacy, SettingsPath.Privacy(PrivacyPage.AboutYou), "Profile", "Goals", "Languages", "You"),
            page("Google accounts", SettingsArea.Privacy, SettingsPath.GoogleAccounts, "Gmail", "Add an account", "Sign in", "Remove an account"),
            page("Connected Lives", SettingsArea.Privacy, SettingsPath.Privacy(PrivacyPage.ConnectedLives), "Connect with someone", "Invite someone", "Answer directly", "Ask me first"),
            page("Connected apps", SettingsArea.Security, SettingsPath.Privacy(PrivacyPage.ConnectedApps), "Paired apps", "Connect an app", "Pairing code"),
            page("Security", SettingsArea.Security, SettingsPath.Area(SettingsArea.Security), "Hey Life", "Voice", "Face ID", "Unlock", "Logins"),
            page("Data sharing", SettingsArea.Privacy, SettingsPath.Area(SettingsArea.Privacy), "Who sees what?", "Other services"),
            SettingsFind("Developer", "For building and testing Life", path = SettingsPath.Developer, also = listOf("Developer tools")),
        )

        /** Everything Settings holds, A to Z, by the names the pages use. Developer's show once Developer is on. */
        fun all(
            view: SettingsView?,
            withDeveloper: Boolean,
            place: com.ericedouard.life.pendant.ReportedPendant.Place,
        ): List<SettingsFind> {
            val settings = view?.listed(place).orEmpty().mapNotNull { setting ->
                val home = SettingsMap.home(setting.key, setting.section)
                val isDeveloper = home == SettingsMap.Home.Developer
                if (isDeveloper && !withDeveloper) return@mapNotNull null
                SettingsFind(setting.label, if (isDeveloper) "Developer" else home.inArea.title, key = setting.key)
            }
            return (settings + pages).sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.title })
        }

        /** What `words` finds, by any name a setting or a page goes by, Developer's included. */
        fun matching(
            words: String,
            view: SettingsView?,
            place: com.ericedouard.life.pendant.ReportedPendant.Place,
        ): List<SettingsFind> {
            val tokens = GlobalSearch.tokens(words)
            return all(view, withDeveloper = true, place = place).filter { found ->
                found.key?.let { view?.setting(it) }?.matches(words) == true ||
                    (found.also + found.title).any { GlobalSearch.matches(it, tokens) }
            }
        }
    }
}

/** "Ask for any change" on a page: his words go to Life as an ordinary ask, with `screen` as what was on his screen. */
data class SettingsAsk(
    val screen: String, val examples: List<String>, val title: String = PROMPT, val prompt: String = PROMPT,
    /** What to say, and what comes of it; null when the prompt says enough. */
    val lead: String? = null,
    /** Typing also finds settings, by any of their names. */
    val findsSettings: Boolean = true,
    /** Whose sound his words are about. */
    val soundPlace: SoundPlace? = null,
) {
    val askedFrom: AskedFrom
        get() = AskedFrom(
            open = screen, tab = "settings", title = soundPlace?.let { "The sound of notifications: ${it.name}" },
            visible = soundPlace?.outsideRef?.let(::listOf),
        )

    companion object {
        const val PROMPT = "Ask for any change"

        val home = SettingsAsk(
            "settings", listOf("Leave me alone at dinner", "Never spend more than $10", "Only use my computer for transcription"),
        )

        /** An exception to when Life notifies him, in his words. */
        val exception = SettingsAsk(
            "settings/interruptions",
            listOf("Quiet at dinner", "Quiet until I’m back from my run, unless it’s about the wedding", "When I say goblin, no notifications about Robin until I say castle"),
            title = "Add exception", prompt = "When should Life act differently?", lead = "Say it in your own words.", findsSettings = false,
        )

        /** A sound to find or make; `place`: whose, when he asks from its own page. */
        fun sound(place: SoundPlace? = null) = SettingsAsk(
            "settings/sounds",
            if (place == null) listOf("Make my family’s messages sound like a marimba", "A cat meow for WhatsApp", "A soft bell for reminders")
            else listOf("A cat meow", "Two soft knocks on wood", "Like a drop of water, but lower"),
            title = "New sound", prompt = "What should it sound like?", lead = "Life can find a sound or make one.", findsSettings = false,
            soundPlace = place,
        )

        /** Life drafts the report as a card he sends himself: nothing goes from here. */
        val problemReport = SettingsAsk(
            "settings/privacy", listOf("Report to Life’s developer that sync keeps failing"), title = "Report a problem", prompt = "Report a problem",
            lead = "Say what went wrong. Your words go to Ask Life’s AI, which writes the mail to Life’s developer. You read it before you send it.", findsSettings = false,
        )

        fun of(area: SettingsArea) = SettingsAsk(
            "settings/${area.id}",
            when (area) {
                SettingsArea.Pendant -> listOf("Only use my computer for transcription", "Don’t suggest speaker names")
                SettingsArea.Phone -> listOf("Use dark mode", "Make your answers a little bigger")
                SettingsArea.Computer -> listOf("Let it sleep at night", "Turn off my backups")
                SettingsArea.Interruptions ->
                    listOf("Everything together at 09:00", "Always notify me about my family", "Only notify me if it’s urgent")
                SettingsArea.Automation -> listOf("Add to-dos without asking", "Only start what I ask for")
                SettingsArea.Privacy -> listOf("Stop sharing diagnostics", "Hide my photos")
                SettingsArea.Security -> listOf("Only accept my voice for Hey Life", "Show connected apps")
                SettingsArea.AiUsage -> listOf("Never spend more than $10", "Build my memory with Claude")
            },
        )
    }
}
