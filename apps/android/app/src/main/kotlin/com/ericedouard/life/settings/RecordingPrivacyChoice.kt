package com.ericedouard.life.settings

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** Whose voices the pendant keeps (`voice.keptVoices`). */
enum class KeptVoices(val wire: String, val label: String) {
    Everyone("everyone", "Everyone"),
    MyConversations("my_conversations", "My conversations");

    companion object {
        fun of(value: JsonElement?): KeptVoices? = of(value?.text)
        fun of(wire: String?): KeptVoices? = entries.firstOrNull { it.wire == wire }
    }
}

/** Whether audio stays beside the words (`voice.keptAudio`). */
enum class KeptAudio(val wire: String, val label: String, val rowLabel: String) {
    AudioAndWords("audio_and_words", "Audio and words", "audio and words"),
    Words("words", "Words only", "words only");

    companion object {
        fun of(value: JsonElement?): KeptAudio? = of(value?.text)
        fun of(wire: String?): KeptAudio? = entries.firstOrNull { it.wire == wire }
    }
}

/** Combined Recording privacy choice and its exact copy and strictness rules (`docs/design/2026-12-28-recording-privacy/build.md`). */
data class RecordingPrivacyChoice(
    val voices: KeptVoices,
    val audio: KeptAudio,
) {
    val rowSummary: String get() = "${voices.label}, ${audio.rowLabel}"

    val voicesLine: String
        get() = when (voices) {
            KeptVoices.Everyone -> "Everything the pendant hears."
            KeptVoices.MyConversations -> "Any conversation you take part in."
        }

    val audioLine: String
        get() = when (audio) {
            KeptAudio.AudioAndWords -> "Audio stays, so you can listen again."
            KeptAudio.Words -> "Audio is deleted once the words are clear. You can’t listen again."
        }

    val summaryLine: String get() = "$voicesLine $audioLine"

    val onboardingAudioLine: String
        get() = when (audio) {
            KeptAudio.AudioAndWords -> "Listen again anytime"
            KeptAudio.Words -> "Deleted once the words are clear"
        }

    /** True when either axis keeps less than `saved` (staged behind "Use this setting", empties playback cache on save). */
    fun keepsLessThan(saved: RecordingPrivacyChoice): Boolean =
        (voices == KeptVoices.MyConversations && saved.voices == KeptVoices.Everyone) ||
            (audio == KeptAudio.Words && saved.audio == KeptAudio.AudioAndWords)

    val isEverythingKept: Boolean get() = voices == KeptVoices.Everyone && audio == KeptAudio.AudioAndWords

    /** Builds the `change_setting` map: only changed keys when `saved` is given, or both keys when `saved == null` (onboarding). */
    fun changesFrom(saved: RecordingPrivacyChoice?): Map<String, JsonElement> = buildMap {
        if (saved == null || voices != saved.voices) put(SettingsMap.KEPT_VOICES, JsonPrimitive(voices.wire))
        if (saved == null || audio != saved.audio) put(SettingsMap.KEPT_AUDIO, JsonPrimitive(audio.wire))
    }

    companion object {
        val EVERYTHING_KEPT = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.AudioAndWords)
        val ONBOARDING_DEFAULT = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.AudioAndWords)
    }
}

/** Current Recording privacy choice from `view`; null while either setting is missing, unavailable, or unknown. */
internal fun currentRecordingPrivacy(
    view: SettingsView?,
    shown: (Setting) -> JsonElement?,
): RecordingPrivacyChoice? {
    val voicesSetting = view?.setting(SettingsMap.KEPT_VOICES) ?: return null
    val audioSetting = view.setting(SettingsMap.KEPT_AUDIO) ?: return null
    val shownVoices = shown(voicesSetting)?.takeIf(voicesSetting::isKnown) ?: return null
    val shownAudio = shown(audioSetting)?.takeIf(audioSetting::isKnown) ?: return null
    val voices = KeptVoices.of(shownVoices) ?: return null
    val audio = KeptAudio.of(shownAudio) ?: return null
    return RecordingPrivacyChoice(voices, audio)
}

/** Second line of Settings › Pendant › Recording privacy: `"Unknown"` while either setting is `isUnavailable` or unread. */
internal fun recordingPrivacyRowDetail(
    view: SettingsView,
    shown: (Setting) -> JsonElement?,
): String {
    val choice = currentRecordingPrivacy(view, shown) ?: return "Unknown"
    return choice.rowSummary
}

/** True only when `voice.keptVoices` is known and set to `"my_conversations"`. Never triggers `/new-voices` in unchanged mode. */
internal fun isMyConversationsChosen(
    view: SettingsView?,
    shown: (Setting) -> JsonElement?,
): Boolean {
    val setting = view?.setting(SettingsMap.KEPT_VOICES) ?: return false
    val value = shown(setting)?.takeIf(setting::isKnown) ?: return false
    return KeptVoices.of(value) == KeptVoices.MyConversations
}

/** True when either Recording privacy setting differs from its default (`everyone`, `audio_and_words`). */
internal fun hasCustomRecordingPrivacy(view: SettingsView?): Boolean {
    val voices = view?.setting(SettingsMap.KEPT_VOICES)
    val audio = view?.setting(SettingsMap.KEPT_AUDIO)
    if (voices == null || audio == null) return false
    if (voices.isUnavailable || audio.isUnavailable) return false
    return voices.isChanged || audio.isChanged ||
        KeptVoices.of(voices.value) != KeptVoices.Everyone ||
        KeptAudio.of(audio.value) != KeptAudio.AudioAndWords
}

/**
 * Interactive example shared by Settings › Pendant › Recording privacy and Onboarding (`index.html`).
 * Two conversations: "Lunch with Nadia" (You, Nadia, Someone) and "People talking near you" (Someone).
 * Under "My conversations" the second one goes and says "Deleted". Under "Words only" the sound waves go.
 */
@Composable
internal fun RecordingPrivacyExample(
    voices: KeptVoices,
    audio: KeptAudio,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val keepOther = voices == KeptVoices.Everyone
    val keepAudio = audio == KeptAudio.AudioAndWords
    val reducedMotion = isReducedMotion
    val spoken = buildString {
        append("Example. Lunch with Nadia is kept")
        if (!keepAudio) append(" as words only")
        append(". People talking near you is ")
        append(if (keepOther) "kept" else "deleted")
        append(".")
    }
    Column(
        modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = spoken },
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(brand.card)
                .padding(horizontal = 15.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BasicText("Lunch with Nadia", style = small(brand.muted))
            ExampleLine("You", "Shall we eat outside?", isStranger = false, showWave = keepAudio, seed = 1)
            ExampleLine("Nadia", "I’ll bring the bread.", isStranger = false, showWave = keepAudio, seed = 2)
            ExampleLine("Someone", "Table for four?", isStranger = true, showWave = keepAudio, seed = 4)
        }
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(brand.card)
                .padding(horizontal = 15.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BasicText("People talking near you", style = small(brand.muted))
            AnimatedVisibility(
                visible = keepOther,
                enter = if (reducedMotion) fadeIn(snap()) else fadeIn(tween(350)) + expandVertically(tween(400)),
                exit = if (reducedMotion) fadeOut(snap()) else fadeOut(tween(300)) + shrinkVertically(tween(400)),
            ) {
                ExampleLine("Someone", "Is this seat taken?", isStranger = true, showWave = keepAudio, seed = 5)
            }
            AnimatedVisibility(
                visible = !keepOther,
                enter = if (reducedMotion) fadeIn(snap()) else fadeIn(tween(350)),
                exit = if (reducedMotion) fadeOut(snap()) else fadeOut(tween(250)),
            ) {
                BasicText("Deleted", style = small(brand.muted))
            }
        }
    }
}

@Composable
private fun ExampleLine(
    speaker: String,
    words: String,
    isStranger: Boolean,
    showWave: Boolean,
    seed: Int,
) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            BasicText(
                speaker,
                style = small(if (isStranger) brand.muted else brand.ink).copy(
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
            )
            BasicText(words, style = body(brand.ink).copy(fontSize = 15.sp, lineHeight = 20.sp))
        }
        ExampleWave(seed = seed, isLit = showWave)
    }
}

@Composable
private fun ExampleWave(seed: Int, isLit: Boolean) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    val base = remember { listOf(8, 18, 26, 13, 22, 10, 16, 7) }
    val barAlpha by animateFloatAsState(
        targetValue = if (isLit) 1f else 0.22f,
        animationSpec = if (reducedMotion) snap() else tween(380),
        label = "waveAlpha",
    )
    Row(
        Modifier.width(56.dp).height(26.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        base.forEachIndexed { index, raw ->
            val targetDp = if (isLit) maxOf(5, (raw * (seed + (index % 3) + 3)) % 27).dp else 3.dp
            val height by animateDpAsState(
                targetValue = targetDp,
                animationSpec = if (reducedMotion) snap() else tween(380),
                label = "waveBar$index",
            )
            Box(
                Modifier
                    .width(3.dp)
                    .height(height)
                    .alpha(barAlpha)
                    .clip(RoundedCornerShape(2.dp))
                    .background(brand.ink),
            )
        }
    }
}
