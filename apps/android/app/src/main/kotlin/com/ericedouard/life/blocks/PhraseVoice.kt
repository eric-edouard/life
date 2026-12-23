package com.ericedouard.life.blocks

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import java.util.Locale

/** Says a phrase with a voice that is on the phone: one that works over the network would send his words to its maker. */
class PhraseVoice(private val context: Context) : AutoCloseable {
    private var speech: TextToSpeech? = null
    private var isReady = false

    /** What to say once the phone's speech is ready: the last thing he asked for. */
    private var waiting: (() -> Unit)? = null

    fun say(text: String, language: String, hasNoVoice: () -> Unit) {
        waiting = {
            val voice = voiceFor(language, speech?.voices.orEmpty().filterNotNull().map { it.asChoice() })
            val chosen = speech?.voices?.firstOrNull { it?.name == voice?.name }
            // Set, or it would speak with the voice of before.
            if (chosen == null || speech?.setVoice(chosen) != TextToSpeech.SUCCESS ||
                speech?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "phrase") != TextToSpeech.SUCCESS
            ) hasNoVoice()
        }
        if (isReady) return run()
        if (speech != null) return
        var hasFailed = false
        val made = TextToSpeech(context) { status ->
            isReady = status == TextToSpeech.SUCCESS
            if (isReady) {
                speech?.setAudioAttributes(
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(),
                )
                run()
            } else {
                // The next tap tries again.
                hasFailed = true
                close()
                hasNoVoice()
            }
        }
        // A phone with no speech engine says so before it is even made.
        speech = made.takeUnless { hasFailed }
    }

    private fun run() {
        waiting?.invoke()
        waiting = null
    }

    override fun close() {
        waiting = null
        isReady = false
        speech?.shutdown()
        speech = null
    }

    private fun Voice.asChoice() = VoiceChoice(name, locale, isNetworkConnectionRequired || TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED in features.orEmpty(), quality)
}

/** `isAway`: it works over the network, or is not on the phone yet. */
data class VoiceChoice(val name: String, val locale: Locale, val isAway: Boolean, val quality: Int)

/** The best voice on the phone for `language`, its country's own first; null when there is none. */
fun voiceFor(language: String, voices: List<VoiceChoice>): VoiceChoice? {
    val wanted = Locale.forLanguageTag(language)
    return voices.filter { !it.isAway && it.locale.toLanguage() == wanted.toLanguage() }
        .maxWithOrNull(compareBy({ it.locale.toCountry() == wanted.toCountry() }, { it.quality }))
}

/** An engine may name a language by three letters (`eng`, `USA`). */
private fun Locale.toLanguage() = runCatching { isO3Language }.getOrDefault(language)
private fun Locale.toCountry() = runCatching { isO3Country }.getOrDefault(country)
