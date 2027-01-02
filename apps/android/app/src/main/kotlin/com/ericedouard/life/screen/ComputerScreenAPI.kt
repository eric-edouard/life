package com.ericedouard.life.screen

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okio.BufferedSource
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * His computer's screen and his hands on it over the Mac link alone (`GET /computer-screen`,
 * `GET /computer-screen/still`, `POST /computer-screen/input`, `GET/POST /computer-screen/clipboard`,
 * `computer-screen-routes.ts`), matching iOS `ComputerScreen.swift` + `#5333` + `#5335`.
 */
object ComputerScreen {
    const val CLIPBOARD_MAX_BYTES = 64 * 1024
    const val CLIPBOARD_MAX_PREVIEW_CHARS = 48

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
        /** True on macOS hosts that can create a temporary portrait virtual display (#5335). */
        val supportsPhoneScreen: Boolean = false,
        /** True while the currently shown display is the temporary phone-shaped virtual display (#5335). */
        val isPhoneScreen: Boolean = false,
    ) {
        val isWindows: Boolean get() = system == "windows"
    }

    /** Portrait logical dimensions sent when requesting a temporary phone-shaped virtual display on Mac (#5335). */
    @Serializable data class PhoneScreen(val width: Int, val height: Int) {
        companion object {
            const val MIN_WIDTH = 360
            const val MAX_WIDTH = 720
            const val MIN_HEIGHT = 640
            const val MAX_HEIGHT = 1440

            /** Clamps logical screen dimensions to a safe, even-dimensioned portrait spec matching the phone's aspect ratio. */
            fun clamped(width: Double, height: Double): PhoneScreen {
                val rawW = max(1.0, min(width, height))
                val rawH = max(1.0, max(width, height))
                var w = rawW
                var h = rawH
                val minScale = max(max(MIN_WIDTH / w, MIN_HEIGHT / h), 1.0)
                w *= minScale
                h *= minScale
                val maxScale = min(min(MAX_WIDTH / w, MAX_HEIGHT / h), 1.0)
                w *= maxScale
                h *= maxScale
                fun even(value: Double, lo: Int, hi: Int): Int {
                    val clamped = value.roundToInt().coerceIn(lo, hi)
                    return max(lo, (clamped / 2) * 2)
                }
                return PhoneScreen(even(w, MIN_WIDTH, MAX_WIDTH), even(h, MIN_HEIGHT, MAX_HEIGHT))
            }
        }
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

    /** Lightweight summary of the computer's clipboard pushed over frame 8 or derived from a read (#5333). */
    @Serializable data class ClipboardPreview(val kind: ClipboardKind, val preview: String? = null)

    /** Full response from `GET /computer-screen/clipboard` (#5333). */
    @Serializable data class ClipboardContent(
        val kind: ClipboardKind,
        val preview: String? = null,
        val text: String? = null,
    ) {
        val summary: ClipboardPreview get() = ClipboardPreview(kind, preview)
    }

    /** Request body for `POST /computer-screen/clipboard` (#5333). */
    @Serializable data class ClipboardWrite(val view: String, val text: String)

    /** One part of his payment card, as `POST /computer-screen/card` takes it. [toString] never shows its value. */
    @Serializable class CardPart(val part: Kind, val value: String) {
        @Serializable enum class Kind {
            @SerialName("number") Number,
            @SerialName("expiry") Expiry,
            @SerialName("code") Code,
            @SerialName("holder") Holder,
        }

        override fun toString(): String = "CardPart($part)"
    }

    /** His card for the page on his computer's screen, or, `isTapped`, one part of it for the field he tapped there. */
    @Serializable class CardWrite(val view: String, val parts: List<CardPart>, val isTapped: Boolean? = null)

    /** The parts the page then holds. */
    @Serializable class CardFilled(val filled: List<CardPart.Kind>)

    /** Collapses whitespace into single spaces and truncates for a single-line menu header. */
    fun clipboardPreview(of: String, maxChars: Int = CLIPBOARD_MAX_PREVIEW_CHARS): String {
        val collapsed = of.trim().split(WHITESPACE).filter { it.isNotEmpty() }.joinToString(" ")
        return if (collapsed.length <= maxChars) collapsed else collapsed.take(maxChars) + "…"
    }

    @Serializable enum class Button {
        @SerialName("left") Left,
        @SerialName("right") Right,
    }

    @Serializable enum class Modifier {
        @SerialName("command") Command,
        @SerialName("control") Control,
        @SerialName("option") Option,
        @SerialName("shift") Shift,
    }

    /** One thing his hand did, its place in normalized `[0, 1]` fractions of the display. */
    @Serializable data class Input(
        val kind: Kind,
        val x: Double? = null,
        val y: Double? = null,
        val button: Button? = null,
        val isDown: Boolean? = null,
        val clicks: Int? = null,
        val dx: Int? = null,
        val dy: Int? = null,
        val text: String? = null,
        val key: String? = null,
        val modifiers: List<Modifier>? = null,
    ) {
        @Serializable enum class Kind {
            @SerialName("button") Button,
            @SerialName("key") Key,
            @SerialName("move") Move,
            @SerialName("scroll") Scroll,
            @SerialName("text") Text,
        }

        /** Coalesces consecutive moves or scrolls when only the net state matters. */
        fun joined(next: Input): Input? {
            if (kind != next.kind) return null
            return when (kind) {
                Kind.Move -> next
                Kind.Scroll -> {
                    val sumDx = (dx ?: 0) + (next.dx ?: 0)
                    val sumDy = (dy ?: 0) + (next.dy ?: 0)
                    if (max(abs(sumDx), abs(sumDy)) > FARTHEST_SCROLL) null
                    else Input(kind = Kind.Scroll, x = next.x, y = next.y, dx = sumDx, dy = sumDy)
                }
                else -> null
            }
        }

        companion object {
            private const val FARTHEST_SCROLL = 4000

            fun move(x: Double, y: Double) = Input(kind = Kind.Move, x = x, y = y)

            fun button(
                button: Button,
                isDown: Boolean,
                x: Double,
                y: Double,
                clicks: Int = 1,
                modifiers: List<Modifier> = emptyList(),
            ) = Input(
                kind = Kind.Button,
                x = x,
                y = y,
                button = button,
                isDown = isDown,
                clicks = clicks,
                modifiers = modifiers.takeIf { it.isNotEmpty() },
            )

            fun scroll(dx: Int, dy: Int, x: Double, y: Double) =
                Input(kind = Kind.Scroll, x = x, y = y, dx = dx, dy = dy)

            fun text(text: String) = Input(kind = Kind.Text, text = text)

            /** A named key (`return`, `escape`, `left`…) or single UTF-16 character with optional modifiers. */
            fun key(key: String, modifiers: List<Modifier> = emptyList()) =
                Input(kind = Kind.Key, key = key, modifiers = modifiers.takeIf { it.isNotEmpty() })

            /** Words with modifiers held: a shortcut only when lowercased length is 1 UTF-16 unit, else null. */
            fun shortcut(text: String, modifiers: List<Modifier>): Input? {
                if (modifiers.isEmpty()) return null
                val lowered = text.lowercase(Locale.ROOT)
                return if (lowered.length == 1) key(lowered, modifiers) else null
            }
        }
    }

    sealed interface Heard {
        /** The view began, under the id its batches name (`x-life-view` header). */
        data class Opened(val view: String) : Heard
        /** A browser of Life's is in his hands there: his card can be typed into its page. */
        data object FillsCard : Heard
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
        /** The display `inputs` were made on. */
        val display: Long? = null,
        val showDisplay: Long? = null,
        val phoneScreen: PhoneScreen? = null,
        val refresh: Boolean? = null,
        val end: Boolean? = null,
        val inputs: List<Input>? = null,
    )

    @Serializable private class FormatPayload(val sets: List<String>)
    @Serializable private class EndedPayload(val why: String)
    @Serializable private class ReachPayload(val isOutOfReach: Boolean)
    @Serializable private class NoticePayload(val message: String)

    /** Past the server's own cap on one frame (8 MB): rejects malformed streams cleanly. */
    private const val LONGEST = 8 * 1024 * 1024
    private const val MAX_STILL_BYTES = 2 * 1024 * 1024L
    private const val MAX_CLIPBOARD_RESPONSE_BYTES = 256 * 1024L
    private val WHITESPACE = Regex("\\s+")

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
    internal const val MAX_CLIPBOARD_RESPONSE = MAX_CLIPBOARD_RESPONSE_BYTES
}

/** Streams his computer's screen over the Mac link alone until ended or cancelled; `hear` runs on IO thread. */
suspend fun LifeAPI.viewComputerScreen(hear: (ComputerScreen.Heard) -> Unit) =
    watch("/computer-screen", SCREEN_IDLE_SECONDS, refusal = ComputerScreen.LINK_ONLY) { answer ->
        if (answer.code != 200) throw screenRefusalOf(answer.code)
        answer.header("x-life-view")?.takeIf { it.isNotEmpty() }?.let { hear(ComputerScreen.Heard.Opened(it)) }
        if (answer.header("x-life-fills-card") == "1") hear(ComputerScreen.Heard.FillsCard)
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

/** Reads the computer's clipboard (`GET /computer-screen/clipboard?view=...`) over the Mac link alone (#5333). */
suspend fun LifeAPI.readComputerClipboard(view: String): ComputerScreen.ClipboardContent {
    val encodedView = URLEncoder.encode(view, StandardCharsets.UTF_8.name()).replace("+", "%20")
    return watch("/computer-screen/clipboard?view=$encodedView", INPUT_IDLE_SECONDS, refusal = ComputerScreen.LINK_ONLY) { answer ->
        val source = answer.body.source()
        if (source.request(ComputerScreen.MAX_CLIPBOARD_RESPONSE + 1)) {
            throw LifeError.Failed("Clipboard text is too large (64 KB max).")
        }
        val body = source.readUtf8()
        when (answer.code) {
            200 -> runCatching { LifeAPI.json.decodeFromString<ComputerScreen.ClipboardContent>(body) }
                .getOrElse { throw LifeError.Failed("Couldn’t read your computer’s clipboard.") }
            401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
            403 -> throw LifeError.Failed(ComputerScreen.LINK_ONLY, 403)
            404 -> throw LifeError.Failed("Update Life on your computer to share the clipboard.", 404, needsUpdate = true)
            409 -> throw LifeError.Refused(clipboardErrorOf(body))
            else -> throw LifeError.Failed("Couldn’t read your computer’s clipboard.", answer.code)
        }
    }
}

/** Writes text to the computer's clipboard (`POST /computer-screen/clipboard`) over the Mac link alone (#5333). */
suspend fun LifeAPI.writeComputerClipboard(write: ComputerScreen.ClipboardWrite) {
    val reply = exchange(
        "/computer-screen/clipboard",
        LifeAPI.json.encodeToString(write),
        INPUT_IDLE_SECONDS,
        isSecret = true,
        refusal = ComputerScreen.LINK_ONLY,
    )
    when (reply.code) {
        200 -> Unit
        400 -> throw LifeError.Refused("Phone clipboard is empty.")
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(ComputerScreen.LINK_ONLY, 403)
        404 -> throw LifeError.Failed("Update Life on your computer to share the clipboard.", 404, needsUpdate = true)
        409 -> throw LifeError.Refused(clipboardErrorOf(reply.text))
        413 -> throw LifeError.Refused("Clipboard text is too large (64 KB max).")
        else -> throw LifeError.Failed("Couldn’t send clipboard to your computer.", reply.code)
    }
}

/** Types his card into the page on his computer's screen, over the Mac link alone: the parts the page then holds. */
suspend fun LifeAPI.fillCard(write: ComputerScreen.CardWrite): Set<ComputerScreen.CardPart.Kind> {
    val reply = exchange(
        "/computer-screen/card",
        LifeAPI.json.encodeToString(write),
        INPUT_IDLE_SECONDS,
        isSecret = true,
        refusal = ComputerScreen.LINK_ONLY,
    )
    return when (reply.code) {
        200 -> runCatching { LifeAPI.json.decodeFromString<ComputerScreen.CardFilled>(reply.text).filled.toSet() }
            .getOrElse { throw LifeError.Failed(CARD_NOT_FILLED) }
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(ComputerScreen.LINK_ONLY, 403)
        404 -> throw LifeError.Failed("Update Life on your computer to fill your card.", 404, needsUpdate = true)
        409 -> throw LifeError.Refused(viewErrorOf(reply.text, CARD_NOT_FILLED))
        else -> throw LifeError.Failed(CARD_NOT_FILLED, reply.code)
    }
}

private const val CARD_NOT_FILLED = "Your card wasn’t filled."

private fun clipboardErrorOf(code: String): String = viewErrorOf(code, "Couldn’t reach your computer’s clipboard.")

private fun viewErrorOf(code: String, other: String): String = when (code.trim()) {
    "locked" -> "Your computer is locked."
    "off" -> "See my computer is off."
    "no-view" -> "Your computer’s screen is no longer open here."
    "too-large" -> "Clipboard text is too large (64 KB max)."
    else -> other
}

private fun screenRefusalOf(code: Int) = when (code) {
    401 -> LifeError.Failed(MCPClient.NOT_SIGNED_IN, code, hasGone = false)
    403 -> LifeError.Failed(ComputerScreen.LINK_ONLY, code)
    404 -> LifeError.Failed("Update Life on your computer to see it from here.", code, needsUpdate = true)
    else -> LifeError.Failed("Life answered $code.", code)
}

private const val SCREEN_IDLE_SECONDS = 20L
private const val INPUT_IDLE_SECONDS = 8L
private const val STILL_IDLE_SECONDS = 12L
