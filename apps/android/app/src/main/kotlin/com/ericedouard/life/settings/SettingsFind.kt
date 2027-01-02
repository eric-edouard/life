package com.ericedouard.life.settings

import com.ericedouard.life.connector.PendantPlace
import com.ericedouard.life.ui.SearchMatch

internal const val CHANGE_PENDANT_TITLE = "Change phone or pendant"
internal const val NEW_PHONE_TITLE = "Move to a new phone"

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
            page(NEW_PHONE_TITLE, SettingsArea.Phone, SettingsPath.NewPhone, "Change phones", "Switch phone", "Pair a phone", "Pairing code", "QR code"),
            page("Permissions", SettingsArea.Phone, SettingsPath.Phone(PhonePage.Permissions), "This phone allows"),
            page("Connection", SettingsArea.Computer, SettingsPath.Phone(PhonePage.Connection), "Server", "Offline"),
            page("Diagnostics", SettingsArea.Phone, SettingsPath.Phone(PhonePage.Diagnostics), "Log", "Report a problem"),
            page("Backup key", SettingsArea.Computer, SettingsPath.Phone(PhonePage.PhoneBackup), "Recovery key", "Phone backup", "Recordings on this phone"),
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
            page("Codes and passwords", SettingsArea.Security, SettingsPath.Codes, "Gate", "Door", "Wi-Fi", "Recovery phrase", "Codes recovery key"),
            page("Your Vault", SettingsArea.Security, SettingsPath.Vault, "Vault", "Passwords", "Saved logins", "Keychain"),
            page("Logins", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.Logins), "Password", "Username", "Sign in", "Import", "Bring logins", "Website"),
            page("Payment cards", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.Cards), "Credit card", "Debit card", "Visa", "Mastercard", "Expiry", "Pay"),
            page("Computer password", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.ComputerPassword), "Mac password", "Unlock", "Run once", "Administrator"),
            page("Signed-in sites", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.Sites), "Stay signed in", "Sessions", "Sign out", "Cookies", "Websites"),
            page("1Password", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.OnePassword), "op", "Service account", "Token", "Password manager"),
            page("Sync", SettingsArea.Security, SettingsPath.VaultPart(VaultSection.Sync), "Recovery key", "Vault key", "Rotate", "Reset", "New phone", "Other device"),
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
            place: PendantPlace,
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
            place: PendantPlace,
        ): List<SettingsFind> {
            val tokens = SearchMatch.tokens(words)
            return all(view, withDeveloper = true, place = place).filter { found ->
                found.key?.let { view?.setting(it) }?.matches(words) == true ||
                    (found.also + found.title).any { SearchMatch.matches(it, tokens) }
            }
        }
    }
}
