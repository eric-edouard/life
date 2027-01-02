package com.ericedouard.life.browserturn

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** One reply from `POST /browser-turn`: outcome, plain reason, and the latest picture while waiting. */
@Serializable
data class BrowserTurnAnswer(
    val outcome: Outcome = Outcome.Unknown,
    val why: String = "",
    val view: BrowserTurnView? = null,
    val approval: SignInApproval? = null,
    val onePasswordOtp: OnePasswordOtp? = null,
    /** Null for a look that only reads, and from an older host. */
    val applied: Applied? = null,
) {
    /** What became of the look's action on his computer: the picture changed before it came ([Stale]), or nothing of the
     * CAPTCHA was there ([Missed]). One of a later host reads as null. */
    @Serializable
    enum class Applied {
        @SerialName("sent") Sent,
        @SerialName("stale") Stale,
        @SerialName("missed") Missed,
    }

    @Serializable
    enum class Outcome {
        @SerialName("waiting") Waiting,
        @SerialName("solved") Solved,
        @SerialName("signedIn") SignedIn,
        @SerialName("approvalNeeded") ApprovalNeeded,
        @SerialName("codeNeeded") CodeNeeded,
        @SerialName("closed") Closed,
        @SerialName("timedOut") TimedOut,
        @SerialName("failed") Failed,
        @SerialName("unknown") Unknown,
    }
}

/** Requested mobile viewport size in logical CSS points (`scope: "page"`). */
@Serializable
data class BrowserTurnViewport(val width: Int, val height: Int)

/** Bounding rectangle in viewport CSS points. */
@Serializable
data class BrowserTurnRect(val x: Double, val y: Double, val width: Double, val height: Double)

/** Open headless JS dialog (`alert`, `confirm`, `prompt`, `beforeunload`). */
@Serializable
data class BrowserTurnDialog(val type: String, val message: String, val defaultPrompt: String? = null)

/** One option inside a focused `<select>` element. */
@Serializable
data class BrowserTurnSelectOption(
    val index: Int,
    val label: String,
    val isSelected: Boolean,
    val isDisabled: Boolean,
)

/** Focused `<select>` details for a native picker sheet. */
@Serializable
data class BrowserTurnSelect(
    val label: String,
    val options: List<BrowserTurnSelectOption>,
    val rect: BrowserTurnRect,
)

/** Focused text input details for raising the matching keyboard without a Type button. */
@Serializable
data class BrowserTurnFocusedField(val inputType: String, val rect: BrowserTurnRect)

/** The active browser picture on his computer: base64 JPEG and live page metadata. In memory alone. */
@Serializable
data class BrowserTurnView(
    val generation: String,
    val width: Double,
    val height: Double,
    /** None on a stream's state, whose pictures come apart. */
    val picture: String = "",
    val url: String? = null,
    val host: String? = null,
    val isSecure: Boolean? = null,
    val canGoBack: Boolean? = null,
    val isPopup: Boolean? = null,
    val canFillCard: Boolean? = null,
    val dialog: BrowserTurnDialog? = null,
    val select: BrowserTurnSelect? = null,
    val focusedField: BrowserTurnFocusedField? = null,
)

/** One action the owner sends to `POST /browser-turn`. */
sealed interface BrowserTurnAction {
    val generation: String

    /** What to say when it never reached the page; a scroll says nothing, as the page under his finger shows it. */
    val notLanded: String?
        get() = when (this) {
            is Press -> "That tap didn’t land. Tap again."
            is Drag -> "That drag didn’t land. Try again."
            is Scroll -> null
            else -> "That didn’t go through. Try again."
        }

    data class Press(override val generation: String, val x: Double, val y: Double) : BrowserTurnAction

    data class Drag(
        override val generation: String,
        val fromX: Double,
        val fromY: Double,
        val toX: Double,
        val toY: Double,
    ) : BrowserTurnAction

    data class Scroll(
        override val generation: String,
        val x: Double,
        val y: Double,
        val dx: Double,
        val dy: Double,
    ) : BrowserTurnAction

    data class Text(override val generation: String, val text: String) : BrowserTurnAction

    data class Key(override val generation: String, val key: String) : BrowserTurnAction

    data class Select(override val generation: String, val index: Int) : BrowserTurnAction

    data class Dialog(
        override val generation: String,
        val accept: Boolean,
        val promptText: String? = null,
    ) : BrowserTurnAction

    data class Back(override val generation: String) : BrowserTurnAction

    data class CloseTab(override val generation: String) : BrowserTurnAction
}

/** One part of his payment card, as `POST /browser-turn/card` takes it. [toString] never shows its value. */
@Serializable
class BrowserTurnCardPart(val part: Kind, val value: String) {
    @Serializable
    enum class Kind {
        @SerialName("number") Number,
        @SerialName("expiry") Expiry,
        @SerialName("code") Code,
        @SerialName("holder") Holder,
    }

    override fun toString(): String = "BrowserTurnCardPart($part)"
}

/** Request body for `POST /browser-turn/card`. */
@Serializable
class BrowserTurnCardWrite(
    val ref: String,
    val cardVersion: String,
    val parts: List<BrowserTurnCardPart>,
    val isTapped: Boolean? = null,
)

/** Response body from `POST /browser-turn/card`. */
@Serializable
class BrowserTurnCardFilled(val filled: List<BrowserTurnCardPart.Kind>)

/**
 * One guest cookie handed over from his computer for clean in-app checkout (`POST /browser-turn/handoff`).
 * Host-only cookies have no leading `.` in [domain]; domain cookies start with `.`. [toString] never shows its value.
 */
@Serializable
data class BrowserTurnCookie(
    val name: String,
    val value: String,
    val domain: String,
    val path: String,
    val expires: Double? = null,
    val httpOnly: Boolean? = null,
    val secure: Boolean? = null,
    val sameSite: String? = null,
) {
    override fun toString(): String = "BrowserTurnCookie($name, $domain, redacted)"
}

/** Response body from `POST /browser-turn/handoff`. [toString] never prints cookies. */
@Serializable
data class BrowserTurnHandoff(
    val url: String,
    val host: String,
    val cookies: List<BrowserTurnCookie> = emptyList(),
) {
    override fun toString(): String = "BrowserTurnHandoff($host, cookies=${cookies.size})"
}

@Serializable
private class BrowserTurnHandoffRequest(
    val ref: String,
    val cardVersion: String,
)

/** Sends one poll or action for an active browser turn (`POST /browser-turn`). Only a poll ends with its caller: his
 * computer may already have carried out an action. */
suspend fun LifeAPI.browserTurn(
    ref: String,
    cardVersion: String,
    action: BrowserTurnAction?,
    viewport: BrowserTurnViewport? = null,
): BrowserTurnAnswer =
    readable(
        phoneOnly(
            "/browser-turn",
            buildJsonObject {
                put("ref", ref)
                put("cardVersion", cardVersion)
                viewport?.let { vp ->
                    put(
                        "viewport",
                        buildJsonObject {
                            put("width", vp.width)
                            put("height", vp.height)
                        },
                    )
                }
                action?.let { act ->
                    put(
                        "action",
                        buildJsonObject {
                            put("generation", act.generation)
                            when (act) {
                                is BrowserTurnAction.Press -> {
                                    put("kind", "press")
                                    put("x", act.x)
                                    put("y", act.y)
                                }
                                is BrowserTurnAction.Drag -> {
                                    put("kind", "drag")
                                    put("fromX", act.fromX)
                                    put("fromY", act.fromY)
                                    put("toX", act.toX)
                                    put("toY", act.toY)
                                }
                                is BrowserTurnAction.Scroll -> {
                                    put("kind", "scroll")
                                    put("x", act.x)
                                    put("y", act.y)
                                    put("dx", act.dx)
                                    put("dy", act.dy)
                                }
                                is BrowserTurnAction.Text -> {
                                    put("kind", "text")
                                    put("text", act.text)
                                }
                                is BrowserTurnAction.Key -> {
                                    put("kind", "key")
                                    put("key", act.key)
                                }
                                is BrowserTurnAction.Select -> {
                                    put("kind", "select")
                                    put("index", act.index)
                                }
                                is BrowserTurnAction.Dialog -> {
                                    put("kind", "dialog")
                                    put("accept", act.accept)
                                    act.promptText?.let { put("promptText", it) }
                                }
                                is BrowserTurnAction.Back -> put("kind", "back")
                                is BrowserTurnAction.CloseTab -> put("kind", "closeTab")
                            }
                        },
                    )
                }
            },
            TURN_SECONDS,
            isSecret = true,
            endsWithCaller = action == null,
        ),
    )

/** Types his card into the handed-over browser turn, over the Mac link alone (`POST /browser-turn/card`). */
suspend fun LifeAPI.fillBrowserTurnCard(write: BrowserTurnCardWrite): Set<BrowserTurnCardPart.Kind> {
    val reply = exchange(
        "/browser-turn/card",
        LifeAPI.json.encodeToString(write),
        CARD_IDLE_SECONDS,
        isSecret = true,
        refusal = LINK_ONLY,
    )
    return when (reply.code) {
        200 -> runCatching { LifeAPI.json.decodeFromString<BrowserTurnCardFilled>(reply.text).filled.toSet() }
            .getOrElse { throw LifeError.Failed(CARD_NOT_FILLED) }
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(LINK_ONLY, 403)
        404 -> throw LifeError.Failed("Update Life on your computer to fill your card.", 404, needsUpdate = true)
        409 -> throw LifeError.Refused(reply.text.trim().ifEmpty { CARD_NOT_FILLED })
        else -> throw LifeError.Failed(CARD_NOT_FILLED, reply.code)
    }
}

/** Exports the checkout URL and sanitized guest cookies over the Mac link alone (`POST /browser-turn/handoff`). */
suspend fun LifeAPI.handoffBrowserTurn(ref: String, cardVersion: String): BrowserTurnHandoff {
    val reply = exchange(
        "/browser-turn/handoff",
        LifeAPI.json.encodeToString(BrowserTurnHandoffRequest(ref, cardVersion)),
        HANDOFF_SECONDS,
        isSecret = true,
        refusal = HANDOFF_LINK_ONLY,
        endsWithCaller = true,
    )
    return when (reply.code) {
        200 -> runCatching { LifeAPI.json.decodeFromString<BrowserTurnHandoff>(reply.text) }
            .getOrElse { throw LifeError.Failed(HANDOFF_FAILED) }
        401 -> throw LifeError.Failed(MCPClient.NOT_SIGNED_IN, 401, hasGone = false)
        403 -> throw LifeError.Failed(HANDOFF_LINK_ONLY, 403)
        404 -> throw LifeError.Failed("Update Life on your computer for in-app checkout.", 404, needsUpdate = true)
        409 -> throw LifeError.Refused(reply.text.trim().ifEmpty { HANDOFF_FAILED })
        else -> throw LifeError.Failed(HANDOFF_FAILED, reply.code)
    }
}

private const val TURN_SECONDS = 120L
private const val CARD_IDLE_SECONDS = 10L
private const val HANDOFF_SECONDS = 15L
private const val CARD_NOT_FILLED = "Your card wasn’t filled."
private const val LINK_ONLY = "Your computer fills your card only from a phone paired by its QR code."
private const val HANDOFF_FAILED = "Couldn’t open checkout on this phone."
private const val HANDOFF_LINK_ONLY = "Your computer hands checkout only to a phone paired by its QR code."
