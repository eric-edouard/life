package com.ericedouard.life.settings.lives

import android.app.Activity
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.answers.Party
import com.ericedouard.life.pairing.scanQrCode
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingField
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.thread.shareAnswerText
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.QrCode
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.qrSquares
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Connecting someone's Life with his, one step at a time (the iPhone's `ConnectLifeSheet`). */
@Composable
internal fun ConnectLifeSteps(scene: LivesScene, person: Party?, hasCode: Boolean) {
    val flow = remember { ConnectFlow(scene.model, person, hasCode) }
    val scope = rememberCoroutineScope()
    val typedName = rememberTextFieldState()
    val instructions = rememberTextFieldState()
    val ownName = scene.called ?: typedName.text.trim().toString()
    LaunchedEffect(Unit) { scene.loadPeople() }
    AnimatedContent(flow.step, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "step") { step ->
        Column(Modifier.fillMaxWidth()) {
            when (step) {
                ConnectFlow.Step.Promise -> Promise(scene, flow, ownName, typedName) { scope.launch { flow.makeInvite(ownName) } }
                ConnectFlow.Step.Who -> WhoIsIt(scene, flow.inviter) { party, name -> scope.launch { flow.pick(party, name, ownName) } }
                ConnectFlow.Step.Invite -> InviteStep(scene, flow) { scope.launch { flow.makeInvite(ownName) } }
                ConnectFlow.Step.Enter -> EnterCode(scene, flow)
                ConnectFlow.Step.Confirm -> {
                    Head("Is this your ${flow.who}?", "This invite is from ${flow.inviter.orEmpty()}’s Life.") {
                        LifePicture(scene, flow.who, flow.picked, LifeLink.Apart)
                    }
                    LifePill("Yes, that’s ${flow.who}", primary = true) { flow.go(ConnectFlow.Step.Choice) }
                    LifePill("Someone else", primary = false) { flow.go(ConnectFlow.Step.Who) }
                }
                ConnectFlow.Step.Choice -> {
                    LifePicture(scene, flow.who, flow.picked, if (flow.trust == LifeTrust.Direct) LifeLink.Direct else LifeLink.Asks)
                    LifeTrustChoice(flow.who, flow.trust) { flow.trust = it }
                    Said("You can change this any time.")
                    AnimatedVisibility(flow.trust == LifeTrust.Direct) {
                        SettingField(
                            instructions, "Anything to keep back? Say it here.",
                            dictationHost = scene.dictationHost, dictationTarget = "life-instructions:new",
                        )
                    }
                    OwnName(scene, typedName)
                    flow.failure?.let { Said(it, isProblem = true) }
                    LifePill(if (flow.isBusy) "Connecting…" else "Connect", primary = true, ownName.isNotEmpty() && !flow.isBusy && !scene.isOutOfReach) {
                        scope.launch { flow.join(ownName, instructions.text.toString()) }
                    }
                }
                ConnectFlow.Step.Connected -> {
                    Head("Connected", "Try asking: “When is ${flow.who} free on Sunday?”") {
                        LifePicture(scene, flow.who, flow.picked, LifeLink.Joined)
                    }
                    LifePill("Done", primary = true, act = scene.back)
                }
            }
        }
    }
}

@Composable
private fun Head(title: String, lead: String, picture: @Composable () -> Unit = {}) {
    picture()
    BasicText(title, Modifier.inset.padding(vertical = 4.dp).semantics { heading() }, style = headline(Brand.current.ink))
    Said(lead, isLarge = true)
}

/** Asked only when Life doesn't have it. */
@Composable
private fun OwnName(scene: LivesScene, typed: TextFieldState) {
    if (scene.called == null) SettingField(typed, "Your name, as they will see it", isOneLine = true)
}

@Composable
private fun Promise(scene: LivesScene, flow: ConnectFlow, ownName: String, typedName: TextFieldState, invite: () -> Unit) {
    Head("Connect with ${flow.who}", "Their Life and yours can ask each other questions.") { LifePicture(scene, flow.name, flow.picked, LifeLink.Apart) }
    Point("You choose what yours answers", "It asks you first until you change that.")
    Point("You can read every answer", "In History, any time.")
    Point("Nobody opens your Life", "Not your chats, your voice or your memory.")
    Point("Stop whenever you like", "Pause or disconnect in one tap.")
    OwnName(scene, typedName)
    flow.failure?.let { Said(it, isProblem = true) }
    LifePill(if (flow.isBusy) "Making an invite…" else "Make an invite", primary = true, ownName.isNotEmpty() && !flow.isBusy && !scene.isOutOfReach) {
        if (flow.name == null) flow.go(ConnectFlow.Step.Who) else invite()
    }
    LifePill("I have a code", primary = false) { flow.go(ConnectFlow.Step.Enter) }
}

@Composable
private fun Point(title: String, detail: String) = PlainRow(title, detail, leading = {
    Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(18.dp), tint = Brand.current.ink)
})

/** The invite as a code to scan, and as words to send. */
@Composable
private fun ColumnScope.InviteStep(scene: LivesScene, flow: ConnectFlow, renew: () -> Unit) {
    val invite = flow.invite ?: return
    if (flow.hasRunOut) {
        Head("The code ran out", "Nothing was connected. Codes work for 5 minutes.") { LifePicture(scene, flow.name, flow.picked, LifeLink.Apart) }
        flow.failure?.let { Said(it, isProblem = true) }
        LifePill(if (flow.isBusy) "Getting a new code…" else "Get a new code", primary = true, !flow.isBusy && !scene.isOutOfReach, act = renew)
        return
    }
    WhileInFront { flow.watch() }
    val context = LocalContext.current
    Head("Invite ${flow.who}", "They scan this in Life, or paste what you send.") { LifePicture(scene, flow.name, flow.picked, LifeLink.Trying) }
    val squares = remember(invite) { qrSquares(invite.token) }
    Column(Modifier.align(Alignment.CenterHorizontally).widthIn(max = 232.dp).padding(vertical = 12.dp), Arrangement.spacedBy(12.dp)) {
        squares?.let { QrCode(it, "Invite code to scan") }
        Countdown(invite)
    }
    Row(Modifier.inset.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { LifePill("Send it", primary = true) { shareAnswerText(context, message(invite.token)) } }
        CopyButton(invite.token, "Copy invite", isSecret = true)
    }
    Said("Works once, for 5 minutes. This page notices when it’s used.")
}

private fun message(token: String) =
    "Connect your Life with mine. In Life, open Settings, Privacy, Connected Lives, tap “I have a code” and paste this:\n\n$token"

/** How long an invite still works, as a bar that shrinks. */
@Composable
private fun Countdown(invite: LifeInvite) {
    fun share() = ((invite.expiresAt.toEpochMilli() - Instant.now().toEpochMilli()) / (LifeInvite.SECONDS * 1_000f)).coerceIn(0f, 1f)
    var left by remember(invite) { mutableStateOf(share()) }
    LaunchedEffect(invite) {
        while (left > 0f) {
            delay(1_000)
            left = share()
        }
    }
    val brand = Brand.current
    val shape = RoundedCornerShape(50)
    Box(Modifier.fillMaxWidth().height(4.dp).background(brand.tint, shape).clearAndSetSemantics {}) {
        Box(Modifier.fillMaxWidth(left).height(4.dp).background(brand.ink, shape))
    }
}

/** Someone else's invite: scanned, or pasted. */
@Composable
private fun EnterCode(scene: LivesScene, flow: ConnectFlow) {
    val activity = LocalActivity.current
    val clipboard = LocalClipboard.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    fun accept(text: String) = flow.accept(text, scene.people)
    fun scan(from: Activity) = scanQrCode(from, ::accept) { flow.failure = "The scanner did not open. Paste the invite instead." }
    Head("Use their code", "Ask them to open an invite in Life, then scan it or paste it here.") { LifePicture(scene, flow.name, flow.picked, LifeLink.Apart) }
    flow.failure?.let { Said(it, isProblem = true) }
    LifePill("Scan the code", primary = true) { activity?.let(::scan) }
    LifePill("Paste the invite", primary = false) {
        scope.launch {
            val clip = clipboard.getClipEntry()?.clipData
            accept(clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty())
        }
    }
}

/** Who the other Life belongs to: his people, or a new name. `suggested`: the invite's own, offered when nobody of his has it. */
@Composable
private fun WhoIsIt(scene: LivesScene, suggested: String?, pick: (Party?, String) -> Unit) {
    val query = rememberTextFieldState()
    val words = query.text.trim().toString()
    val found = remember(scene.people, words) {
        scene.people.filter { it.kind == Party.Kind.PERSON && !it.isOwner && it.name.contains(words, ignoreCase = true) }
    }
    val offered = words.ifEmpty { suggested }?.takeIf { name -> found.none { it.name.equals(name, ignoreCase = true) } }
    BasicText("Who is it?", Modifier.inset.padding(vertical = 4.dp).semantics { heading() }, style = headline(Brand.current.ink))
    SettingField(query, "Search or type a name", isOneLine = true)
    offered?.let { name ->
        PlainRow(name, "New person", Modifier.clickable(role = Role.Button) { pick(null, name) }, leading = { LifeFace(scene, name, null, 40.dp) })
    }
    found.take(MOST_SHOWN).forEach { party ->
        PlainRow(party.name, party.line, Modifier.clickable(role = Role.Button) { pick(party, party.name) }, leading = { scene.face(party, 40.dp) })
    }
}

/** As many as a card's own list of people shows: the search finds the rest. */
private const val MOST_SHOWN = 60
