package com.ericedouard.life.settings

import com.ericedouard.life.search.GlobalSearch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.agents.AISelection

/** How a setting is drawn, decided by Life from its definition, so a new setting needs no app release. */
@Serializable data class SettingControl(
    val kind: Kind = Kind.Unknown,
    val min: Double? = null,
    val max: Double? = null,
    /** `Multi`: some of these, in this order. */
    val options: List<String> = emptyList(),
    /** `Page`: the shape of its value; null when Life gives none. */
    val editor: SettingEditor? = null,
) {
    @Serializable enum class Kind {
        @SerialName("pills") Pills,
        @SerialName("switch") Switch,
        /** Whole numbers, within bounds. */
        @SerialName("stepper") Stepper,
        /** Any number, typed, within bounds. */
        @SerialName("number") Number,
        @SerialName("text") Text,
        @SerialName("date") Date,
        /** Free values, added and removed one by one. */
        @SerialName("list") List,
        @SerialName("multi") Multi,
        /** A value with parts, on its own page. */
        @SerialName("page") Page,
        /** A live voice choice from `GET /live-voice/voices` with sample playback. */
        @SerialName("voice") Voice,
        @SerialName("unknown") Unknown,
    }
}

/** The shape Life derives from a setting's validator: what an editor draws, field by field, over one draft. */
@Serializable data class SettingEditor(
    val kind: Kind = Kind.Unknown,
    val fields: List<Field> = emptyList(),
    /** `Map`, `List`: what each item is. */
    val items: SettingEditor? = null,
    /** `Map`: the only names it takes; null: any. */
    val keys: List<String>? = null,
    val choices: List<String> = emptyList(),
    /** `Union`: the value is one of these. */
    val variants: List<SettingEditor> = emptyList(),
) {
    @Serializable enum class Kind {
        @SerialName("text") Text,
        @SerialName("number") Number,
        @SerialName("boolean") Boolean,
        @SerialName("choice") Choice,
        @SerialName("object") Object,
        @SerialName("map") Map,
        @SerialName("list") List,
        @SerialName("union") Union,
        @SerialName("unknown") Unknown,
    }

    @Serializable data class Field(val key: String, val label: String, val required: Boolean, val editor: SettingEditor)

    /** What a new value of this shape starts as. */
    val emptyValue: JsonElement
        get() = when (kind) {
            Kind.Object -> JsonObject(fields.filter { it.required }.associate { it.key to it.editor.emptyValue })
            Kind.Map -> JsonObject(emptyMap())
            Kind.List -> JsonArray(emptyList())
            Kind.Boolean -> JsonPrimitive(false)
            Kind.Number -> JsonPrimitive(0)
            Kind.Choice -> JsonPrimitive(choices.firstOrNull().orEmpty())
            Kind.Union -> variants.firstOrNull()?.emptyValue ?: JsonNull
            Kind.Text, Kind.Unknown -> JsonPrimitive("")
        }

    /** A field that only tells one variant from another: never drawn. */
    val isLiteralChoice: Boolean get() = kind == Kind.Choice && choices.size == 1

    /** What a union's picker calls this variant. */
    val variantLabel: String
        get() = fields.firstOrNull { it.editor.isLiteralChoice }?.editor?.choices?.first()?.replaceFirstChar(Char::uppercase)
            ?: wordsOf(emptyValue).orEmpty()

    fun acceptsVariant(value: JsonElement): Boolean = kind == Kind.Object && value is JsonObject && fields.all { field ->
        val text = value[field.key]?.text
        field.editor.kind != Kind.Choice || text == null || text in field.editor.choices
    }
}

/** One setting as `read_settings` gives it: its words, how it is drawn, its value now and its default. */
@Serializable data class Setting(
    val key: String,
    /** Life's own name for it; `label` is the one shown. */
    @SerialName("label") internal val given: String,
    val caption: String? = null,
    val section: String,
    @SerialName("choices") private val givenChoices: List<Choice>? = null,
    val control: SettingControl = SettingControl(),
    /** What it needs to matter here, as `pendant`. */
    val needs: String? = null,
    val default: JsonElement = JsonNull,
    val value: JsonElement = JsonNull,
    val isChanged: Boolean,
    /** How a change gets through: `confirm` only after "Are you sure?", `disable` confirmed when turning the service
     * off, `leaves` confirmed when it widens what leaves the computer, `typed` and `developer` Life's own checks. */
    val rules: List<String> = emptyList(),
    val info: Info? = null,
    /** Null: the bare number. */
    val unit: NumberUnit? = null,
    /** Its default is read live (a provider Life picks): the reset of a set one asks first. */
    val hasLiveDefault: Boolean = false,
    @SerialName("isUnavailable") private val saidUnavailable: Boolean? = null,
    /** The pairing it was read from: a tap on it goes to that Life or nowhere. */
    @Transient internal val readFrom: String = "",
    /** Every sound a notification can play, on `phone.notificationSounds` alone. */
    val sounds: List<Sound> = emptyList(),
    /** Only on a read of `todoList` or `appointmentsCalendar` alone, from a computer that checks it. */
    val destinationAccess: DestinationAccess? = null,
    /** The time zone its timed alarms ring in, on `todoList` alone when its app has them. */
    val reminderZone: String? = null,
) {
    /** What its "i" says. */
    @Serializable data class Info(
        val title: String, val what: String, val effect: String, val default: String, val note: String? = null,
    )

    @Serializable data class Choice(val label: String, val value: JsonElement = JsonNull, val agent: AgentOption? = null)

    @Serializable data class Sound(val id: String, val name: String)

    @Serializable data class AgentOption(
        val account: String,
        val instanceId: String,
        val model: String,
        val modelId: String,
        val effort: String? = null,
        val openRouterModel: String? = null,
        val retention: OpenRouterRetention = OpenRouterRetention.Unknown,
        val isAccepted: Boolean = false,
    ) {
        /** The model alone: `model` may carry its list price after a dot. */
        val modelName: String get() = model.substringBefore(" · ")
    }

    /** A number's word ("days", "$"), before the number when `isBefore`. */
    @Serializable data class NumberUnit(val word: String, val isBefore: Boolean) {
        fun words(number: String) = if (isBefore) word + number else if (word == "%") number + word else "$number $word"
    }

    /** What a change he is asked about does. */
    sealed interface Destructive {
        data object Reset : Destructive
        data class Remove(val what: String) : Destructive
        data object TurnOff : Destructive
        data object RemoveCap : Destructive
    }

    @Transient val label: String = SettingNames.all[key]?.name ?: given
    @Transient val choices: List<Choice>? = givenChoices?.map { it.copy(label = SettingNames.choices[key]?.get(it.label) ?: it.label) }

    /** Said under its control while this app does nothing with it, in place of what Life says it does. */
    val notYet: String? get() = SettingNames.NOT_YET.takeIf { key in SettingNames.notOnAndroid }

    /** What Life says it does; null while this app doesn't do it. */
    val about: Info? get() = info.takeIf { notYet == null }

    /** This computer can't have it, or Life couldn't read it: said, never guessed as off. */
    @Transient val isUnavailable: Boolean = saidUnavailable ?: (value == JsonNull && !isChanged && default != JsonNull)

    /** Specifically true when `read_settings` marked it unavailable because the voice server did not answer. */
    @Transient val isVoiceUnavailable: Boolean = saidUnavailable == true

    /** Whether this read shows `sent` kept; `JsonNull` was a reset. */
    fun hasKept(sent: JsonElement): Boolean = if (sent == JsonNull) !isChanged else value == sent

    /** What leaving it empty means, in words. */
    val unsetWords: String get() = SettingNames.unset[key] ?: NOT_SET

    /** `shown` (`SettingsModel.shown`) named as a person reads it, for a line under its name; null when that isn't known. */
    fun now(shown: JsonElement?): String? {
        if (shown == null || !isKnown(shown)) return null
        AISelection.of(shown)?.let { return it.words(choices.orEmpty()) }
        // A sound is stored by its id, which says nothing to him.
        if (key == SettingsMap.NOTIFICATION_SOUNDS) {
            val names = shown.parts.values.mapNotNull { it.text }.map { id ->
                if (id == SoundPlace.SYSTEM_DEFAULT) SoundPlace.DEFAULT_NAME else sounds.firstOrNull { it.id == id }?.name ?: SoundPlace.UNKNOWN_NAME
            }
            return names.distinct().sorted().joinToString(", ").ifEmpty { unsetWords }
        }
        // A map's keys and parts say nothing to him: how many it holds does.
        if (control.editor?.kind == SettingEditor.Kind.Map && shown.parts.isNotEmpty()) return "${shown.parts.size} set"
        return nameOf(shown) ?: words(shown) ?: unsetWords
    }

    /** False for the value Life gives a setting it couldn't read: only what he picked since is known. */
    fun isKnown(shown: JsonElement): Boolean = !isUnavailable || shown != value

    /** A calendar, a to-do app or the payment apps by name: their stored parts would say nothing to him. */
    private fun nameOf(held: JsonElement): String? = when (held) {
        is JsonObject -> held["calendar"]?.text ?: held["backend"]?.text?.replaceFirstChar(Char::uppercase)
        is JsonArray -> if (key == SettingsMap.CUSTOM_WORDS) when (held.size) {
            0 -> "None yet"
            1 -> "1 word"
            else -> "${held.size} words"
        } else held.mapNotNull { item ->
            val currency = item.parts["currency"]?.text
            item.parts["app"]?.parts?.get("name")?.text?.takeIf { currency != null }?.let { "$it for $currency" }
        }.joinToString(", ").ifEmpty { null }
        else -> null
    }

    /** A value in words: a choice's label, a number with its unit, on or off, a list's items. Null when not set. */
    fun words(value: JsonElement): String? {
        choices?.firstOrNull { it.value == value }?.let { return it.label }
        if (value is JsonArray && choices != null && value.isNotEmpty()) return value.mapNotNull(::words).joinToString(", ")
        val words = wordsOf(value) ?: return null
        return if (value.amount != null && unit != null) unit.words(words) else words
    }

    val defaultWords: String get() = words(default) ?: NOT_SET

    /** Whether its default is worth offering, with `shown` on its row. */
    fun differs(shown: JsonElement): Boolean = !isUnavailable && if (shown == value) isChanged else shown != default

    /** Named choices of a structured value, drawn instead of its raw editor. */
    val menuChoices: List<Choice>?
        get() = choices?.takeIf { all ->
            all.isNotEmpty() && (control.kind == SettingControl.Kind.Page ||
                control.kind == SettingControl.Kind.Pills && all.any { it.value is JsonObject })
        }

    /** Changed with one tap in place; anything else has its own page. */
    val changesInOneTap: Boolean
        get() = menuChoices != null || control.kind in
            setOf(SettingControl.Kind.Pills, SettingControl.Kind.Switch, SettingControl.Kind.Stepper)

    /** The numbers its control takes; null when it takes none. */
    val numbers: ClosedFloatingPointRange<Double>?
        get() = when (control.kind) {
            SettingControl.Kind.Stepper -> (control.min ?: 0.0)..(control.max ?: 999.0)
            SettingControl.Kind.Number -> (control.min ?: 0.0)..(control.max ?: 1_000_000.0)
            else -> null
        }?.takeIf { !it.isEmpty() }

    /** What he typed as the value to send. Words that aren't a number go as typed, for Life to refuse with its reason;
     * only empty is a reset. */
    fun typed(words: String): JsonElement {
        val typed = words.trim()
        val number = typed.takeIf { control.kind == SettingControl.Kind.Number }
            ?.toBigDecimalOrNull()?.toDouble()?.takeIf(Double::isFinite)
        return if (typed.isEmpty()) JsonNull else number?.let(::settingNumber) ?: JsonPrimitive(typed)
    }

    /** `held` with `option` of a `Multi` on or off, in Life's own order whatever order he picks them in. */
    fun withOption(held: JsonElement, option: String, isOn: Boolean): JsonElement =
        JsonArray(control.options.map(::JsonPrimitive).filter { if (it.content == option) isOn else it in held.items })

    /** Whether changing it to `next` (`JsonNull`: its reset) needs his "Are you sure?" first: any destructive change;
     * `confirm`; or `leaves` when it widens what leaves the computer (anything but off or a narrower list, a reset read
     * as its default), or resets a set one whose default is live. */
    fun needsConfirm(next: JsonElement): Boolean {
        if (destructiveChange(next) != null || "confirm" in rules) return true
        if ("leaves" !in rules) return false
        if (next == JsonNull && hasLiveDefault && value != JsonNull) return true
        val after = if (next == JsonNull) default else next
        return when {
            after == JsonNull || after == JsonPrimitive(false) -> false
            after is JsonArray -> after.any { it !in value.items }
            else -> after != value
        }
    }

    fun destructiveChange(next: JsonElement): Destructive? {
        val after = if (next == JsonNull) default else next
        if (after == value) return null
        val hasValue = wordsOf(value) != null
        if ("disable" in rules) {
            if (value.amount != null && after == JsonNull) return Destructive.RemoveCap
            if (hasValue && !isOff(value) && (after == JsonNull || isOff(after))) return Destructive.TurnOff
        }
        val kind = control.kind
        if (next == JsonNull && hasValue && kind in RESET_ASKS) return Destructive.Reset
        if (kind == SettingControl.Kind.Page) {
            val lost = lostValues(value, next)
            if (lost.isNotEmpty()) {
                return if (wordsOf(next) == null) Destructive.Reset else Destructive.Remove(lost.joinToString(", "))
            }
        }
        if (kind == SettingControl.Kind.List && next is JsonArray) {
            val removed = value.items.filter { it !in next }
            if (removed.isNotEmpty()) {
                return Destructive.Remove(removed.mapNotNull(::words).joinToString(", ").ifEmpty { label })
            }
        }
        val isCleared = next == JsonPrimitive("") && hasValue
        return Destructive.Reset.takeIf { isCleared && (kind == SettingControl.Kind.Text || kind == SettingControl.Kind.Date) }
    }

    /** Whether it matches what he searched: its names, old ones too, its caption or "i". */
    fun matches(search: String): Boolean {
        val tokens = GlobalSearch.tokens(search)
        return (listOf(given, label, caption, info?.what) + SettingNames.all[key]?.also.orEmpty())
            .any { it != null && GlobalSearch.matches(it, tokens) }
    }

    companion object {
        const val NOT_SET = "Not set"
        /** On a setting's own page; a row says nothing until it is known. */
        const val CANT_TELL = "Life can’t say what this is now."
        /** `read_settings` sets `isUnavailable` specifically when a voice setting couldn't be read from the voice server. */
        const val VOICE_UNAVAILABLE = "The voice server didn’t answer."

        private val RESET_ASKS = setOf(
            SettingControl.Kind.Page, SettingControl.Kind.List, SettingControl.Kind.Multi, SettingControl.Kind.Text,
            SettingControl.Kind.Date,
        )

        private fun isOff(value: JsonElement) = value == JsonPrimitive(false) || value == JsonPrimitive("off")

        /** Page editors change values in place; only missing keys and shorter lists lose something. */
        private fun lostValues(before: JsonElement, after: JsonElement): List<String> = when {
            before is JsonObject && after is JsonObject -> before.keys.sorted().flatMap { key ->
                val next = after[key] ?: return@flatMap listOf(key)
                lostValues(before.getValue(key), next).map { "$key.$it" }
            }
            before is JsonArray && after is JsonArray -> {
                // Unchanged entries are matched first, so a new order never looks like a removal.
                val remaining = after.toMutableList()
                val changed = before.filter { !remaining.remove(it) }
                changed.takeLast((before.size - after.size).coerceAtLeast(0)).mapNotNull(::wordsOf) +
                    changed.zip(remaining).flatMap { (old, new) -> lostValues(old, new) }
            }
            else -> emptyList()
        }
    }
}
