package com.ericedouard.life.settings

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.answerNetworkSignIn
import com.ericedouard.life.connector.startNetworkSignIn
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

private val SECRETS = setOf("password", "passcode", "token", "secret")

/** One step of signing in to a messaging network, as his computer's bridge asks it. */
@Serializable data class SignInStep(
    val loginId: String, val stepId: String, val type: Kind = Kind.Unknown,
    val instructions: String? = null,
    /** Another way to sign in (`qr` or `phone`). */
    val fallbackFlow: String? = null,
    val fields: List<Field> = emptyList(),
    val display: Display? = null,
) {
    @Serializable enum class Kind(val wire: String) {
        /** The network's own keys: a step of the computer alone. */
        @SerialName("app_keys") AppKeys("app_keys"),
        /** The site's own sign-in page. */
        @SerialName("cookies") Site("cookies"),
        /** Something to show while his computer waits for the network. */
        @SerialName("display_and_wait") Wait("display_and_wait"),
        @SerialName("user_input") Form("user_input"),
        @SerialName("unknown") Unknown("unknown"),
    }

    @Serializable data class Field(val id: String, val name: String, val type: String? = null, val description: String? = null) {
        val kind: Kind
            get() {
                val wireType = type.orEmpty().lowercase()
                val fieldId = id.lowercase()
                // Secret IDs always mask even when the wire type is generic "text"; otherwise explicit wire type wins over id fallback.
                return when {
                    wireType in SECRETS || fieldId in SECRETS -> Kind.Secret
                    wireType == "email" -> Kind.Email
                    wireType == "phone_number" -> Kind.Phone
                    wireType == "2fa_code" -> Kind.Code
                    wireType.isEmpty() && fieldId == "email" -> Kind.Email
                    wireType.isEmpty() && fieldId.startsWith("phone") -> Kind.Phone
                    wireType.isEmpty() && fieldId == "2fa_code" -> Kind.Code
                    else -> Kind.Text
                }
            }

        enum class Kind { Secret, Email, Phone, Code, Text }
    }

    @Serializable data class Display(val type: Kind = Kind.Unknown, val data: String? = null) {
        @Serializable enum class Kind {
            @SerialName("code") Code,
            @SerialName("emoji") Emoji,
            @SerialName("nothing") Nothing,
            @SerialName("qr") Qr,
            @SerialName("unknown") Unknown,
        }
    }

    /** How to use what it shows, worded for this phone where the bridge's own words assume a computer. */
    fun words(network: String): String? = when (network to display?.type) {
        "whatsapp" to Display.Kind.Code ->
            "Copy this code, then open WhatsApp → the menu → Linked devices → Link a device → Link with phone number instead."
        "whatsapp" to Display.Kind.Qr -> "Scan this code from WhatsApp on another phone (Linked devices → Link a device)."
        "telegram" to Display.Kind.Qr -> "Scan this code from Telegram on another phone (Settings → Devices → Link Desktop Device)."
        else -> instructions?.takeIf { it.isNotEmpty() }
    }
}

/** What Life answers to a step. */
sealed interface SignInReply {
    data object Done : SignInReply
    data class Next(val step: SignInStep) : SignInReply
    /** The network hasn't confirmed yet: the same wait is asked again. */
    data object StillWaiting : SignInReply
}

/** The messenger's own app on this phone, where the code shown is typed. */
fun appOf(network: String): String? = when (network) {
    "whatsapp" -> "com.whatsapp"
    "telegram" -> "org.telegram.messenger"
    "line" -> "jp.naver.line.android"
    else -> null
}

fun otherWay(flow: String): String = when (flow) {
    "qr" -> "Use QR code instead"
    "phone" -> "Use phone number instead"
    else -> "Try another way"
}

/**
 * Signs in to one messaging network step by step, from its page alone (the iPhone's `NetworkReconnectStore`). What he
 * types is held here in memory until it is sent, once; it is never written down, and only he sends it again. The app
 * holds one, so a turned screen loses nothing. Used from the main thread.
 */
class NetworkSignIn(private val api: () -> LifeAPI?, private val scope: CoroutineScope, private val signedIn: () -> Unit) {
    sealed interface Phase {
        data object Idle : Phase
        data object Starting : Phase
        data class Form(val step: SignInStep, val isSending: Boolean = false) : Phase
        data class Waiting(val step: SignInStep) : Phase
        data object Done : Phase
        /** `wait`: what his computer may still be waiting for, asked again as he comes back. */
        data class Failed(val why: String, val wait: SignInStep? = null) : Phase
    }

    var phase by mutableStateOf<Phase>(Phase.Idle)
        private set
    /** What he types, by field. */
    var typed by mutableStateOf<Map<String, TextFieldState>>(emptyMap())
        private set

    private var network: String? = null
    /** The page it goes on for: the last one opened. */
    private var visit: Any? = null
    private var job: Job? = null

    /** Its page opened, `visit` this once: it starts, or goes on after a turned screen. */
    fun open(network: String, visit: Any) {
        val goesOn = this.network == network && phase != Phase.Idle
        if (!goesOn) forget()
        this.visit = visit
        if (goesOn) return
        this.network = network
        start()
    }

    /** From the beginning, by the way Life prefers or the one he chose. */
    fun start(flow: String? = null) = begin(Phase.Starting) { api, network -> api.startNetworkSignIn(network, flow) }

    /** His tap on Continue: what he typed leaves the phone, and the fields. */
    fun submit() {
        val step = (phase as? Phase.Form)?.takeIf { !it.isSending }?.step ?: return
        val answers = step.fields.associate { it.id to typed[it.id]?.text?.toString().orEmpty() }
        if (answers.values.any { it.isBlank() }) return
        begin(Phase.Form(step, isSending = true)) { api, network -> api.answerNetworkSignIn(network, step, answers) }
    }

    /** His tap on Try again. */
    fun tryAgain() = if ((phase as? Phase.Failed)?.wait == null) start() else cameBack()

    /** He came back to the app, from the messenger maybe: a wait that broke meanwhile goes on. */
    fun cameBack() {
        val step = (phase as? Phase.Failed)?.wait ?: return
        begin(Phase.Waiting(step)) { api, network -> api.answerNetworkSignIn(network, step, emptyMap()) }
    }

    /** He left the page: nothing goes on, and nothing he typed stays. A page that closes after another opened stops nothing. */
    fun stop(visit: Any) {
        if (this.visit === visit) forget()
    }

    private fun forget() {
        job?.cancel()
        job = null
        network = null
        visit = null
        typed = emptyMap()
        phase = Phase.Idle
    }

    private fun begin(shown: Phase, first: suspend (LifeAPI, String) -> SignInReply) {
        val network = network ?: return
        job?.cancel()
        typed = emptyMap()
        val api = api()
        if (api == null) {
            phase = Phase.Failed(LifeError.NotPaired.reason)
            return
        }
        phase = shown
        job = scope.launch(start = CoroutineStart.UNDISPATCHED) { run(api, network, first) }
    }

    private suspend fun run(api: LifeAPI, network: String, first: suspend (LifeAPI, String) -> SignInReply) {
        var ask = first
        var hasRetried = false
        while (true) {
            val reply = try {
                ask(api, network)
            } catch (e: LifeError) {
                val wait = (phase as? Phase.Waiting)?.step
                // Only a wait is asked again by itself: it carries nothing of his.
                if (wait != null && e.isOfTheWay && !hasRetried) {
                    hasRetried = true
                    delay(RETRY_MILLIS)
                    continue
                }
                phase = Phase.Failed(words(e), wait.takeIf { e.isOfTheWay })
                return
            }
            hasRetried = false
            // Another Life is paired: this sign-in was not its own.
            if (this.api()?.pairingId != api.pairingId) return forget()
            val step = when (reply) {
                SignInReply.Done -> {
                    phase = Phase.Done
                    return signedIn()
                }
                is SignInReply.Next -> reply.step
                SignInReply.StillWaiting -> (phase as? Phase.Waiting)?.step
            }
            if (step == null) {
                phase = Phase.Failed("Life’s sign-in answer can’t be read.")
                return
            }
            when (step.type) {
                SignInStep.Kind.Wait -> {
                    phase = Phase.Waiting(step)
                    ask = { waited, of -> waited.answerNetworkSignIn(of, step, emptyMap()) }
                }
                SignInStep.Kind.Form -> {
                    typed = step.fields.associate { it.id to TextFieldState() }
                    phase = Phase.Form(step)
                    return
                }
                SignInStep.Kind.Site -> {
                    phase = Phase.Failed("This network signs in on its own site, which isn’t on Android yet. Sign in on your computer.")
                    return
                }
                SignInStep.Kind.AppKeys, SignInStep.Kind.Unknown -> {
                    phase = Phase.Failed("This sign-in step needs a newer Life app. Update Life, then try again.")
                    return
                }
            }
        }
    }

    /** His computer wasn't reached, or the answer was lost on the way. */
    private val LifeError.isOfTheWay
        get() = this is LifeError.StreamDropped || this is LifeError.Unreachable || this is LifeError.TimedOut || this is LifeError.Failed && isGateways

    private fun words(e: LifeError): String = if (e.isOfTheWay) "Your computer isn’t answering right now. Try again." else e.reason.removePrefix("Not done: ")

    private companion object {
        const val RETRY_MILLIS = 1_000L
    }
}
