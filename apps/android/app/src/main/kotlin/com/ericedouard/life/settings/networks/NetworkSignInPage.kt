package com.ericedouard.life.settings.networks

import com.ericedouard.life.connector.OutOfReachReason

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QrCode
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.qrSquares
import com.ericedouard.life.ui.title
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.UpdateNeeded
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.text

/** Signs in to one messaging network from this phone, one step after the other. Opening it, by his tap, starts it. */
@Composable
internal fun NetworkSignInContent(app: App, network: String, name: String) {
    val model = app.networkSignIn
    val activity = LocalActivity.current
    val context = LocalContext.current
    val visit = remember { Any() }
    // As it was on his tap: a refresh meanwhile takes nothing away while it starts.
    var installsFirst by rememberSaveable(network) { mutableStateOf(app.messagingNetworks.any { it.source == network && it.installsFirst }) }
    val phaseNow = model.phase
    LaunchedEffect(phaseNow) {
        // The network asks something: what it needed is installed, so another way in installs nothing.
        if (phaseNow is NetworkSignIn.Phase.Form || phaseNow is NetworkSignIn.Phase.Site || phaseNow is NetworkSignIn.Phase.Waiting) installsFirst = false
    }
    LaunchedEffect(network) {
        val preferredFlow = if (
            network == "telegram" &&
            appOf("telegram")?.let { context.packageManager.getLaunchIntentForPackage(it) != null } == true
        ) "qr" else null
        model.open(network, visit, preferredFlow)
    }
    WhileInFront { model.cameBack() }
    DisposableEffect(activity) {
        // No picture of it among the recent apps: it shows what he types, and codes that sign in.
        activity?.setRecentsScreenshotEnabled(false)
        onDispose {
            // A turned screen draws the page anew: that is not leaving it.
            if (activity?.isChangingConfigurations != true) model.stop(visit)
            // Another page of it may have opened before this one closed.
            activity?.setRecentsScreenshotEnabled(model.phase == NetworkSignIn.Phase.Idle || model.phase is NetworkSignIn.Phase.NeedsUpdate)
        }
    }
    val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
    PageFrame(app, "Sign in to $name") { padding ->
        val phase = model.phase
        val site = (phase as? NetworkSignIn.Phase.Site)?.takeIf { !it.isSending }?.step?.cookies
        if (phase is NetworkSignIn.Phase.Site && site != null) {
            Column(Modifier.fillMaxSize().padding(padding), Arrangement.spacedBy(8.dp)) {
                if (isOutOfReach) Said(
                    if (app.hostUpdates.isUpdatingComputer) "Your computer is updating right now."
                    else (app.thread.outOfReachReason ?: OutOfReachReason.NotAnswering).shortLine,
                    isProblem = !app.hostUpdates.isUpdatingComputer,
                )
                Said(SiteSignInPolicy.passwordNote(name))
                key(phase.step.stepId) {
                    NetworkSignInSiteView(
                        gate = app.store.siteSignInGate,
                        appScope = app.store.scope,
                        name = name,
                        site = site,
                        isOutOfReach = isOutOfReach,
                        onCaptured = model::submitSite,
                        onFailed = model::failSite,
                        modifier = Modifier.fillMaxWidth().weight(1f),
                    )
                }
                OtherWay(model, phase.step, isOff = false)
            }
            return@PageFrame
        }
        SettingsColumn(padding) {
            when (phase) {
                NetworkSignIn.Phase.Idle, NetworkSignIn.Phase.Starting -> {
                    if (installsFirst) Said(MessagingNetwork.INSTALLS_FIRST, isLarge = true)
                    UnderWay("Starting $name sign-in…")
                }
                is NetworkSignIn.Phase.Form -> {
                    Form(model, phase)
                    OtherWay(model, phase.step, isOff = phase.isSending)
                }
                is NetworkSignIn.Phase.Site -> {
                    Said(SiteSignInPolicy.passwordNote(name))
                    UnderWay("Connecting $name…")
                }
                is NetworkSignIn.Phase.Waiting -> {
                    if (phase.step.isScanConnecting(network)) {
                        UnderWay("Connecting to $name…")
                    } else {
                        phase.step.words(network)?.let { Said(it, isLarge = true) }
                        phase.step.display?.let { Shown(app, it, network, name) }
                        UnderWay("Waiting for $name…")
                        OtherWay(model, phase.step, isOff = false)
                    }
                }
                NetworkSignIn.Phase.Done -> {
                    BasicText(
                        "$name connected", Modifier.inset.padding(vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }, style = title(Brand.current.ink),
                    )
                    Pill("Done", primary = true, Modifier.inset, onClick = app.pages::back)
                }
                is NetworkSignIn.Phase.Failed -> {
                    Said(phase.why, isProblem = true)
                    Pill("Try again", primary = true, Modifier.inset.padding(vertical = 8.dp), onClick = model::tryAgain)
                }
                is NetworkSignIn.Phase.NeedsUpdate -> {
                    UpdateNeeded(app, phase.why, primary = true)
                    Pill("Try again", primary = false, Modifier.inset, onClick = model::tryAgain)
                }
            }
        }
    }
}

@Composable
private fun UnderWay(words: String) = Row(
    Modifier.inset.padding(vertical = 12.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    CircularProgressIndicator(Modifier.size(20.dp), color = Brand.current.muted, strokeWidth = 2.dp)
    BasicText(words, style = body(Brand.current.muted))
}

@Composable
private fun Form(model: NetworkSignIn, form: NetworkSignIn.Phase.Form) {
    form.step.instructions?.takeIf { it.isNotEmpty() }?.let { Said(it, isLarge = true) }
    if (form.isSending) return UnderWay("One moment")
    for (field in form.step.fields) {
        val state = model.typed[field.id] ?: continue
        key(form.step.stepId, field.id) { SignInField(field, state) }
    }
    if (form.step.fields.all { field -> model.typed[field.id]?.text?.isNotBlank() == true }) {
        Pill("Continue", primary = true, Modifier.inset.padding(vertical = 8.dp), onClick = model::submit)
    }
}

/** Keyboard type and system autofill hint for a bridge sign-in field (matches `SignInField.swift`). */
internal fun signInFieldInput(kind: SignInStep.Field.Kind): Pair<KeyboardType, ContentType?> = when (kind) {
    SignInStep.Field.Kind.Secret -> KeyboardType.Password to ContentType.Password
    SignInStep.Field.Kind.Email -> KeyboardType.Email to ContentType.EmailAddress
    SignInStep.Field.Kind.Phone -> KeyboardType.Phone to ContentType.PhoneNumber
    SignInStep.Field.Kind.Code -> KeyboardType.Ascii to ContentType.SmsOtpCode
    SignInStep.Field.Kind.Text -> KeyboardType.Text to null
}

/** One thing the network asks. The keyboard neither corrects nor learns it, and a secret is never shown. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SignInField(field: SignInStep.Field, state: TextFieldState) {
    val (keyboard, content) = signInFieldInput(field.kind)
    val modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).semantics { content?.let { contentType = it } }
    val options = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboard, imeAction = ImeAction.Next)
    val help: (@Composable () -> Unit)? = field.description?.takeIf { it.isNotEmpty() }?.let { words -> { Text(words) } }
    if (field.kind == SignInStep.Field.Kind.Secret) {
        SecureTextField(
            state, modifier, label = { Text(field.name) }, supportingText = help, keyboardOptions = options,
            shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
        )
    } else {
        TextField(
            state, modifier, label = { Text(field.name) }, supportingText = help, keyboardOptions = options,
            lineLimits = TextFieldLineLimits.SingleLine, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
        )
    }
}

/** What the network needs him to type or scan elsewhere. */
@Composable
private fun Shown(app: App, display: SignInStep.Display, network: String, name: String) {
    val data = display.data?.takeIf { it.isNotEmpty() } ?: return
    val context = LocalContext.current
    if (display.type == SignInStep.Display.Kind.Qr) {
        if (network == "telegram" && data.startsWith("tg://login?")) {
            Pill("Open $name", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
                if (!context.opensUrl(data)) app.toasts.say("$name isn’t on this phone.")
            }
        }
        val squares = remember(data) { qrSquares(data) }
        return if (squares == null) Said("This QR code can’t be shown.", isProblem = true)
        else QrCode(squares, "$name sign-in QR code", Modifier.inset.padding(vertical = 8.dp))
    }
    Row(Modifier.fillMaxWidth().inset.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        // Copied by its button alone, which marks it secret: words copied by selection are not.
        BasicText(data, Modifier.weight(1f), style = title(Brand.current.ink).copy(fontFamily = Brand.mono))
        CopyButton(data, "Copy sign-in code", isSecret = true)
    }
    val messenger = appOf(network) ?: return
    Pill("Open $name", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
        if (!context.opens(messenger)) app.toasts.say("$name isn’t on this phone.")
    }
}

/** Brings another app to the front as its icon does; whether it could. The manifest names each one it may ask for. */
private fun Context.opens(app: String): Boolean = try {
    packageManager.getLaunchIntentForPackage(app)?.let(::startActivity) != null
} catch (_: ActivityNotFoundException) {
    false
}

private fun Context.opensUrl(url: String): Boolean = try {
    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    true
} catch (_: ActivityNotFoundException) {
    false
}

@Composable
private fun OtherWay(model: NetworkSignIn, step: SignInStep, isOff: Boolean) {
    val flow = step.fallbackFlow ?: return
    if (!isOff) Pill(otherWay(flow), primary = false, Modifier.inset.padding(vertical = 8.dp)) { model.start(flow) }
}
