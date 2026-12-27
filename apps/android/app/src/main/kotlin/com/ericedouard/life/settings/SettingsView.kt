package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import com.ericedouard.life.settings.ai.AiOverview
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
    /** Screen lock and still capability on his computer (macOS and Windows). */
    val hostScreen: HostScreen? = null,
    /** Null on a Windows computer. */
    val hostUnlock: HostUnlock? = null,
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
    /** When this read landed on the phone (used to clear `unsure` account acts after a fresh refresh). */
    val readAt: Instant? = null,
) {
    @Serializable data class Section(val id: String, val title: String)

    /** Canonical hardware shape (`laptop` or `mini`) and whether a display is attached (`false` = headless). */
    @Serializable data class HostComputer(val shape: String, val hasScreen: Boolean? = null)

    /** What never sleep is doing on his computer now: `needsGrant` waits for the computer's own password step. */
    @Serializable data class HostPower(val state: String, val battery: Int? = null, val isHeld: Boolean = false)

    @Serializable data class HostScreen(val isLocked: Boolean? = null, val givesStills: Boolean = false)

    @Serializable data class HostUnlock(val isLocked: Boolean? = null)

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
    /** Said wherever all is said to be well, or a list to be whole. */
    val unreadLine: String?
        get() = when (unread) {
            0 -> null
            1 -> "1 part of Settings couldn’t be read"
            else -> "$unread parts of Settings couldn’t be read"
        }

    fun macStep(id: String): MacStep? = macSteps.firstOrNull { it.id == id }
    fun setupStep(id: String): ListedSetupStep? = setupSteps?.firstOrNull { it.id == id }
    /** The setup step the computer's own step `id` finishes. */
    fun setupStepAt(id: String): ListedSetupStep? = setupSteps?.firstOrNull { it.landing == Landing.ComputerStep(id) }
    /** It worked and stopped: its page never says it is on, whatever the computer's step says. */
    fun isStopped(id: String): Boolean = setupStepAt(id)?.state == ListedSetupStep.State.Broken

    /** The steps the computer should know and doesn't; the phone answers for its own. */
    val unreadSteps: List<ListedSetupStep>? get() = setupSteps?.filter { it.state == ListedSetupStep.State.Unknown && it.landing != null && it.id !in ListedSetupStep.phones }

    /** The settings this phone lists: a pendant's only with one, and none of `NOT_LISTED`. */
    val listed: List<Setting>
        get() {
            val hasPendant = setting(PhoneSettings.NO_PENDANT)?.value?.isOn != true
            return settings.filter { it.key !in NOT_LISTED && (it.needs != "pendant" || hasPendant) }
        }

    /** What `step` is now, in a word; null when that isn't known. */
    fun word(step: MacStep): String? = when (step.status) {
        MacStep.Status.Waiting -> "Waiting for your computer"
        MacStep.Status.Done -> stepWords["done"]
        MacStep.Status.Needed -> stepWords["needed"]
        MacStep.Status.Broken -> stepWords["broken"]
        MacStep.Status.Unknown -> null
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
            val profile = part("profile")?.let { reading { LifeAPI.json.decodeFromJsonElement<Profile>(it) } }
            val setupSteps = part("setupSteps")?.let { steps -> reading { steps.jsonArray } }
                ?.mapNotNull { reading { LifeAPI.json.decodeFromJsonElement<ListedSetupStep>(it) } }
            val hostComputer = part("hostComputer")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostComputer>(it) } }
            val hostPower = part("hostPower")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostPower>(it) } }
            val hostScreen = part("hostScreen")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostScreen>(it) } }
            val hostUnlock = part("hostUnlock")?.let { reading { LifeAPI.json.decodeFromJsonElement<HostUnlock>(it) } }
            val hiddenInLife = part("hiddenInLife")?.let { reading { LifeAPI.json.decodeFromJsonElement<HiddenInLife>(it) } }
            val stepWords = part("macStepWords")?.parts?.get("statuses")?.parts.orEmpty()
                .mapNotNull { (status, word) -> word.text?.let { status to it } }.toMap()
            return SettingsView(
                answer["version"]?.text, sections, settings, macSteps, automation, stepWords, part("connectorAddress")?.text,
                hostComputer, hostPower, aiOverview, openRouterModels, hostScreen, hostUnlock, unread, pairedApps, readFrom, setupSteps, profile, hiddenInLife,
            )
        }

        /** How chats are grouped is picked in the chat list. Siri is the iPhone's. `phone.noPendant` is replaced by
         * Add a pendant / Pair a pendant / I don't use one. */
        private val NOT_LISTED = setOf(PhoneSettings.MESSAGING_ROWS, "phone.siri", PhoneSettings.NO_PENDANT)
    }
}

/** One zero-retention model in OpenRouter's live catalog, ready for the model picker. */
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
)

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
