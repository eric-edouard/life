package com.ericedouard.life.signin

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.signin.SiteSignIns.Flow
import com.ericedouard.life.signin.SiteSignIns.Step
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/** A card's sign-in: his logins for that very site, saved on this phone or in 1Password, then the form for one he types.
 * `isPick`: no other answer of the card stands out. */
@Composable
fun SignInPart(
    card: RequestForOwner, option: Option, need: Need, held: Flow?, signIns: SiteSignIns, isOutOfReach: Boolean, isPick: Boolean, refresh: () -> Unit,
) {
    // A card that changed under his form closes it: he sees the new one before he types.
    val flow = held?.takeIf { it.isBusy || it.isDone || it.cardVersion == card.cardVersion }
    val isChoosing = !isOutOfReach && (flow == null || !flow.isBusy && !flow.isDone && flow.step == Step.Login)
    var tries by remember(card.ref) { mutableIntStateOf(0) }
    // Of this very card: another's logins are never offered on it.
    var found by remember(card.ref, card.cardVersion) { mutableStateOf(OnePasswordMatches()) }
    var hasLooked by remember(card.ref, card.cardVersion) { mutableStateOf(false) }
    var didResumeWaiting by remember(card.ref, card.cardVersion) { mutableStateOf(false) }
    // Read again after a try that failed: the login may have changed in 1Password.
    LaunchedEffect(card.ref, card.cardVersion, isChoosing, tries, flow?.said) {
        if (isChoosing) {
            signIns.matches(card.ref, refresh = tries > 0 || flow?.said != null)?.let {
                found = it
                if (!didResumeWaiting && it.waiting != null) {
                    didResumeWaiting = true
                    signIns.resumeWaiting(card, it.waiting)
                }
            }
        }
        hasLooked = true
    }
    var kept by remember(card.ref, card.cardVersion) { mutableStateOf(emptyList<SavedLogin>()) }
    var imports by remember { mutableIntStateOf(0) }
    var importSaid by remember(card.ref) { mutableStateOf<String?>(null) }
    val bringLogins = rememberLoginImport(signIns.saved, onProblem = { importSaid = it }) { outcome, isFile ->
        importSaid = loginImportSummary(outcome, isFile).toList().filter { it.isNotEmpty() }.joinToString(". ")
        imports++
    }
    LaunchedEffect(card.ref, card.cardVersion, isChoosing, flow?.said, imports) { if (isChoosing) kept = signIns.saved.matching(need.url) }
    val picks = found.matches.size + kept.size
    // A login he taps, or goes to bring, ends the one he was typing.
    var taps by remember(card.ref) { mutableIntStateOf(0) }
    var staySignedIn by remember(card.ref) { mutableStateOf(false) }
    if (isChoosing) {
        // Their names are his, offered before any form is open.
        if (picks > 0 && flow == null) OutOfRecents()
        // The site, before a tap signs him in to it: the form says it below, once open.
        if (flow == null && picks > 0) {
            val headingText = if (need.interactive == true) "Sign in to act on ${need.signInSite}" else "Sign in to ${need.signInSite}"
            BasicText(headingText, Modifier.semantics { heading() }, style = heading(Brand.current.ink))
        }
        if (flow == null && need.interactive == true) {
            BasicText("Signing in lets Life act on ${need.signInSite} for this task.", style = small(Brand.current.muted))
        }
        kept.forEach { login ->
            Pill(login.words, primary = isPick && flow == null && picks == 1, Modifier.fillMaxWidth()) {
                taps++
                signIns.signInWith(card, need, login, staySignedIn)
            }
        }
        found.matches.forEach { match ->
            Pill(match.words, primary = isPick && flow == null && picks == 1, Modifier.fillMaxWidth()) {
                taps++
                signIns.signInWith(card, match, staySignedIn)
            }
        }
        if (picks > 0 && flow == null) {
            SwitchRow("Stay signed in on your computer", isOn = staySignedIn, isEnabled = !isOutOfReach, isInset = false) {
                staySignedIn = it
            }
        }
        found.error?.let {
            BasicText(it, style = small(Brand.current.flag))
            Pill("Try again", primary = false) { tries++ }
        }
    }
    if (flow != null) key(taps) {
        SignInForm(
            card.ref,
            need,
            flow,
            signIns,
            isOutOfReach,
            refresh,
            staySignedIn = staySignedIn,
            onStaySignedInChange = { staySignedIn = it },
        )
        // Nothing saved for this site: his password app may have it. What he brings is offered above at once.
        if (isChoosing && hasLooked && picks == 0) Pill("Bring it from your password app", primary = false, Modifier.fillMaxWidth()) {
            taps++
            bringLogins()
        }
        importSaid?.let { BasicText(it, style = small(Brand.current.muted)) }
    }
    else if (!isOutOfReach) {
        Pill(option.label, primary = isPick && picks == 0, Modifier.fillMaxWidth()) { signIns.open(card) }
    }
}
