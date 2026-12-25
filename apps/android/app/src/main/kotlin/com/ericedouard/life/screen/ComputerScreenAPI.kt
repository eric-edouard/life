package com.ericedouard.life.screen

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okio.BufferedSource
import java.util.Base64

/**
 * His computer's screen over the Mac link alone (`GET /computer-screen`, `GET /computer-screen/still`,
 * `POST /computer-screen/input`, `computer-screen-routes.ts`), matching iOS `ComputerScreen.swift`.
 * Part 1 (C1a) implements viewing, display switching, acks, and stream frames; C1b layers pointer/key inputs,
 * clipboard endpoints, and phone-shaped display requests onto [Batch].
 */
object ComputerScreen {
    @Serializable data class Display(val id: Long, val name: String)

    /** The display shown, those he can switch to, the pictures' size, and whether his hands reach it. */
    @Serializable data class Screen(
        val display: Long,
        val displays: List<Display>,
        val width: Int,
        val height: Int,
        val canControl: Boolean,
        /** `"windows"`, whose keys have other names; a Mac omits it. */
        val system: String? = null,
        /** True on macOS hosts that can create a temporary portrait virtual display (used by C1b). */
        val supportsPhoneScreen: Boolean = false,
        /** True while the currently shown display is the temporary phone-shaped virtual display (used by C1b). */
        val isPhoneScreen: Boolean = false,
    ) {
        val isWindows: Boolean get() = system == "windows"
    }

    /** Why a view ended, matching `VIEW_ENDS` on the server; unknown future values read as [Failed]. */
    enum class Ending(val word: String) {
        Another("another"),
        Closed("closed"),
        Expired("expired"),
        Failed("failed"),
        Locked("locked"),
        NoDisplay("no-display"),
        Off("off"),
        Permission("permission"),
        Revoked("revoked"),
        Stopped("stopped"),
        Unsupported("unsupported");

        companion object {
            fun of(word: String): Ending = entries.firstOrNull { it.word == word } ?: Failed
        }
    }

    /** Still image response from `GET /computer-screen/still`. */
    sealed interface Still {
        class Picture(val bytes: ByteArray) : Still
        data class Nothing(val why: Ending) : Still
    }

    @Serializable enum class ClipboardKind {
        @SerialName("empty") Empty,
        @SerialName("image") Image,
        @SerialName("text") Text,
        @SerialName("too-large") TooLarge,
    }

    /** Lightweight summary of the computer's clipboard pushed over frame 8 (surfaced in C1b). */
    @Serializable data class ClipboardPreview(val kind: ClipboardKind, val preview: String? = null)

    sealed interface Heard {
        /** The view began, under the id its batches name (`x-life-view` header). */
        data class Opened(val view: String) : Heard
        data class Shown(val screen: Screen) : Heard
        /** The HEVC parameter sets (VPS/SPS/PPS) every picture after it needs. */
        class Format(val sets: List<ByteArray>) : Heard
        /** One HEVC picture, whole (`isKey`) or delta: 4-byte length-prefixed NAL units. */
        class Picture(val seq: Long, val isKey: Boolean, val data: ByteArray) : Heard
        /** Whether Windows keeps his hands from what is in front (UAC / admin app). */
        data class OutOfReach(val isOut: Boolean) : Heard
        /** Summary of the computer's clipboard pushed on change (frame 8). */
        data class Clipboard(val preview: ClipboardPreview) : Heard
        /** Non-fatal status/fallback notice from the computer (frame 10; never ends the view). */
        data class Notice(val message: String) : Heard
        data class Ended(val why: Ending) : Heard
    }

    /** One numbered batch sent to `POST /computer-screen/input`: Life acts on each number once and in order. */
    @Serializable data class Batch(
        val view: String,
        val batch: Int,
        /** Newest picture sequence taken: Life's measure of link backpressure. */
        val ack: Long? = null,
        val showDisplay: Long? = null,
        val refresh: Boolean? = null,
        val end: Boolean? = null,
    )

    @Serializable private class FormatPayload(val sets: List<String>)
    @Serializable private class EndedPayload(val why: String)
    @Serializable private class ReachPayload(val isOutOfReach: Boolean)
    @Serializable private class NoticePayload(val message: String)

    /** Past the server's own cap on one frame (8 MB): rejects malformed streams cleanly. */
    private const val LONGEST = 8 * 1024 * 1024
    private const val MAX_STILL_BYTES = 2 * 1024 * 1024L

    /** Reads binary frames until EOF: 4-byte big-endian length, 1-byte kind, and content. */
    fun readFrames(source: BufferedSource, hear: (Heard) -> Unit) {
        while (!source.exhausted()) {
            val length = source.readInt()
            if (length !in 1..LONGEST) throw LifeError.Failed("Not a frame of the screen.")
            val kind = source.readByte().toInt() and 0xff
            heard(kind, source.readByteArray(length - 1L))?.let(hear)
        }
    }

    /** Unknown future frame kinds are silently skipped for forward compatibility. */
    private fun heard(kind: Int, content: ByteArray): Heard? {
        fun words() = content.decodeToString()
        return when (kind) {
            1 -> Heard.Shown(LifeAPI.json.decodeFromString(words()))
            2 -> Heard.Format(LifeAPI.json.decodeFromString<FormatPayload>(words()).sets.map(Base64.getDecoder()::decode))
            3, 4 -> if (content.size <= 4) null else {
                val seq = ((content[0].toLong() and 0xff) shl 24) or
                    ((content[1].toLong() and 0xff) shl 16) or
                    ((content[2].toLong() and 0xff) shl 8) or
                    (content[3].toLong() and 0xff)
                Heard.Picture(seq, isKey = kind == 3, content.copyOfRange(4, content.size))
            }
            5 -> Heard.Ended(Ending.of(LifeAPI.json.decodeFromString<EndedPayload>(words()).why))
            6 -> Heard.OutOfReach(LifeAPI.json.decodeFromString<ReachPayload>(words()).isOutOfReach)
            8 -> Heard.Clipboard(LifeAPI.json.decodeFromString(words()))
            10 -> Heard.Notice(LifeAPI.json.decodeFromString<NoticePayload>(words()).message)
            else -> null
        }
    }

    internal const val LINK_ONLY = "Your computer shows its screen only to a phone paired by its QR code."
    internal const val MAX_STILL = MAX_STILL_BYTES
}

/** Streams his computer's screen over the Mac link alone until ended or cancelled; `hear` runs on IO thread. */
suspend fun LifeAPI.viewComputerScreen(hear: (ComputerScreen.Heard) -> Unit) =
    watch("/computer-screen", SCREEN_IDLE_SECONDS, refusal = ComputerScreen.LINK_ONLY) { answer ->
        if (answer.code != 200) throw screenRefusalOf(answer.code)
        answer.header("x-life-view")?.takeIf { it.isNotEmpty() }?.let { hear(ComputerScreen.Heard.Opened(it)) }
        ComputerScreen.readFrames(answer.body.source(), hear)
    }

/** Reads one small JPEG still (`GET /computer-screen/still`) over the Mac link alone. */
suspend fun LifeAPI.readComputerStill(): ComputerScreen.Still =
    watch("/computer-screen/still", STILL_IDLE_SECONDS, refusal = ComputerScreen.LINK_ONLY) { answer ->
        val source = answer.body.source()
        when (answer.code) {
            200 -> {
                if (source.request(ComputerScreen.MAX_STILL + 1)) throw LifeError.Failed("Screen still is too large.")
                ComputerScreen.Still.Picture(source.readByteArray())
            }
            409 -> ComputerScreen.Still.Nothing(ComputerScreen.Ending.of(source.readUtf8().trim()))
            403, 404 -> ComputerScreen.Still.Nothing(ComputerScreen.Ending.Unsupported)
            else -> throw screenRefusalOf(answer.code)
        }
    }

/** Sends one numbered batch (`POST /computer-screen/input`) over the Mac link alone; false on 409 (view ended). */
suspend fun LifeAPI.sendComputerScreenInput(batch: ComputerScreen.Batch): Boolean {
    val reply = exchange(
        "/computer-screen/input",
        LifeAPI.json.encodeToString(batch),
        INPUT_IDLE_SECONDS,
        isSecret = true,
        refusal = ComputerScreen.LINK_ONLY,
    )
    return when (reply.code) {
        200 -> true
        409 -> false
        else -> throw screenRefusalOf(reply.code)
    }
}

private fun screenRefusalOf(code: Int) = when (code) {
    401 -> LifeError.Failed(MCPClient.NOT_SIGNED_IN, code, hasGone = false)
    403 -> LifeError.Failed(ComputerScreen.LINK_ONLY, code)
    404 -> LifeError.Failed("Update Life on your computer to see it from here.", code)
    else -> LifeError.Failed("Life answered $code.", code)
}

private const val SCREEN_IDLE_SECONDS = 20L
private const val INPUT_IDLE_SECONDS = 8L
private const val STILL_IDLE_SECONDS = 12L
