package com.ericedouard.life.settings

import kotlinx.serialization.Serializable

/** One of Settings' eight areas, each with its page (`#5504`). */
@Serializable enum class SettingsArea(
    val id: String,
    val title: String,
    /** The page one level under it, named for what it holds. */
    val placeTitle: String,
) {
    Pendant("pendant", "Pendant", "Voices and words"),
    Phone("phone", "Phone", "Text and messaging"),
    Computer("computer", "Computer", "Connection and setup"),
    Interruptions("interruptions", "Interruptions", "Alerts and wording"),
    Automation("automation", "Automation", "Agents and apps"),
    Privacy("privacy", "Privacy", "People and services"),
    Security("security", "Security", "Access and logins"),
    AiUsage("ai-usage", "AI usage", "Accounts and models"),
}

@Serializable enum class PhonePage(val id: String) {
    Permissions("permissions"), Connection("connection"), Diagnostics("diagnostics"), Pair("pair"), PhoneBackup("phone-backup"),
}

@Serializable enum class AiPage { Memory, Agents, SpendingLimit, Limits, Models }

@Serializable enum class PrivacyPage { Sources, AboutYou, Hidden, ConnectedLives, ConnectedApps, Receipts, Diagnostics }

/** One subpage under Your Vault (`VaultPart` on Apple). */
@Serializable enum class VaultSection { Logins, Cards, ComputerPassword, Sites, OnePassword, Sync }

/** A page keyed by a [SettingsPath], so subpackages can check the top page without depending on `settings.hub`. */
interface SettingsPathOwner {
    val path: SettingsPath
}

/** Whether this app draws the page: until it does, no row and no search leads there. All are drawn today. */
val SettingsPath.isBuilt: Boolean get() = true

/** A page Settings pushes. */
@Serializable sealed interface SettingsPath {
    @Serializable data class Area(val area: SettingsArea) : SettingsPath
    /** An area's settings under its one choice. */
    @Serializable data class More(val area: SettingsArea) : SettingsPath
    /** What he changed in an area, each with its way back. */
    @Serializable data class Defaults(val area: SettingsArea) : SettingsPath
    @Serializable data class Ai(val page: AiPage) : SettingsPath
    @Serializable data class Privacy(val page: PrivacyPage) : SettingsPath
    /** Every Google account Life uses. */
    @Serializable data object GoogleAccounts : SettingsPath
    @Serializable data class Phone(val page: PhonePage) : SettingsPath
    /** One of Life's sections this app has no area for. */
    @Serializable data class Section(val id: String) : SettingsPath
    /** One Life connected to his, by its id. */
    @Serializable data class ConnectedLife(val id: String) : SettingsPath
    /** What that Life and his asked each other. */
    @Serializable data class ConnectedLifeHistory(val id: String) : SettingsPath
    @Serializable data class LifeInstructions(val id: String) : SettingsPath
    /** Connects another: `person` and `name` when he came from their page, `hasCode` when he starts from their invite. */
    @Serializable data class ConnectLife(val person: String? = null, val name: String? = null, val hasCode: Boolean = false) : SettingsPath
    /** A setting typed or with parts, on its own page. */
    @Serializable data class Value(val key: String) : SettingsPath
    /** Signs a messaging network in again. */
    @Serializable data class ReconnectNetwork(val network: String, val name: String) : SettingsPath
    /** Every setting, A to Z. */
    @Serializable data object All : SettingsPath
    @Serializable data object AiScopes : SettingsPath
    @Serializable data object Developer : SettingsPath
    @Serializable data object Preferences : SettingsPath
    /** One structured preference (`personality`, `format`, `approvals`, `#5416`). */
    @Serializable data class Preference(val key: String) : SettingsPath
    /** One learned skill from scoped feedback (`#5462`). */
    @Serializable data class LearnedSkill(val id: String) : SettingsPath
    @Serializable data object Agents : SettingsPath
    /** One registered agent, by its id. */
    @Serializable data class Agent(val id: String) : SettingsPath
    @Serializable data object ChatFilters : SettingsPath
    /** One chat filter; null: a new one. */
    @Serializable data class ChatFilter(val id: String?) : SettingsPath
    /** What one company receives. */
    @Serializable data class SharedWith(val id: String) : SettingsPath
    /** One part of About you. */
    @Serializable data class Profile(val part: ProfilePart) : SettingsPath
    @Serializable data object ComputerSetup : SettingsPath
    @Serializable data object ComputerSleep : SettingsPath
    /** Instructions he replaced or ended. */
    @Serializable data object History : SettingsPath
    @Serializable data object MessageNotifications : SettingsPath
    /** What each kind of notification, messaging app, person and chat plays. */
    @Serializable data object NotificationSounds : SettingsPath
    /** One of them, with the sounds to choose from. */
    @Serializable data class NotificationSound(val place: SoundPlace) : SettingsPath
    @Serializable data object MessagingNetworks : SettingsPath
    /** One network's own page: opening it only shows it, unlike `ReconnectNetwork`. */
    @Serializable data class MessagingNetwork(val source: String) : SettingsPath
    /** What Life could read and doesn't. */
    @Serializable data object OtherSources : SettingsPath
    /** The code that pairs a new phone, shown on this one. */
    @Serializable data object NewPhone : SettingsPath
    @Serializable data object OwnerVoice : SettingsPath
    @Serializable data object RecordingPrivacy : SettingsPath
    /** How bright the pendant's light is. */
    @Serializable data object PendantLight : SettingsPath
    /** A new phone, or another pendant. */
    @Serializable data object PendantChange : SettingsPath
    @Serializable data object NewVoices : SettingsPath
    /** Remember the screen: today as marks, a time to forget, the apps he excludes. */
    @Serializable data object RememberedScreen : SettingsPath
    @Serializable data object SpeechToText : SettingsPath
    @Serializable data object TextAndSpacing : SettingsPath
    @Serializable data object Updates : SettingsPath
    @Serializable data object Codes : SettingsPath
    @Serializable data object Vault : SettingsPath
    @Serializable data class VaultPart(val part: VaultSection) : SettingsPath
    @Serializable data object VoiceRecognition : SettingsPath
    @Serializable data object Plugins : SettingsPath
    @Serializable data class Plugin(val id: String) : SettingsPath
    /** Who he talks with live, how it sounds, and its key. */
    @Serializable data object LiveVoice : SettingsPath
    /** The voices of the one he talks with. */
    @Serializable data object LiveVoiceVoices : SettingsPath
    /** The key of one of them (`LiveVoiceProvider.id`). */
    @Serializable data class LiveVoiceKey(val provider: String) : SettingsPath
}

/** What opens over a Settings page to change a setting. */
sealed interface SettingsSheet {
    /** One setting, or a few read as one, changed in place. */
    data class Detail(val title: String, val keys: List<String>) : SettingsSheet
    /** The sheet made for this setting alone: backup, updates, unlock, an AI limit, Ask Life's AI. */
    data class Own(val key: String) : SettingsSheet
}

/** Where a tap or a link leads: the pages to push, then the sheet over the last. */
data class SettingsOpening(val path: List<SettingsPath> = emptyList(), val sheet: SettingsSheet? = null)
