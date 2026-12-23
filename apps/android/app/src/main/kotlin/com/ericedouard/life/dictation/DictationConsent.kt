package com.ericedouard.life.dictation

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeCredentials
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Who hears what he dictates (`phone.dictation`), by Life's names, from the least that leaves the phone to the most. */
@Serializable enum class DictationMode(val value: String, val place: String) {
    @SerialName("phone") Phone("phone", "this phone"),
    @SerialName("host") Computer("host", "your computer"),
    @SerialName("remote") Cloud("remote", "the cloud");

    companion object {
        /** A name this app doesn't know sends no recording anywhere. */
        fun of(value: String?): DictationMode = entries.firstOrNull { it.value == value } ?: Phone
    }
}

/** The one computer a yes is for: both halves of the pairing, each by what no other pairing shares. */
@Serializable data class DictationPairing(val life: String, val voice: String) {
    companion object {
        fun of(life: LifeCredentials?, voice: Pairing?): DictationPairing? =
            if (life == null || voice == null) null else DictationPairing(life.pairingId, voiceOf(voice))

        /** Over the Mac link every computer has the same address: its key tells them apart. */
        fun voiceOf(voice: Pairing) = listOfNotNull(voice.server, voice.macLink?.mac).joinToString(" ")
    }
}

/**
 * His yes to sending what he dictates off the phone: the iPhone's `PhoneDictationMode`. It holds for the pairing he gave
 * it under and no other: with either half changed, none, or a value this app can't read, the phone alone hears him.
 *
 * `narrowed` and `accepted` are his pick, before and after Life has it; `read` is what Life says since. Unlike the
 * iPhone, a wider choice counts only once Life accepted it.
 */
class DictationConsent(private val prefs: SharedPreferences) {
    /** What is kept. None: the phone hears him, and Life's next word may be taken. */
    @Serializable sealed interface Kept {
        @Serializable @SerialName("given") data class Given(val mode: DictationMode, val to: DictationPairing) : Kept

        /** Life's "computer" or "cloud" is an earlier pairing's or an earlier pick: nothing goes until he picks again.
         * `voice` null: whichever voice server is paired. */
        @Serializable @SerialName("awaiting") data class Awaiting(val life: String, val voice: String? = null) : Kept

        /** He narrowed the cloud to the computer: a late "cloud" from Life changes nothing. */
        @Serializable @SerialName("notCloud") data class ComputerNotCloud(val to: DictationPairing) : Kept
    }

    private val state = MutableStateFlow(
        prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<Kept>(it) }.getOrNull() },
    )
    val kept: StateFlow<Kept?> get() = state

    fun mode(pairing: DictationPairing?): DictationMode = modeOf(state.value, pairing)

    /** He picked `mode`, before Life is asked: what he no longer wants stops at once, whatever Life answers. */
    fun narrowed(mode: DictationMode, pairing: DictationPairing?) {
        val now = mode(pairing)
        when {
            mode == DictationMode.Phone -> keep(pairing?.let { Kept.Awaiting(it.life) })
            mode == DictationMode.Computer && now == DictationMode.Cloud -> keep(Kept.ComputerNotCloud(pairing!!))
        }
    }

    /** Life took his pick of `mode`, made under `pairing`. */
    fun accepted(mode: DictationMode, pairing: DictationPairing?) {
        when {
            pairing == null || mode == DictationMode.Phone -> return
            mode == DictationMode.Computer -> keep(Kept.ComputerNotCloud(pairing))
            else -> keep(Kept.Given(mode, pairing))
        }
    }

    /** What Life says under `pairing`. True when it still holds a choice made for another computer: Life is to clear it. */
    fun read(mode: DictationMode, pairing: DictationPairing?): Boolean {
        val now = state.value
        if (mode == DictationMode.Phone) {
            keep(null)
            return false
        }
        if (pairing == null) {
            voiceChanged()
            return false
        }
        when (now) {
            is Kept.Awaiting -> if (now.life == pairing.life && (now.voice == null || now.voice == pairing.voice)) return true
            is Kept.ComputerNotCloud -> {
                if (now.to == pairing && mode == DictationMode.Cloud) return false
                if (isHalfOf(now.to, pairing)) return await(now.to, pairing)
            }
            is Kept.Given -> if (isHalfOf(now.to, pairing)) return await(now.to, pairing)
            null -> Unit
        }
        keep(Kept.Given(mode, pairing))
        return false
    }

    /** The voice server is another one, or gone: his yes was to the one before. One already waiting goes on as it was. */
    fun voiceChanged() {
        val life = when (val now = state.value) {
            is Kept.Given -> now.to.life
            is Kept.ComputerNotCloud -> now.to.life
            is Kept.Awaiting, null -> return
        }
        keep(Kept.Awaiting(life))
    }

    /** A voice server was paired by itself, beside the `life` of before: what Life holds was never said of it. */
    fun voicePairedAlone(life: String) = keep(Kept.Awaiting(life))

    /** Life was paired as `life` with the voice server `voice` of before still there: the two may be two computers. */
    fun lifePaired(life: String, voice: String) = keep(Kept.Awaiting(life, voice))

    /** Neither half is left. */
    fun unpaired() = keep(null)

    /** Under the same Life, no voice server gets it by itself; a new Life waits only while the old voice server is there. */
    private fun await(was: DictationPairing, now: DictationPairing): Boolean {
        keep(Kept.Awaiting(now.life, now.voice.takeIf { was.life != now.life }))
        return true
    }

    private fun keep(value: Kept?) {
        if (value == state.value) return
        prefs.edit { if (value == null) remove(NAME) else putString(NAME, Json.encodeToString(value)) }
        state.value = value
    }

    companion object {
        const val SETTING = "phone.dictation"
        private const val NAME = "dictationConsent"

        fun modeOf(kept: Kept?, pairing: DictationPairing?): DictationMode = when (kept) {
            is Kept.Given -> kept.mode.takeIf { kept.to == pairing }
            is Kept.ComputerNotCloud -> DictationMode.Computer.takeIf { kept.to == pairing }
            is Kept.Awaiting, null -> null
        } ?: DictationMode.Phone

        /** One half the same, the other not. */
        private fun isHalfOf(was: DictationPairing, now: DictationPairing) = (was.life == now.life) != (was.voice == now.voice)
    }
}
