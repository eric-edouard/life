package com.ericedouard.life.signin

import com.ericedouard.life.browserturn.OnePasswordOtp

import com.ericedouard.life.browserturn.SignInApproval

import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.browserturn.BrowserTurnAction
import com.ericedouard.life.browserturn.BrowserTurnAnswer
import com.ericedouard.life.browserturn.BrowserTurnView
import com.ericedouard.life.browserturn.browserTurn
import com.ericedouard.life.browserturn.endsBrowserTurn
import com.ericedouard.life.browserturn.notLanded
import com.ericedouard.life.browserturn.unlessHeActs
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.signin.SiteSignInAnswer.Outcome
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The sign-ins he has open on cards, for as long as the app lives: he may leave to read a code and come back to it (the
 * iPhone's `SiteSignIn.Flow`). What he types is never here: it is given to one request, which nothing repeats, and to
 * `saved`, which holds it for his Save alone.
 */
class SiteSignIns(
    /** Life under that pairing. */
    private val life: (pairingId: String) -> LifeAPI,
    /** The pairing held now; null when not paired. */
    private val pairing: () -> String?,
    private val scope: CoroutineScope,
    val saved: SavedLogins,
    /** Keeps the app running until no step does, though he left it. */
    private val stayAwake: () -> Unit,
) {
    enum class Step { Login, Approval, Captcha, Code }

    /** One card's sign-in: every step goes to the pairing it was opened under, for the very card he saw, or nowhere. */
    data class Flow(
        val pairingId: String, val cardVersion: String, val step: Step = Step.Login, val isBusy: Boolean = false,
        /** What came of his last try, when it did not sign him in. */
        val said: String? = null,
        val approval: SignInApproval? = null,
        val onePasswordOtp: OnePasswordOtp? = null,
        /** Signed in, or a public page's CAPTCHA solved. */
        val isDone: Boolean = false,
        /** The browser turn's last picture; null until the first look comes back. */
        val view: BrowserTurnView? = null,
        /** His presses and drags not answered yet, the first one on its way, strictly in order. */
        val actions: List<BrowserTurnAction> = emptyList(),
        /** A look his computer takes longer over: the site is checking what he did. */
        val isChecking: Boolean = false,
        /** What he did never reached the picture: said until his next one does, or the picture is another. */
        val notLanded: String? = null,
    )

    private val held = MutableStateFlow(emptyMap<String, Flow>())
    /** By card. */
    val flows: StateFlow<Map<String, Flow>> get() = held

    /** `step`: a public page's CAPTCHA, the whole of its card, is its first. */
    fun open(card: RequestForOwner, step: Step = Step.Login) {
        val pairingId = pairing() ?: return
        held.update { if (it[card.ref]?.isBusy == true) it else it + (card.ref to Flow(pairingId, card.cardVersion, step)) }
    }

    /** The pairing ended. */
    fun forget() {
        held.value = emptyMap()
        saved.drop()
    }

    /** The card is off his screen: one that ended is over. */
    fun left(ref: String) = held.update { if (it[ref]?.isDone == true) it - ref else it }

    fun startOver(ref: String) {
        saved.drop(ref)
        change(ref) { if (it.isBusy) it else it.onStep(Step.Login, null) }
    }

    /** `account`: only one he changed from the card's. */
    fun signIn(ref: String, need: Need, account: String?, password: String, staySignedIn: Boolean = false) {
        take(ref, before = { saved.began(ref, need.url, account ?: need.signInAccount, password) }) {
            signIn(ref, it.cardVersion, account, password, staySignedIn)
        }
    }

    fun enterCode(ref: String, code: String) {
        take(ref) { enterSignInCode(ref, code) }
    }

    fun enterOnePasswordCode(ref: String, otp: OnePasswordOtp) {
        change(ref) { it.copy(onePasswordOtp = null) }
        take(ref) { flow -> enterOnePasswordCode(ref, flow.cardVersion, otp) }
    }

    fun approve(ref: String, approval: SignInApproval) {
        take(ref) { flow -> approveSignIn(ref, flow.cardVersion, approval) }
    }

    /** His press at `x`, `y` of the browser turn's picture. */
    fun pressBrowserTurn(ref: String, x: Double, y: Double) = change(ref) { flow ->
        flow.view?.let { flow.copy(actions = flow.actions + BrowserTurnAction.Press(it.generation, x, y)) } ?: flow
    }

    /** His drag from `(fromX, fromY)` to `(toX, toY)` of the browser turn's picture. */
    fun dragBrowserTurn(ref: String, fromX: Double, fromY: Double, toX: Double, toY: Double) = change(ref) { flow ->
        flow.view?.let {
            flow.copy(actions = flow.actions + BrowserTurnAction.Drag(it.generation, fromX, fromY, toX, toY))
        } ?: flow
    }

    /** The look at a browser turn on its way: one at a time, finished though he leaves the card. */
    private var looking: Job? = null

    /** Follows card `ref`'s browser turn while it is on his screen, about once a second and at once after each action, until it goes on. */
    suspend fun followBrowserTurn(ref: String) {
        looking?.join()
        while (true) {
            val flow = held.value[ref]?.takeIf { it.step == Step.Captcha } ?: return
            scope.launch { look(ref, flow, flow.actions.firstOrNull()) }.also { looking = it }.join()
            withTimeoutOrNull(LOOK_EVERY_MS) { held.first { flows -> flows[ref].let { it?.step != Step.Captcha || it.actions.isNotEmpty() } } }
        }
    }

    private suspend fun look(ref: String, flow: Flow, action: BrowserTurnAction?) = coroutineScope {
        val slow = launch {
            delay(CHECKS_AFTER_MS)
            change(ref) { it.copy(isChecking = true) }
        }
        suspend fun ask() = life(flow.pairingId).browserTurn(ref, flow.cardVersion, action)
        val next: (Flow) -> Flow = try {
            val answer = if (action != null) ask() else unlessHeActs({ held.first { it[ref]?.actions?.isNotEmpty() == true } }) { ask() };
            // Null, given up for what he did: no news of the page, nor of the connection.
            { if (answer == null) it else it.afterTurn(answer, action) }
        } catch (e: LifeError) {
            { if (e.endsBrowserTurn) it.onStep(Step.Login, e.reason.replaceFirstChar(Char::uppercase)) else it.copy(said = e.reason) }
        }
        slow.cancelAndJoin()
        // He started over, or paired again: what comes back late is not for this form.
        if (held.value[ref]?.let { it.pairingId == flow.pairingId && it.step == Step.Captcha } != true) return@coroutineScope
        change(ref) { now ->
            val ended = next(now)
            val left = if (action == null) ended.actions else ended.actions.drop(1)
            ended.copy(actions = left.filter { it.generation == ended.view?.generation }, isChecking = false)
        }
        held.value[ref]?.let { settle(ref, it) }
    }

    /** Signed in, what he typed may be saved; a code or a CAPTCHA he is asked for keeps it waiting. */
    private suspend fun settle(ref: String, ended: Flow) {
        if (ended.isDone) saved.signedIn(ref) else if (ended.step == Step.Login) saved.drop(ref)
    }

    /** His tap on one of 1Password's logins for the card. */
    fun signInWith(card: RequestForOwner, match: OnePasswordMatch, staySignedIn: Boolean = false) {
        open(card)
        take(card.ref, before = { saved.drop() }) { signInWithOnePassword(card.ref, it.cardVersion, match, staySignedIn) }
    }

    /** His tap on a login saved on this phone, for the card's very site: his check, then the form's own path. */
    fun signInWith(card: RequestForOwner, need: Need, login: SavedLogin, staySignedIn: Boolean = false) {
        if (siteOf(need.url) != login.site) return
        open(card)
        val opened = held.value[card.ref]?.takeIf { !it.isBusy } ?: return
        scope.launch {
            val read = saved.read(login)
            // Meanwhile the card or the pairing may be another: its password goes nowhere.
            held.value[card.ref]?.takeIf { !it.isBusy && it.pairingId == opened.pairingId && it.cardVersion == opened.cardVersion } ?: return@launch
            when (read) {
                is SavedLogins.Read.Not -> change(card.ref) { it.copy(said = read.why) }
                is SavedLogins.Read.Password -> take(card.ref, before = { saved.drop() }) {
                    signIn(card.ref, it.cardVersion, login.account.takeIf { account -> account != need.signInAccount }, read.words, staySignedIn)
                }
            }
        }
    }

    /** Resumes an already-waiting code or CAPTCHA step on `card` (for example from automatic sign-in). */
    fun resumeWaiting(card: RequestForOwner, waiting: SiteSignInAnswer) {
        open(card)
        change(card.ref) { flow ->
            if (flow.step == Step.Login && !flow.isBusy && !flow.isDone) flow.after(waiting) else flow
        }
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

    private fun take(ref: String, before: () -> Unit = {}, step: suspend LifeAPI.(Flow) -> SiteSignInAnswer) {
        val flow = held.value[ref]?.takeIf { !it.isBusy && !it.isDone } ?: return
        before()
        change(ref) { it.copy(isBusy = true, said = null) }
        scope.launch {
            stayAwake()
            val ended = try {
                flow.after(life(flow.pairingId).step(flow))
            } catch (e: LifeError) {
                flow.after(e)
            }
            // Another pairing's sign-in on a card of the same name is not this one.
            if (held.value[ref]?.pairingId != flow.pairingId) return@launch
            change(ref) { if (it.pairingId == flow.pairingId) ended else it }
            settle(ref, ended)
        }
    }

    private fun Flow.after(answer: SiteSignInAnswer): Flow {
        val why = answer.why.replaceFirstChar(Char::uppercase).ifEmpty { "The site didn’t sign you in." }
        return when (answer.outcome) {
            Outcome.SignedIn -> onStep(Step.Login, null).copy(isDone = true, approval = null, onePasswordOtp = null)
            Outcome.ApprovalNeeded -> awaitApproval(answer.approval, why)
            // The first ask for a code is no failure: the step says it.
            Outcome.CodeNeeded -> onStep(Step.Code, why.takeIf { step == Step.Code }).copy(approval = null, onePasswordOtp = answer.onePasswordOtp)
            Outcome.CaptchaNeeded -> onStep(Step.Captcha, null).copy(approval = null)
            Outcome.Failed, Outcome.Unknown -> onStep(Step.Login, why).copy(approval = null, onePasswordOtp = null)
        }
    }

    private fun Flow.awaitApproval(request: SignInApproval?, explanation: String?) =
        if (request == null) onStep(Step.Login, "The approval details are missing. Start again.")
        else onStep(Step.Approval, explanation).copy(approval = request)

    private fun Flow.afterTurn(answer: BrowserTurnAnswer, sent: BrowserTurnAction?): Flow {
        val why = answer.why.replaceFirstChar(Char::uppercase).ifEmpty { "The site didn’t sign you in." }
        return when (answer.outcome) {
            BrowserTurnAnswer.Outcome.SignedIn, BrowserTurnAnswer.Outcome.Solved -> onStep(Step.Login, null).copy(isDone = true)
            BrowserTurnAnswer.Outcome.ApprovalNeeded -> awaitApproval(answer.approval, null)
            BrowserTurnAnswer.Outcome.CodeNeeded -> onStep(Step.Code, null).copy(onePasswordOtp = answer.onePasswordOtp)
            BrowserTurnAnswer.Outcome.Waiting -> copy(
                step = Step.Captcha, said = null, view = answer.view ?: view,
                notLanded = answer.notLanded(sent, if (sent == null) actions else actions.drop(1), view?.generation, notLanded),
            )
            BrowserTurnAnswer.Outcome.Closed, BrowserTurnAnswer.Outcome.TimedOut,
            BrowserTurnAnswer.Outcome.Failed, BrowserTurnAnswer.Outcome.Unknown -> onStep(Step.Login, why)
        }
    }

    /** On another step, with no browser turn picture any more. */
    private fun Flow.onStep(step: Step, said: String?) =
        copy(
            step = step,
            said = said,
            approval = if (step == Step.Approval) approval else null,
            onePasswordOtp = if (step == Step.Code) onePasswordOtp else null,
            view = null,
            actions = emptyList(),
            isChecking = false,
            notLanded = null,
        )

    private fun Flow.after(error: LifeError): Flow = when {
        error == LifeError.Unreachable -> copy(said = "Your computer didn’t answer. If it did sign in, this card closes by itself.")
        // Refused: his computer holds no sign-in for that code any more.
        error is LifeError.Failed && error.hasGone -> copy(step = Step.Login, approval = null, onePasswordOtp = null, said = error.reason.replaceFirstChar(Char::uppercase))
        else -> copy(said = error.reason)
    }

    private fun change(ref: String, next: (Flow) -> Flow) = held.update { flows -> flows[ref]?.let { flows + (ref to next(it)) } ?: flows }

    private companion object {
        const val LOOK_EVERY_MS = 1_000L
        const val CHECKS_AFTER_MS = 2_000L
    }
}
