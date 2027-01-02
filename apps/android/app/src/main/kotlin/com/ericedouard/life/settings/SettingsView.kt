package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.agents.AISelection
import java.time.Instant
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.longOrNull
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.phone.MyConversationsNeeds
import com.ericedouard.life.settings.phone.NightlyReport
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.privacy.Profile
import com.ericedouard.life.settings.privacy.listed

/**
 * Life's answer to `read_settings`: the sections in its order, every setting, and what the home and the rows read beside
 * them. Each part is absent from an older computer's answer or a read narrowed past it. The parts only one area draws
 * (yesterday's notifications) are for that area to add.
 */
data class SettingsView(
    val version: String? = null,
    val sections: List<Section>,
    val settings: List<Setting>,
    val macSteps: List<MacStep> = emptyList(),
    val automation: Automation? = null,
    /** What each step's state is called; `Waiting` is this app's own. */
    val stepWords: Map<String, String> = emptyMap(),
    /** Where an assistant adds Life; null: no web address yet. */
    val connectorAddress: String? = null,
    val hostComputer: HostComputer? = null,
    val hostPower: HostPower? = null,
    val aiOverview: AiOverview? = null,
    val openRouterModels: List<OpenRouterCatalogModel> = emptyList(),
    val openRouterPauses: List<OpenRouterPause> = emptyList(),
    /** Screen lock and still capability on his computer (macOS and Windows). */
    val hostScreen: HostScreen? = null,
    /** Null on a Windows computer. */
    val hostUnlock: HostUnlock? = null,
    /** Mac local speech model consent & download status; null on Windows or when not applicable. */
    val speechModels: SpeechModelsState? = null,
    /** How many of its rows and parts this app could not read: left out, and said (`unreadLine`). */
    val unread: Int = 0,
    /** Every app and phone paired with his Life. */
    val pairedApps: List<PairedApp> = emptyList(),
    /** The pairing it was read under. */
    val readFrom: String = "",
    /** What a person sets up once, in Life's order; null: the computer doesn't say it. */
    val setupSteps: List<ListedSetupStep>? = null,
    /** Null: Life couldn't say, or this app couldn't read it. */
    val profile: Profile? = null,
    /** Reversible Hide in Life summary (`Settings > Privacy > Hidden`, #5468); null from older hosts or narrowed reads. */
    val hiddenInLife: HiddenInLife? = null,
    /** Who and what has a notification sound of its own (Settings > Sounds); null from a narrowed read. */
    val ownSounds: OwnSounds? = null,
    /** What Computer alerts draws; null from a read without it. */
    val nightlyReport: NightlyReport? = null,
    /** What his computer lacks for `voice.keptVoices` `my_conversations`; null when absent or unread. */
    val myConversationsNeeds: MyConversationsNeeds? = null,
    /** Installed plugins returned by `read_settings.plugins`. */
    val plugins: List<SettingsPlugin> = emptyList(),
    /** The voices he can talk with live; empty from a read of other settings. */
    val liveVoice: List<LiveVoiceProvider> = emptyList(),
    /** When this read landed on the phone (used to clear `unsure` account acts after a fresh refresh). */
    val readAt: Instant? = null,
    /** What became of the pairing codes, each told by when it runs out, never by the code: the one waiting, the one wrong tries ended, the last one used. */
    val openPairingExpiresAt: Instant? = null,
    val lockedPairingExpiresAt: Instant? = null,
    val usedPairingExpiresAt: Instant? = null,
    val analyticsSince: Long? = null,
    val diagnosticsSince: Long? = null,
    val reportingUnanswered: Boolean? = null,
    val storageEncryption: StorageEncryption? = null,
) {
    @Serializable data class Section(val id: String, val title: String)

    /** Canonical hardware shape (`laptop` or `mini`) and whether a display is attached (`false` = headless). */
    @Serializable data class HostComputer(val shape: String, val hasScreen: Boolean? = null)

    @Serializable data class HostPower(
        val state: String,
        val battery: Int? = null,
        val isHeld: Boolean = false,
        val isPluggedInOnly: Boolean? = null,
        val hasBattery: Boolean? = null,
    ) {
        val offersClosedLid: Boolean get() = isPluggedInOnly == true && hasBattery == true
    }

    @Serializable data class HostScreen(val isLocked: Boolean? = null, val givesStills: Boolean = false)

    @Serializable data class HostUnlock(val isLocked: Boolean? = null)

    @Serializable data class SpeechModelsState(
        val state: String,
        val mode: String? = null,
        val downloadBytes: Long? = null,
        val requiredFreeGb: Int? = null,
        val line: String? = null,
        val percent: Int? = null,
        val reason: String? = null,
    )

    /** How much Life does without being asked: four settings under one name. */
    @Serializable data class Automation(
        val level: String, val levels: List<Level> = emptyList(),
        /** No to-do app: adding to-dos counts for no level until he adds one. */
        val needsTodoApp: Boolean = false,
    ) {
        /** `needsConfirm`: choosing it now asks "Are you sure?" first. `parts`: what it sets, by setting key. */
        @Serializable data class Level(val id: String, val label: String, val needsConfirm: Boolean = true, val parts: Map<String, Boolean> = emptyMap())

        /** Null for a level this app can't name. */
        val title: String? get() = if (level == "custom") "Custom" else levels.firstOrNull { it.id == level }?.label
    }

    fun setting(key: String): Setting? = settings.firstOrNull { it.key == key }
    fun plugin(id: String): SettingsPlugin? = plugins.firstOrNull { it.id == id }
    fun pluginSettings(pluginId: String): List<Setting> {
        val prefix = "plugin.$pluginId."
        return settings.filter { it.key.startsWith(prefix) }
    }
    fun openRouterPause(use: String): OpenRouterPause? = openRouterPauses.firstOrNull { it.use == use }
    fun openRouterPauses(use: String): List<OpenRouterPause> = openRouterPauses.filter { it.use == use }

    /** Retention of the chosen OpenRouter memory model; null when the catalog is absent and no custom model is set. */
    fun memoryOpenRouterRetention(shownModel: JsonElement?): OpenRouterRetention? {
        val id = shownModel?.text
        if (id != null) {
            return openRouterModels.firstOrNull { it.id == id }?.retention ?: OpenRouterRetention.Unknown
        }
        return openRouterModels.firstOrNull { it.isRecommended }?.retention
    }

    /** Retention of the chosen OpenRouter agents model; null when agents don't use OpenRouter (`pi`). */
    fun agentsOpenRouterRetention(shownAgent: JsonElement?): OpenRouterRetention? {
        val selection = shownAgent?.let(AISelection::of)
        val instanceId = selection?.instanceId ?: aiOverview?.agents?.instanceId
        val isPi = instanceId == "pi" || (instanceId != null && aiOverview?.account(instanceId)?.driver == "pi")
        if (!isPi) return null
        val choices = setting(SettingsMap.AGENT_AI)?.choices.orEmpty()
        val piModels = choices.mapNotNull { it.agent }.filter { it.instanceId == instanceId }
        val modelId = selection?.model
        if (modelId != null) {
            val match = piModels.firstOrNull { it.modelId == modelId } ?: return OpenRouterRetention.Unknown
            if (match.retention != OpenRouterRetention.Unknown) return match.retention
            val catalogId = match.openRouterModel ?: modelId.removePrefix("openrouter/")
            return openRouterModels.firstOrNull { it.id == catalogId }?.retention ?: OpenRouterRetention.Unknown
        }
        return openRouterModels.firstOrNull { it.isRecommended }?.retention
    }
    /** Said wherever all is said to be well, or a list to be whole. */
    val unreadLine: String?
        get() = when (unread) {
            0 -> null
            1 -> "1 part of Settings couldn’t be read"
            else -> "$unread parts of Settings couldn’t be read"
        }

    fun macStep(id: String): MacStep? = macSteps.firstOrNull { it.id == id }
    /** Accessibility at the computer, while it says that step is still to do: what his hands on its screen need. */
    val accessibilityStepToDo: MacStep?
        get() = macStep("permission:accessibility")?.takeIf { it.needsHim || it.status == MacStep.Status.Waiting }
    fun setupStep(id: String): ListedSetupStep? = setupSteps?.firstOrNull { it.id == id }
    /** The setup step the computer's own step `id` finishes. */
    fun setupStepAt(id: String): ListedSetupStep? = setupSteps?.firstOrNull { it.landing == Landing.ComputerStep(id) }
    /** It worked and stopped: its page never says it is on, whatever the computer's step says. */
    fun isStopped(id: String): Boolean = setupStepAt(id)?.state == ListedSetupStep.State.Broken

    /** The steps the computer should know and doesn't; the phone answers for its own. */
    val unreadSteps: List<ListedSetupStep>? get() = setupSteps?.filter { it.state == ListedSetupStep.State.Unknown && it.landing != null && it.id !in ListedSetupStep.phones }

    /** The settings this phone lists: a pendant's only when held here or elsewhere (or not opted out), and none of `NOT_LISTED`. */
    fun listed(place: com.ericedouard.life.pendant.ReportedPendant.Place): List<Setting> {
        val hasNoPendant = setting(PhoneSettings.NO_PENDANT)?.value?.isOn == true
        val hasPendant = !com.ericedouard.life.pendant.ReportedPendant.isEffectiveNoPendant(hasNoPendant, place)
        return settings.filter { it.key !in NOT_LISTED && (it.needs != "pendant" || hasPendant) }
    }

    /** What `step` is now, in a word; null when the computer sent no word for it. */
    fun word(step: MacStep): String? = when (step.status) {
        MacStep.Status.Waiting -> "Waiting for your computer"
        MacStep.Status.Done -> stepWords["done"]
        MacStep.Status.Needed -> stepWords["needed"]
        MacStep.Status.Broken -> stepWords["broken"]
        MacStep.Status.Unknown -> stepWords["unknown"]
    }

    /** The step at the computer that a switch `shown` on still waits for: until then it does nothing. */
    fun missingStep(setting: Setting, shown: JsonElement?): MacStep? =
        SettingsMap.setupStep(setting.key)?.takeIf { shown?.isOn == true }?.let(::macStep)
            ?.takeIf { it.needsHim || it.status == MacStep.Status.Waiting }

    companion object {
        /** Read row by row: one this app can't read is counted and left out, never the end of the whole read. An answer
         * without its lists is no answer. */
        fun of(answer: JsonObject, readFrom: String = ""): SettingsView {
            var unread = 0
            fun <T> reading(read: () -> T): T? = try {
                read()
            } catch (_: IllegalArgumentException) {
                unread++
                null
            }
            fun list(name: String) = requireNotNull(answer[name]) { "$name is missing" }.jsonArray
            fun part(name: String): JsonElement? = answer[name]?.takeIf { it != JsonNull }
            fun rows(name: String) = part(name)?.let { rows -> reading { rows.jsonArray } }.orEmpty()
            val sections = list("sections").mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<Section>(it) } }
            val settings = list("settings").mapNotNull {
                reading { LifeAPI.json.decodeFromJsonElement<Setting>(it).copy(readFrom = readFrom) }
            }
            val pairedApps = rows("pairedApps").mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<PairedApp>(it) } }
            val macSteps = rows("macSteps").mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<MacStep>(it) } }
            val automation = part("automation")?.let { reading { LifeAPI.json.decodeFromJsonElement<Automation>(it) } }
            val aiOverview = part("aiOverview")?.let { reading { LifeAPI.json.decodeFromJsonElement<AiOverview>(it) } }
            val openRouterModels = rows("openRouterModels").mapNotNull {
                reading { LifeAPI.json.decodeFromJsonElement<OpenRouterCatalogModel>(it) }
            }
            val openRouterPauses = rows("openRouterPauses").mapNotNull {
                reading { LifeAPI.json.decodeFromJsonElement<OpenRouterPause>(it) }
            }
            val profile = part("profile")?.let { reading { LifeAPI.json.decodeFromJsonElement<Profile>(it) } }
            val setupSteps = part("setupSteps")?.let { steps -> reading { steps.jsonArray } }
                ?.mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<ListedSetupStep>(it) } }
            val hostComputer = part("hostComputer")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostComputer>(it) } }
            val hostPower = part("hostPower")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostPower>(it) } }
            val hostScreen = part("hostScreen")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostScreen>(it) } }
            val hostUnlock = part("hostUnlock")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostUnlock>(it) } }
            val speechModels = part("speechModels")?.let { reading { LifeAPI.json.decodeFromJsonElement<SpeechModelsState>(it) } }
            val hiddenInLife = part("hiddenInLife")?.let { reading { LifeAPI.json.decodeFromJsonElement<HiddenInLife>(it) } }
            val ownSounds = part("ownSounds")?.let { reading { LifeAPI.json.decodeFromJsonElement<OwnSounds>(it) } }
            val nightlyReport = part("nightlyReport")?.let { reading { LifeAPI.json.decodeFromJsonElement<NightlyReport>(it) } }
            val myConversationsNeeds = part("myConversationsNeeds")?.text?.let(MyConversationsNeeds::of)
            val plugins = rows("plugins").mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<SettingsPlugin>(it) } }
            val liveVoice = rows("liveVoice").mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<LiveVoiceProvider>(it) } }
            val stepWords = part("macStepWords")?.parts?.get("statuses")?.parts.orEmpty()
                .mapNotNull { (status, word) -> word.text?.let { status to it } }.toMap()
            fun codeEnd(which: String) = part("${which}PairingExpiresAt")?.text?.let { runCatching { Instant.parse(it) }.getOrNull() }
            return SettingsView(
                answer["version"]?.text, sections, settings, macSteps, automation, stepWords, part("connectorAddress")?.text,
                hostComputer, hostPower, aiOverview, openRouterModels, openRouterPauses, hostScreen, hostUnlock, speechModels, unread, pairedApps, readFrom, setupSteps, profile, hiddenInLife,
                ownSounds, nightlyReport, myConversationsNeeds, plugins, liveVoice,
                openPairingExpiresAt = codeEnd("open"), lockedPairingExpiresAt = codeEnd("locked"), usedPairingExpiresAt = codeEnd("used"),
                storageEncryption = part("storageEncryption")?.let { reading { LifeAPI.json.decodeFromJsonElement<StorageEncryption>(it) } },
                analyticsSince = (part("analyticsSince") as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull,
                diagnosticsSince = (part("diagnosticsSince") as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull,
                reportingUnanswered = when (part("reportingUnanswered")) {
                    JsonPrimitive(true) -> true
                    JsonPrimitive(false) -> false
                    else -> null
                },
            )
        }

        /** How chats are grouped is picked in the chat list. Siri is the iPhone's. `phone.noPendant` is replaced by
         * Add a pendant / Pair a pendant / I don't use one. */
        private val NOT_LISTED = setOf(PhoneSettings.MESSAGING_ROWS, "phone.siri", PhoneSettings.NO_PENDANT)
    }
}

/** Whether an OpenRouter model's hosts promise zero retention; any unknown or missing wire value reads as `Unknown`. */
@Serializable(with = OpenRouterRetentionSerializer::class)
enum class OpenRouterRetention(val wire: String) {
    Nothing("nothing"),
    Flagged("flagged"),
    NoPromise("noPromise"),
    Unknown("unknown");

    val mayKeepCopy: Boolean get() = this == Flagged || this == NoPromise
    val needsAcceptance: Boolean get() = this == Flagged || this == NoPromise

    companion object {
        fun of(raw: String?): OpenRouterRetention = entries.firstOrNull { it.wire == raw } ?: Unknown
    }
}

internal object OpenRouterRetentionSerializer : KSerializer<OpenRouterRetention> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("OpenRouterRetention", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: OpenRouterRetention) = encoder.encodeString(value.wire)
    override fun deserialize(decoder: Decoder): OpenRouterRetention = OpenRouterRetention.of(runCatching { decoder.decodeString() }.getOrNull())
}

/** One eligible model in OpenRouter's live catalog, ready for the model picker. */
@Serializable data class OpenRouterCatalogModel(
    val contextLength: Int,
    val hostCount: Int,
    val hosts: List<String> = emptyList(),
    val id: String,
    val inputPerM: Double,
    val isRecommended: Boolean = false,
    val maker: String,
    val name: String,
    val outputPerM: Double,
    val priceMultiple: Double? = null,
    val tier: String = "unrated",
    val retention: OpenRouterRetention = OpenRouterRetention.Unknown,
    val isAccepted: Boolean = false,
)

/** An OpenRouter use paused because its model may now keep a copy or couldn't be checked. */
@Serializable data class OpenRouterPause(
    val use: String,
    val model: String,
    val name: String,
    val reason: String,
) {
    val isUnchecked: Boolean get() = reason == "unchecked"
    val isRetention: Boolean get() = reason == "retention"
}

/** An app paired with his Life; `agent` when it is an agent's pairing. */
@Serializable data class PairedApp(val client: String, val name: String, val agent: String? = null, val isPhone: Boolean = false)

/** One thing a person sets up once for Life to work whole (`setupSteps`): at the computer, on the phone or by Life. */
@Serializable data class ListedSetupStep(
    val id: String,
    val label: String,
    /** What he gets. */
    val gain: String,
    val state: State = State.Unknown,
    /** False when Life can't do without this step. */
    val isSkippable: Boolean = true,
    /** Its step at the computer. */
    val macStep: String? = null,
    /** Why a backup step is broken or needed, when Life knows (`BackupProblem`). */
    val problem: String? = null,
    /** Why it is needed or broken, when Life knows. */
    val reason: String? = null,
) {
    /** `Waiting`: opened at the computer. `Broken`: it worked before. */
    @Serializable enum class State {
        @SerialName("broken") Broken,
        @SerialName("done") Done,
        @SerialName("needed") Needed,
        @SerialName("skipped") Skipped,
        @SerialName("unknown") Unknown,
        @SerialName("waiting") Waiting,
        @SerialName("working") Working,
    }

    /** Where it is done; null for one this app doesn't know or Android doesn't have. */
    val landing: Landing?
        get() = if (macStep != null) Landing.ComputerStep(macStep) else when (id) {
            "full_disk_access" -> Landing.ComputerStep("permission:full_disk_access")
            "ai", "power", "reach", "backup", "agents", "google", "transcription", "computer_screen" -> Landing.ComputerStep(id)
            "how_far_back" -> Landing.Page(SettingsPath.Value("backfillFrom"))
            "notifications" -> Landing.Page(SettingsPath.Phone(PhonePage.Permissions))
            "pendant" -> Landing.Pendant
            "owner_voice" -> Landing.Page(SettingsPath.OwnerVoice)
            "messaging" -> Landing.Page(SettingsPath.MessagingNetworks)
            else -> null
        }

    /** Where "I don't need this" stands: the place that solves the step. Null when Life can't do without it. */
    val skipPlace: Landing?
        get() {
            if (!isSkippable) return null
            return if (id == "interview") Landing.Page(SettingsPath.ComputerSetup) else landing
        }

    /** Still to do, its window open on the computer or not. */
    fun isLeft(phone: Map<String, Boolean>): Boolean =
        state == State.Needed || state == State.Waiting || (state == State.Unknown && phone[id] == false)

    companion object {
        /** The steps only a phone can tell of. */
        val phones = setOf("health", "notifications", "location", "interview")

        /** The steps he can say no to at `place`, now. */
        fun skippable(place: Landing, view: SettingsView?, phone: Map<String, Boolean>): List<ListedSetupStep> =
            view?.setupSteps.orEmpty().filter { it.skipPlace == place && it.isLeft(phone) }
    }
}

/** One installed plugin from `read_settings.plugins`. */
@Serializable data class SettingsPlugin(
    val id: String,
    val name: String,
    val description: String? = null,
    val appearance: IntegrationAppearance? = null,
    val capabilities: List<String>? = null,
    val error: String? = null,
    val isEnabled: Boolean = false,
    val isPendingApproval: Boolean = false,
    val missingSecrets: List<String>? = null,
    val needsApproval: Boolean? = null,
    val reads: List<String>? = null,
    val talksTo: List<String>? = null,
)

/** One voice he can talk with, in `read_settings.liveVoice`: whether its key is on his computer, never the key. */
@Serializable data class LiveVoiceProvider(
    val id: String,
    val name: String,
    /** Who hears him and bills his key. */
    val company: String,
    @Serializable(with = IntegrationAppearance.AccentSerializer::class)
    val accent: IntegrationAppearance.Accent? = null,
    val hasKey: Boolean,
    val isOn: Boolean,
    /** Where he makes a key. */
    val keyPage: String,
) {
    /** The key of one of its settings (`liveVoice.<id>.<field>`). */
    fun settingKey(field: String): String = "liveVoice.$id.$field"
}

/** A sign-in, key or permission only his computer takes. */
@Serializable data class MacStep(
    val id: String,
    val label: String,
    val caption: String? = null,
    val section: String,
    val status: Status = Status.Unknown,
    val canOpen: Boolean,
) {
    @Serializable enum class Status {
        @SerialName("done") Done,
        @SerialName("needed") Needed,
        @SerialName("waiting") Waiting,
        @SerialName("broken") Broken,
        @SerialName("unknown") Unknown,
    }

    /** Not set up, or stopped working. */
    val needsHim: Boolean get() = status == Status.Needed || status == Status.Broken

    companion object {
        /** "2 steps left", in a row's second line; null when one isn't known. */
        fun summary(steps: List<MacStep>): String? {
            if (steps.isEmpty() || steps.any { it.status == Status.Unknown }) return null
            return when (val left = steps.count { it.status != Status.Done }) {
                0 -> "Done"
                1 -> "1 step left"
                else -> "$left steps left"
            }
        }
    }
}
