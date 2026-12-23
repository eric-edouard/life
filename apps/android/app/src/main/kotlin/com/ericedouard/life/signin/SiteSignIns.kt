package com.ericedouard.life.signin

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.OnePasswordMatch
import com.ericedouard.life.connector.OnePasswordMatches
import com.ericedouard.life.connector.SiteSignInAnswer
import com.ericedouard.life.connector.SiteSignInAnswer.Outcome
import com.ericedouard.life.connector.enterSignInCode
import com.ericedouard.life.connector.signIn
import com.ericedouard.life.connector.signInMatches
import com.ericedouard.life.connector.signInWithOnePassword
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The sign-ins he has open on cards, for as long as the app lives: he may leave to read a code and come back to it (the
 * iPhone's `SiteSignIn.Flow`). What he types is never here: it is given to one request and nothing repeats it.
 */
class SiteSignIns(
    /** Life under that pairing. */
    private val life: (pairingId: String) -> LifeAPI,
    /** The pairing held now; null when not paired. */
    private val pairing: () -> String?,
    private val scope: CoroutineScope,
    /** Keeps the app running until no step does, though he left it. */
    private val stayAwake: () -> Unit,
) {
    enum class Step { Login, Code }

    /** One card's sign-in: every step goes to the pairing it was opened under, for the very card he saw, or nowhere. */
    data class Flow(
        val pairingId: String, val cardVersion: String, val step: Step = Step.Login, val isBusy: Boolean = false,
        /** What came of his last try, when it did not sign him in. */
        val said: String? = null,
        val isSignedIn: Boolean = false,
    )

    private val held = MutableStateFlow(emptyMap<String, Flow>())
    /** By card. */
    val flows: StateFlow<Map<String, Flow>> get() = held

    fun open(card: RequestForOwner) {
        val pairingId = pairing() ?: return
        held.update { if (it[card.ref]?.isBusy == true) it else it + (card.ref to Flow(pairingId, card.cardVersion)) }
    }

    /** The pairing ended. */
    fun forget() { held.value = emptyMap() }

    /** The card is off his screen: one that ended is over. */
    fun left(ref: String) = held.update { if (it[ref]?.isSignedIn == true) it - ref else it }

    fun startOver(ref: String) = change(ref) { if (it.isBusy) it else it.copy(step = Step.Login, said = null) }

    fun signIn(ref: String, account: String?, password: String) {
        take(ref) { signIn(ref, it.cardVersion, account, password) }
    }

    fun enterCode(ref: String, code: String) {
        take(ref) { enterSignInCode(ref, code) }
    }

    /** His tap on one of 1Password's logins for the card. */
    fun signInWith(card: RequestForOwner, match: OnePasswordMatch) {
        open(card)
        take(card.ref) { signInWithOnePassword(card.ref, it.cardVersion, match) }
    }

    /** 1Password's logins for the card, kept by whoever drew them and nowhere else; null when not paired. */
    suspend fun matches(ref: String, refresh: Boolean): OnePasswordMatches? = pairing()?.let {
        try {
            life(it).signInMatches(ref, refresh)
        } catch (e: LifeError) {
            // Stopped here, as he left the card.
            currentCoroutineContext().ensureActive()
            OnePasswordMatches(error = e.reason)
        }
    }

    private fun take(ref: String, step: suspend LifeAPI.(Flow) -> SiteSignInAnswer) {
        val flow = held.value[ref]?.takeIf { !it.isBusy && !it.isSignedIn } ?: return
        change(ref) { it.copy(isBusy = true, said = null) }
        scope.launch {
            stayAwake()
            val ended = try {
                flow.after(life(flow.pairingId).step(flow))
            } catch (e: LifeError) {
                flow.after(e)
            }
            // Another pairing's sign-in on a card of the same name is not this one.
            change(ref) { if (it.pairingId == flow.pairingId) ended else it }
        }
    }

    private fun Flow.after(answer: SiteSignInAnswer): Flow {
        val why = answer.why.replaceFirstChar(Char::uppercase).ifEmpty { "The site didn’t sign you in." }
        return when (answer.outcome) {
            Outcome.SignedIn -> copy(isSignedIn = true)
            // The first ask for a code is no failure: the step says it.
            Outcome.CodeNeeded -> copy(step = Step.Code, said = why.takeIf { step == Step.Code })
            Outcome.Failed, Outcome.Unknown -> copy(step = Step.Login, said = why)
        }
    }

    private fun Flow.after(error: LifeError): Flow = when {
        error == LifeError.Unreachable -> copy(said = "Your computer didn’t answer. If it did sign in, this card closes by itself.")
        // Refused: his computer holds no sign-in for that code any more.
        error is LifeError.Failed && error.hasGone -> copy(step = Step.Login, said = error.reason.replaceFirstChar(Char::uppercase))
        else -> copy(said = error.reason)
    }

    private fun change(ref: String, next: (Flow) -> Flow) = held.update { flows -> flows[ref]?.let { flows + (ref to next(it)) } ?: flows }
}
