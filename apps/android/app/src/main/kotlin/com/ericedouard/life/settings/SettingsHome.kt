package com.ericedouard.life.settings

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import com.ericedouard.life.R
import com.ericedouard.life.settings.privacy.DataRecipient
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.RegisteredAgents

/** Optional visual metadata for an integration, sent over the wire so clients can render built-in or plugin sources. */
@Serializable data class IntegrationAppearance(
    @Serializable(with = AccentSerializer::class)
    val accent: Accent? = null,
    val symbol: String? = null,
    val path: String? = null,
    val iconPaths: List<String>? = null,
) {
    sealed interface Accent {
        data class Solid(val hex: String) : Accent
        data class Pair(val light: String, val dark: String) : Accent

        /** Resolves a 6-digit hex accent (`#RRGGBB` or `RRGGBB`) to an opaque ARGB color, or null if invalid. */
        fun resolveArgb(isDark: Boolean): Long? = when (this) {
            is Solid -> parseHexArgb(hex)
            is Pair -> {
                val lightArgb = parseHexArgb(light)
                val darkArgb = parseHexArgb(dark)
                if (lightArgb != null && darkArgb != null) {
                    if (isDark) darkArgb else lightArgb
                } else {
                    null
                }
            }
        }
    }

    object AccentSerializer : KSerializer<Accent> {
        override val descriptor: SerialDescriptor = JsonElement.serializer().descriptor

        override fun deserialize(decoder: Decoder): Accent {
            val element = (decoder as JsonDecoder).decodeJsonElement()
            if (element is JsonPrimitive && element.isString) {
                return Accent.Solid(element.content)
            }
            if (element is JsonObject) {
                val light = (element["light"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val dark = (element["dark"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                if (light != null && dark != null) {
                    return Accent.Pair(light = light, dark = dark)
                }
            }
            throw SerializationException("Expected accent hex string or { light, dark } object")
        }

        override fun serialize(encoder: Encoder, value: Accent) {
            val json = encoder as JsonEncoder
            val element = when (value) {
                is Accent.Solid -> JsonPrimitive(value.hex)
                is Accent.Pair -> buildJsonObject {
                    put("light", JsonPrimitive(value.light))
                    put("dark", JsonPrimitive(value.dark))
                }
            }
            json.encodeJsonElement(element)
        }
    }
}

/** Parses a 6-digit hex RGB string (with or without leading `#`) into an opaque `0xFFRRGGBB` ARGB color, or null. */
internal fun parseHexArgb(raw: String): Long? {
    val digits = raw.trim().removePrefix("#")
    if (digits.length != 6) return null
    for (ch in digits) {
        val isHex = ch in '0'..'9' || ch in 'a'..'f' || ch in 'A'..'F'
        if (!isHex) return null
    }
    return 0xFF000000L or digits.toLong(16)
}

/** Maps a server-sent plugin `symbol` name to a bundled Android vector drawable, or null when unmapped. */
fun pluginSymbolDrawable(raw: String?): Int? = when (raw?.trim()) {
    "doc", "doc.text", "doc.plaintext", "note.text", "folder", "creditcard" -> R.drawable.ic_doc
    "mail", "envelope", "envelope.fill" -> R.drawable.ic_mail
    "chat", "bubble", "bubble.left", "message" -> R.drawable.ic_chat
    "phone" -> R.drawable.ic_phone
    "person" -> R.drawable.ic_person
    "clock" -> R.drawable.ic_clock
    "wave", "waveform" -> R.drawable.ic_wave
    "camera" -> R.drawable.ic_camera
    "lock", "shield" -> R.drawable.ic_lock
    "pencil" -> R.drawable.ic_pencil
    "photo" -> R.drawable.ic_photo
    "mic" -> R.drawable.ic_mic
    "computer", "mac", "macbook", "desktopcomputer", "chevron.left.forwardslash.chevron.right" -> R.drawable.ic_computer
    "settings", "gear", "gearshape" -> R.drawable.ic_settings
    "search", "magnifyingglass" -> R.drawable.ic_search
    "archive", "archivebox" -> R.drawable.ic_archive
    "sparkles" -> R.drawable.ic_sparkle
    "bell" -> R.drawable.ic_mark
    "link", "globe" -> R.drawable.ic_open
    "tag" -> R.drawable.ic_pinned
    "exclamationmark.triangle" -> R.drawable.ic_stop
    "checkmark.seal" -> R.drawable.ic_tick
    "ghost", "phantom" -> R.drawable.ic_ghost
    else -> null
}

/** Something he connects to Life (`read_integrations`), as far as Settings reads it. */
@Serializable data class Integration(
    val id: String, val name: String, val group: String, val needsSignIn: Boolean? = null,
    val canReconnectFromPhone: Boolean? = null, val state: State = State.Unknown,
    /** The source it reads, by Life's name for it; null for the AI and payments. */
    val source: String? = null,
    /** What Life has of it, how far its history is, and why it stopped, each in Life's words. */
    val holds: String? = null, val backfill: String? = null, val why: String? = null,
    /** What setting a messaging network up asks next; null for anything else, and for one his computer can't offer. */
    val setup: Setup? = null,
    val requirements: List<Requirement> = emptyList(),
    /** Whether a messaging app was ever linked. */
    val bridgeLinked: Boolean? = null, val isHiddenInSetup: Boolean? = null,
    /** A messaging app the computer can add on his tap here, nothing being there yet. */
    val canAddFromPhone: Boolean? = null,
    /** His computer has none of what messaging needs yet. */
    val isHomeserverMissing: Boolean? = null,
    val canRemove: Boolean? = null,
    /** History range choices offered during setup for `ai`. */
    val howFarBack: HowFarBack? = null,
    /** Optional visual metadata for built-in or plugin sources. */
    val appearance: IntegrationAppearance? = null,
    val storeAbsent: Boolean? = null,
) {
    @Serializable data class HowFarBack(val choices: List<Choice> = emptyList(), val picked: String? = null) {
        @Serializable data class Choice(
            val from: String,
            val label: String,
            val hours: Double,
            val pick: Boolean? = null,
            val usd: Double? = null,
        )
    }
    @Serializable enum class State {
        @SerialName("off") Off,
        @SerialName("waiting_on_user") WaitingOnUser,
        @SerialName("connecting") Connecting,
        @SerialName("working") Working,
        @SerialName("broken") Broken,
        @SerialName("unknown") Unknown,
    }

    @Serializable enum class Setup {
        @SerialName("connected") Connected,
        /** Started at his computer, never signed in. */
        @SerialName("finish") Finish,
        /** Its own keys are missing, which only the computer takes. */
        @SerialName("needs_keys") NeedsKeys,
        /** He turned it off. */
        @SerialName("off") Off,
        /** Never touched. */
        @SerialName("offered") Offered,
        @SerialName("sign_in_again") SignInAgain,
        @SerialName("unknown") Unknown,
    }

    /** Something it needs to run; `isUnread`: Life couldn't tell, so `done` proves nothing. */
    @Serializable data class Requirement(
        val kind: String? = null, val check: String? = null, val done: Boolean? = null, val with: String? = null, val isUnread: Boolean? = null,
    )

    val isOff: Boolean get() = setup == Setup.Off
    val isNotSetUp: Boolean get() = setup == Setup.Finish || setup == Setup.NeedsKeys || setup == Setup.Offered
    /** It was signed in and is no longer. */
    val hasStopped: Boolean get() = needsSignIn == true && !isOff && !isNotSetUp
    /** Confirmed missing: a check that couldn't be read proves no refusal. */
    val needsFullDiskAccess: Boolean
        get() = requirements.any { it.kind == "permission" && it.check == "full_disk_access" && it.done == false && it.isUnread != true }
    /** Life couldn't check it, so neither a refusal nor a grant may be claimed. */
    val isFullDiskAccessUnread: Boolean
        get() = requirements.any { it.kind == "permission" && it.check == "full_disk_access" && it.isUnread == true }
    /** Full Disk Access is what stops it. A library that isn't there can't be read with any permission. */
    val isStoppedByAccess: Boolean get() = needsFullDiskAccess && storeAbsent != true
    /** The messaging network it is; null for anything else. */
    val network: String? get() = id.removePrefix("network:").takeIf { it != id }

    fun isMissing(kind: String, with: String? = null) = requirements.any { it.kind == kind && it.done == false && (with == null || it.with == with) }

    /** It can't run, for a reason Life has read. */
    val isKnownStopped: Boolean
        get() {
            val unmet = requirements.filter { it.done == false }
            return (state == State.Broken || state == State.WaitingOnUser) && (unmet.isEmpty() || unmet.any { it.isUnread != true })
        }
}

/** The home's line under an area: how it is set now, as far as Life's settings say (`shown` is a row's value). The pendant's
 * and the computer's own state are the home's to add. */
fun SettingsView.homeLine(area: SettingsArea, shown: (Setting) -> JsonElement?): String? {
    fun now(key: String): String? = setting(key)?.let { it.now(shown(it)) }
    fun held(key: String): JsonElement? = setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }
    return when (area) {
        SettingsArea.Pendant, SettingsArea.Computer -> null
        SettingsArea.Phone -> listOfNotNull(
            now(PhoneSettings.APPEARANCE)?.let { "$it appearance" }, held("phone.haptics")?.let { if (it.isOn) "haptics on" else "haptics off" },
        ).joinToString(", ").replaceFirstChar(Char::uppercase).ifEmpty { null }
        SettingsArea.Interruptions -> now(SettingsMap.INTERRUPTION_LEVEL)
        SettingsArea.Automation -> automation?.title
        SettingsArea.Privacy -> held("sources")?.items?.size?.let { if (it == 1) "Life reads 1 source" else "Life reads $it sources" }
        SettingsArea.Security -> null
        SettingsArea.AiUsage -> listOfNotNull(
            now(SettingsMap.MEMORY_AI),
            held(SettingsMap.SPENDING_LIMIT)?.let { if (it.amount == null) "no spending limit" else "${now(SettingsMap.SPENDING_LIMIT)} a month at most" },
        ).joinToString(", ").replaceFirstChar(Char::uppercase).ifEmpty { null }
    }
}

/** Automation tile line on Settings home: prefers the real active task title from [AgentWork], else the automation mode (`#5504`). */
fun automationHomeLine(automationTitle: String?, work: AgentWork?): String? {
    val running = work?.running.orEmpty()
    val first = running.firstOrNull { it.title.isNotBlank() }
    if (first != null) {
        return if (running.size > 1) "${first.title} · +${running.size - 1}" else first.title
    }
    return automationTitle
}

/** Everyone on Privacy's map counted; a count Life can't be sure of is not given (the iPhone's `sharing`). */
fun SettingsView.privacySummary(agents: RegisteredAgents?, isPushed: Boolean, shown: (Setting) -> JsonElement?): String? {
    if (agents == null) return null
    val shared = DataRecipient.all(this, agents, isPushed, shown)
    if (shared.unknown.isNotEmpty()) return "Partly unknown"
    return if (shared.recipients.size == 1) "1 service gets data" else "${shared.recipients.size} services get data"
}

/** A row's line for a setting, or for several read as one: what is set of them, never each with its name. Each comes with
 * what its row shows (`SettingsModel.shown`). Null when it isn't known. */
fun lineOf(settings: Map<Setting, JsonElement?>): String? {
    settings.entries.singleOrNull()?.let { (setting, shown) -> if (setting.key !in SettingsMap.pendantAlerts) return setting.now(shown) }
    if (settings.keys.map { it.key } == SettingsMap.speakerNames) return speakerNames(settings)
    if (settings.keys.any { it.key in SettingsMap.pendantAlerts }) {
        val active = settings.filterKeys { it.notYet == null }
        if (active.isEmpty()) return null
        val known = active.mapNotNull { (setting, shown) -> shown?.takeIf(setting::isKnown)?.let { setting to it } }
        if (known.size < active.size) return null
        val names = listOf("low battery", "full storage", "upload")
        return known.filter { (_, shown) -> (shown.amount ?: 0.0) > 0 }
            .joinToString(", ") { (setting) -> names[SettingsMap.pendantAlerts.indexOf(setting.key)] }
            .replaceFirstChar(Char::uppercase).ifEmpty { "Off" }
    }
    val known = settings.mapNotNull { (setting, shown) -> shown?.takeIf(setting::isKnown)?.let { setting to it } }
    if (known.isEmpty()) return null
    return known.filter { (_, shown) -> shown != JsonNull && shown != JsonPrimitive(false) }
        .mapNotNull { (setting, shown) -> if (setting.control.kind == SettingControl.Kind.Switch) setting.label else setting.now(shown) }
        .filter { it != Setting.NOT_SET }.joinToString(", ").ifEmpty { Setting.NOT_SET }
}

/** The usual sets by name; another mix says so. */
private fun speakerNames(settings: Map<Setting, JsonElement?>): String? {
    if (settings.any { (setting, shown) -> shown == null || !setting.isKnown(shown) }) return null
    return when (settings.values.map { it!!.isOn }) {
        listOf(false, false, false) -> "Off"
        listOf(true, false, false) -> "People you named"
        listOf(true, true, true) -> "Also suggestions"
        else -> "Custom"
    }
}
