package com.ericedouard.life.browserturn

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import com.ericedouard.life.signin.OnePasswordOtp
import com.ericedouard.life.signin.SignInApproval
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
) {
    @Serializable
    enum class Outcome {
        @SerialName("waiting") Waiting,
        @SerialName("solved") Solved,
        @SerialName("signedIn") SignedIn,
        @SerialName("approvalNeeded") ApprovalNeeded,
        @SerialName("codeNeeded") CodeNeeded,
        @SerialName("failed") Failed,
        @SerialName("unknown") Unknown,
    }
}

/** The active browser picture on his computer: base64 JPEG and its logical size in points. In memory alone. */
@Serializable
data class BrowserTurnView(val generation: String, val width: Double, val height: Double, val picture: String)

/** One action the owner sends in the picture's own points (`press` or `drag`). */
sealed interface BrowserTurnAction {
    val generation: String

    data class Press(override val generation: String, val x: Double, val y: Double) : BrowserTurnAction

    data class Drag(
        override val generation: String,
        val fromX: Double,
        val fromY: Double,
        val toX: Double,
        val toY: Double,
    ) : BrowserTurnAction
}

/** Sends one poll or action for an active browser turn (`POST /browser-turn`). */
suspend fun LifeAPI.browserTurn(ref: String, cardVersion: String, action: BrowserTurnAction?): BrowserTurnAnswer =
    readable(
        phoneOnly(
            "/browser-turn",
            buildJsonObject {
                put("ref", ref)
                put("cardVersion", cardVersion)
                action?.let { act ->
                    put(
                        "action",
                        buildJsonObject {
                            when (act) {
                                is BrowserTurnAction.Press -> {
                                    put("kind", "press")
                                    put("generation", act.generation)
                                    put("x", act.x)
                                    put("y", act.y)
                                }
                                is BrowserTurnAction.Drag -> {
                                    put("kind", "drag")
                                    put("generation", act.generation)
                                    put("fromX", act.fromX)
                                    put("fromY", act.fromY)
                                    put("toX", act.toX)
                                    put("toY", act.toY)
                                }
                            }
                        },
                    )
                }
            },
            TURN_SECONDS,
            isSecret = true,
        ),
    )

private const val TURN_SECONDS = 120L
