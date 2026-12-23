package com.ericedouard.life.connector

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import okio.BufferedSource
import java.util.Base64
import java.util.Locale

/**
 * His computer's screen and his hands on it, over the Mac link alone (`GET /computer-screen`, `POST /computer-screen/input`,
 * `computer-screen-routes.ts`): the frames `life-screen` writes (`ScreenFrame`, apps/mac; `rules.rs`, apps/windows-screen)
 * and the batches the server takes in order (`ScreenBatch`). The iPhone's `ComputerScreen`.
 */
object ComputerScreen {
    @Serializable data class Display(val id: Long, val name: String)

    /** The display shown, those he can switch to, the pictures' size, and whether his hands reach it (Accessibility). */
    @Serializable
    data class Screen(
        val display: Long, val displays: List<Display>, val width: Int, val height: Int, val canControl: Boolean,
        /** `windows`, whose keys have other names; a Mac says nothing. */
        val system: String? = null,
    ) {
        val isWindows: Boolean get() = system == "windows"
    }

    /** Why a view ended, the server's words (`VIEW_ENDS`); one it says later reads as a failure. */
    enum class Ending(val word: String) {
        Another("another"), Closed("closed"), Expired("expired"), Failed("failed"), Locked("locked"), NoDisplay("no-display"), Off("off"),
        Permission("permission"), Revoked("revoked"), Stopped("stopped"), Unsupported("unsupported");

        companion object {
            fun of(word: String) = entries.firstOrNull { it.word == word } ?: Failed
        }
    }

    sealed interface Heard {
        /** The view began, under the id its input names. */
        data class Opened(val view: String) : Heard
        data class Shown(val screen: Screen) : Heard
        /** The HEVC parameter sets every picture after it needs. */
        class Format(val sets: List<ByteArray>) : Heard
        /** One HEVC picture, whole (`isKey`) or a change from the last: its units, each after its length in 4 bytes. */
        class Picture(val seq: Long, val isKey: Boolean, val data: ByteArray) : Heard
        /** Whether Windows keeps his hands from what is in front: an app or prompt run as administrator. */
        data class OutOfReach(val isOut: Boolean) : Heard
        data class Ended(val why: Ending) : Heard
    }

    @Serializable enum class Button { @SerialName("left") Left, @SerialName("right") Right }

    @Serializable
    enum class Modifier { @SerialName("command") Command, @SerialName("control") Control, @SerialName("option") Option, @SerialName("shift") Shift }

    /** One thing his hand did, its place in fractions of the display. What he typed is never in `toString`. */
    @Serializable
    class Input private constructor(
        val kind: Kind, val x: Double? = null, val y: Double? = null, val button: Button? = null, val isDown: Boolean? = null, val clicks: Int? = null,
        val dx: Int? = null, val dy: Int? = null, val text: String? = null, val key: String? = null, val modifiers: List<Modifier>? = null,
    ) {
        @Serializable
        enum class Kind {
            @SerialName("button") Button, @SerialName("key") Key, @SerialName("move") Move, @SerialName("scroll") Scroll, @SerialName("text") Text
        }

        /** This and `next` as one, when only where they end matters: two moves, two turns of one scroll. */
        fun joined(next: Input): Input? {
            if (kind != next.kind) return null
            return when (kind) {
                Kind.Move -> next
                Kind.Scroll -> {
                    val (x, y) = dx!! + next.dx!! to dy!! + next.dy!!
                    if (maxOf(x, y, -x, -y) > FARTHEST) null else Input(Kind.Scroll, next.x, next.y, dx = x, dy = y)
                }
                else -> null
            }
        }

        companion object {
            private const val FARTHEST = 4000

            fun move(x: Double, y: Double) = Input(Kind.Move, x, y)
            fun button(button: ComputerScreen.Button, isDown: Boolean, x: Double, y: Double, clicks: Int = 1, modifiers: List<Modifier> = emptyList()) =
                Input(Kind.Button, x, y, button, isDown, clicks, modifiers = modifiers.ifEmpty { null })
            fun scroll(dx: Int, dy: Int, x: Double, y: Double) =
                Input(Kind.Scroll, x, y, dx = dx.coerceIn(-FARTHEST, FARTHEST), dy = dy.coerceIn(-FARTHEST, FARTHEST))
            fun text(text: String) = Input(Kind.Text, text = text)
            /** A named key (`return`, `escape`, `left`…) or one character, held with `modifiers`. */
            fun key(key: String, modifiers: List<Modifier> = emptyList()) = Input(Kind.Key, key = key, modifiers = modifiers.ifEmpty { null })

            /** Words with modifiers held: a shortcut when they are one key the server takes (one UTF-16 unit), else null. */
            fun shortcut(text: String, modifiers: List<Modifier>): Input? =
                text.lowercase(Locale.ROOT).takeIf { modifiers.isNotEmpty() && it.length == 1 }?.let { key(it, modifiers) }
        }
    }

    /** One numbered call of a view: Life acts on each number once and in order, so a lost answer is asked again as is. */
    @Serializable
    class Batch(
        val view: String, val batch: Int,
        /** The newest picture taken: what is still on its way is Life's measure of the link. */
        val ack: Long? = null,
        /** The display `inputs` were made on. */
        val display: Long? = null, val showDisplay: Long? = null, val refresh: Boolean? = null, val end: Boolean? = null, val inputs: List<Input>? = null,
    )

    @Serializable private class Format(val sets: List<String>)
    @Serializable private class Ended(val why: String)
    @Serializable private class Reach(val isOutOfReach: Boolean)

    /** Past the server's own cap on one frame: no frame of Life's. */
    private const val LONGEST = 8 * 1024 * 1024

    /** Every frame of `source` until it ends: a length (4 bytes, big endian), a kind and a content. */
    fun readFrames(source: BufferedSource, hear: (Heard) -> Unit) {
        while (!source.exhausted()) {
            val length = source.readInt()
            if (length !in 1..LONGEST) throw LifeError.Failed("Not a frame of the screen.")
            val kind = source.readByte().toInt()
            heard(kind, source.readByteArray(length - 1L))?.let(hear)
        }
    }

    /** A kind of a later Life is skipped. */
    private fun heard(kind: Int, content: ByteArray): Heard? {
        fun words() = content.decodeToString()
        return when (kind) {
            1 -> Heard.Shown(LifeAPI.json.decodeFromString(words()))
            2 -> Heard.Format(LifeAPI.json.decodeFromString<Format>(words()).sets.map(Base64.getDecoder()::decode))
            3, 4 -> if (content.size <= 4) null else {
                val seq = content.take(4).fold(0L) { number, byte -> number shl 8 or (byte.toLong() and 0xff) }
                Heard.Picture(seq, isKey = kind == 3, content.copyOfRange(4, content.size))
            }
            5 -> Heard.Ended(Ending.of(LifeAPI.json.decodeFromString<Ended>(words()).why))
            6 -> Heard.OutOfReach(LifeAPI.json.decodeFromString<Reach>(words()).isOutOfReach)
            else -> null
        }
    }
}

/** Watches his computer until the view ends or its caller is canceled; `hear` runs on a thread of its own. */
suspend fun LifeAPI.viewComputerScreen(hear: (ComputerScreen.Heard) -> Unit) =
    watch("/computer-screen", SCREEN_IDLE_SECONDS, refusal = LINK_ONLY) { answer ->
        if (answer.code != 200) throw refusalOf(answer.code)
        answer.header("x-life-view")?.let { hear(ComputerScreen.Heard.Opened(it)) }
        ComputerScreen.readFrames(answer.body.source(), hear)
    }

/** Whether the view is still open there. */
suspend fun LifeAPI.sendComputerScreenInput(batch: ComputerScreen.Batch): Boolean {
    val reply = exchange("/computer-screen/input", LifeAPI.json.encodeToString(batch), INPUT_IDLE_SECONDS, isSecret = true)
    return when (reply.code) {
        200 -> true
        409 -> false
        else -> throw refusalOf(reply.code)
    }
}

private fun refusalOf(code: Int) = when (code) {
    401 -> LifeError.Failed(MCPClient.NOT_SIGNED_IN, code, hasGone = false)
    403 -> LifeError.Failed(LINK_ONLY, code)
    404 -> LifeError.Failed("Update Life on your computer to see it from here.", code)
    else -> LifeError.Failed("Life answered $code.", code)
}

private const val LINK_ONLY = "Your computer shows its screen only to a phone paired by its QR code."
/** The computer draws at least once a second; its first picture may wait for its display to wake. */
private const val SCREEN_IDLE_SECONDS = 20L
/** Under the 10 s of silence after which the computer ends the view itself. */
private const val INPUT_IDLE_SECONDS = 8L
