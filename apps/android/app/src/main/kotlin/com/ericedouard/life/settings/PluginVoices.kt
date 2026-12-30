package com.ericedouard.life.settings

import com.ericedouard.life.livevoice.LiveVoiceVoice
import com.ericedouard.life.livevoice.VoiceGender
import com.ericedouard.life.livevoice.VoicePitch
import java.text.Collator
import java.util.Locale

/** Active filter on the plugin voice picker. `language == null` means "Any language". */
data class VoiceFilter(
    val language: String? = null,
    val gender: VoiceGender? = null,
    val pitch: VoicePitch? = null,
    val place: String? = null,
) {
    val hasActiveChips: Boolean get() = gender != null || pitch != null || place != null

    fun withLanguage(next: String?): VoiceFilter = VoiceFilter(language = next)
    fun toggleGender(value: VoiceGender): VoiceFilter = copy(gender = if (gender == value) null else value)
    fun togglePitch(value: VoicePitch): VoiceFilter = copy(pitch = if (pitch == value) null else value)
    fun togglePlace(value: String): VoiceFilter = copy(place = if (place == value) null else value)
    fun clearChips(): VoiceFilter = copy(gender = null, pitch = null, place = null)
}

/** One entry on the Language picker page. `code == null` is "Any language". */
data class VoiceLanguageOption(
    val code: String?,
    val name: String,
    val subtitle: String? = null,
    val count: Int,
)

/** One filter chip in the horizontal row under the language button. */
sealed interface VoiceChip {
    val label: String
    data class Gender(val value: VoiceGender, override val label: String) : VoiceChip
    data class Pitch(val value: VoicePitch, override val label: String) : VoiceChip
    data class Place(val value: String) : VoiceChip {
        override val label: String get() = value
    }
}

/** Groups BCP 47 tags by primary language (`fr-FR` and `fr-CA` both become `"fr"`). Null/blank means any language. */
fun primaryLanguageOf(bcp47: String?): String? {
    val raw = bcp47?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val lang = Locale.forLanguageTag(raw).language.lowercase(Locale.ROOT)
    return lang.takeIf { it.isNotEmpty() && it != "und" }
}

/** Localized display name of a primary language code using `java.util.Locale`, or `"Any language"` for null. */
fun languageDisplayName(code: String?, displayLocale: Locale = Locale.getDefault()): String {
    if (code == null) return "Any language"
    val raw = Locale.forLanguageTag(code).getDisplayLanguage(displayLocale).trim()
    return raw.replaceFirstChar { it.titlecase(displayLocale) }.ifEmpty { code }
}

/**
 * Builds the ordered language list for the Language page:
 * "Any language" first ("Best if you switch languages"), then the phone's own languages, then the rest by name.
 */
fun buildLanguageOptions(
    voices: List<LiveVoiceVoice>,
    phoneLanguages: List<String>,
    displayLocale: Locale = Locale.getDefault(),
): List<VoiceLanguageOption> {
    if (voices.isEmpty()) return emptyList()
    val counts = LinkedHashMap<String?, Int>()
    for (voice in voices) {
        val key = primaryLanguageOf(voice.language)
        counts[key] = (counts[key] ?: 0) + 1
    }
    val result = mutableListOf<VoiceLanguageOption>()
    val added = mutableSetOf<String?>()

    counts[null]?.let { anyCount ->
        result += VoiceLanguageOption(
            code = null,
            name = "Any language",
            subtitle = "Best if you switch languages",
            count = anyCount,
        )
        added += null
    }

    for (raw in phoneLanguages) {
        val code = primaryLanguageOf(raw) ?: continue
        val count = counts[code] ?: continue
        if (added.add(code)) {
            result += VoiceLanguageOption(
                code = code,
                name = languageDisplayName(code, displayLocale),
                count = count,
            )
        }
    }

    val collator = Collator.getInstance(displayLocale)
    val rest = counts.entries
        .filter { it.key != null && it.key !in added }
        .map { (code, count) ->
            VoiceLanguageOption(
                code = code,
                name = languageDisplayName(code, displayLocale),
                count = count,
            )
        }
        .sortedWith { a, b -> collator.compare(a.name, b.name) }

    result += rest
    return result
}

/** Opens on the chosen voice's language when it has one, otherwise "Any language" (null) or the first available language. */
fun initialLanguageFor(voices: List<LiveVoiceVoice>, selectedVoiceId: String?): String? {
    val selected = selectedVoiceId?.trim()?.takeIf { it.isNotEmpty() }
        ?.let { id -> voices.firstOrNull { it.id == id } }
    if (selected != null) return primaryLanguageOf(selected.language)
    if (voices.any { primaryLanguageOf(it.language) == null }) return null
    return voices.firstNotNullOfOrNull { primaryLanguageOf(it.language) }
}

/** Filters `voices` by the active `filter`. Call inside `remember(voices, filter)` so scrolling does no per-row work. */
fun filterVoices(voices: List<LiveVoiceVoice>, filter: VoiceFilter): List<LiveVoiceVoice> =
    voices.filter { voice ->
        primaryLanguageOf(voice.language) == filter.language &&
            (filter.gender == null || voice.gender == filter.gender) &&
            (filter.pitch == null || voice.pitch == filter.pitch) &&
            (filter.place == null || voice.place?.trim() == filter.place)
    }

/** Chips worth a tap for `language`: each finds some of its voices and leaves some out, so none ever finds nothing. */
fun chipsForLanguage(voices: List<LiveVoiceVoice>, language: String?): List<VoiceChip> {
    val spoken = voices.filter { primaryLanguageOf(it.language) == language }
    fun splits(matches: (LiveVoiceVoice) -> Boolean) = spoken.any(matches) && !spoken.all(matches)
    val base = listOf(
        VoiceChip.Gender(VoiceGender.FEMALE, "Women"),
        VoiceChip.Gender(VoiceGender.MALE, "Men"),
    ).filter { chip -> splits { it.gender == chip.value } } + listOf(
        VoiceChip.Pitch(VoicePitch.LOW, "Low pitch"),
        VoiceChip.Pitch(VoicePitch.MEDIUM, "Medium pitch"),
        VoiceChip.Pitch(VoicePitch.HIGH, "High pitch"),
    ).filter { chip -> splits { it.pitch == chip.value } }
    if (language == null) return base
    val places = spoken.mapNotNull { it.place?.trim()?.takeIf(String::isNotEmpty) }.distinct()
    return if (places.size > 1) base + places.map(VoiceChip::Place) else base
}

/** Secondary line under a voice's name: `"Woman, 53, Montreal"` (whatever is known), or `"Woman, soft, calm and soothing"` for any-language voices. */
fun voiceSubtitle(voice: LiveVoiceVoice): String? {
    val gender = when (voice.gender) {
        VoiceGender.FEMALE -> "Woman"
        VoiceGender.MALE -> "Man"
        VoiceGender.NEUTRAL -> "Neutral"
        null -> null
    }
    if (primaryLanguageOf(voice.language) == null) {
        val detail = voice.detail?.trim()?.takeIf { it.isNotEmpty() }
        return when {
            gender != null && detail != null -> "$gender, ${detail.replaceFirstChar { it.lowercase(Locale.ROOT) }}"
            gender != null -> gender
            else -> detail
        }
    }
    val parts = listOfNotNull(
        gender,
        voice.age?.takeIf { it > 0 }?.toString(),
        voice.place?.trim()?.takeIf { it.isNotEmpty() },
    )
    return if (parts.isNotEmpty()) parts.joinToString(", ") else voice.detail?.trim()?.takeIf { it.isNotEmpty() }
}

fun voiceCountLabel(count: Int): String = if (count == 1) "1 voice" else "$count voices"
