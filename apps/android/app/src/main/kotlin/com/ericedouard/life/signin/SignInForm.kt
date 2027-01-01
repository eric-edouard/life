package com.ericedouard.life.signin

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.answers.Need
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.signin.SiteSignIns.Flow
import com.ericedouard.life.signin.SiteSignIns.Step
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/**
 * A sign-in card's own form (the iPhone's `SignInForm`): his account and password, then the site's CAPTCHA if it shows
 * one, and a one-use code if it asks one. What he types is in this form alone: gone as it is sent and as it leaves the screen, and in no saved state
 * (`rememberTextFieldState` would put it there). `refresh` reads the card again once a try ended.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignInForm(
    ref: String,
    need: Need,
    flow: Flow,
    signIns: SiteSignIns,
    isOutOfReach: Boolean,
    refresh: () -> Unit,
    staySignedIn: Boolean = false,
    onStaySignedInChange: (Boolean) -> Unit = {},
) {
    val site = need.signInSite ?: return
    val brand = Brand.current
    val autofill = LocalAutofillManager.current
    val account = remember(ref) { TextFieldState(need.signInAccount.orEmpty()) }
    var password by remember(ref) { mutableStateOf(TextFieldState()) }
    var code by remember(ref) { mutableStateOf(TextFieldState()) }
    OutOfRecents()
    OutOfPasswordManager(listOf(password, code), beside = account)
    DisposableEffect(ref) { onDispose { signIns.left(ref) } }
    LaunchedEffect(flow.isSignedIn, flow.said) { if (flow.isSignedIn || flow.said != null) refresh() }

    /** What was typed, out of the form. */
    fun taken(typed: TextFieldState): String? {
        val words = typed.text.toString()
        if (words.isBlank() || isOutOfReach) return null
        autofill?.cancel()
        password = TextFieldState()
        code = TextFieldState()
        return words
    }
    fun send() {
        val typed = taken(password) ?: return
        signIns.signIn(
            ref,
            need,
            account.text.trim().toString().takeIf { it.isNotEmpty() && it != need.signInAccount },
            typed,
            staySignedIn = staySignedIn,
        )
    }
    fun verify() { taken(code)?.let { signIns.enterCode(ref, it.trim()) } }

    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        val spoken = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        if (flow.isSignedIn) {
            BasicText("Signed in to $site", spoken, style = body(brand.ink))
            return@Column
        }
        BasicText(
            when (flow.step) {
                Step.Login -> "Sign in to $site"
                Step.Captcha -> "Solve the CAPTCHA to continue"
                Step.Code -> "Enter the code $site sent you"
            },
            Modifier.semantics { heading() },
            style = heading(brand.ink),
        )
        flow.said?.let { BasicText(it, spoken, style = small(brand.flag)) }
        if (flow.isBusy) {
            BasicText("Signing in on your computer…", spoken, style = body(brand.muted))
        } else if (flow.step == Step.Login) {
            TextField(
                account, Modifier.fillMaxWidth().semantics { contentType = ContentType.Username }, label = { Text("Email or username") },
                lineLimits = TextFieldLineLimits.SingleLine,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
            )
            SecureTextField(
                password, Modifier.fillMaxWidth().semantics { contentType = ContentType.Password }, label = { Text("Password") },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                onKeyboardAction = { send() }, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
            )
            SwitchRow(
                "Stay signed in on your computer",
                isOn = staySignedIn,
                isEnabled = !isOutOfReach,
                isInset = false,
                set = onStaySignedInChange,
            )
            if (password.text.isNotBlank() && !isOutOfReach) Pill("Sign in", primary = true, Modifier.fillMaxWidth(), onClick = ::send)
        } else if (flow.step == Step.Captcha) {
            LifecycleStartEffect(ref) {
                val following = lifecycleScope.launch { signIns.followCaptcha(ref) }
                onStopOrDispose { following.cancel() }
            }
            // Whole on his screen, above the field, as its picture lands or grows.
            val whole = remember { BringIntoViewRequester() }
            LaunchedEffect(flow.captcha?.height) { if (flow.captcha != null) whole.bringIntoView() }
            Column(Modifier.bringIntoViewRequester(whole), Arrangement.spacedBy(10.dp)) {
                CaptchaPicture(flow, "CAPTCHA from $site") { x, y -> signIns.pressCaptcha(ref, x, y) }
                Pill("Start over", primary = false) { signIns.startOver(ref) }
            }
            BasicText("Your taps go to $site, open in Life’s browser on your computer.", style = small(brand.muted))
            return@Column
        } else {
            TextField(
                code, Modifier.fillMaxWidth().semantics { contentType = ContentType.SmsOtpCode }, label = { Text("Code") },
                lineLimits = TextFieldLineLimits.SingleLine,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go),
                onKeyboardAction = { verify() }, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
            )
            if (code.text.isNotBlank() && !isOutOfReach) Pill("Verify", primary = true, Modifier.fillMaxWidth(), onClick = ::verify)
            Pill("Start over", primary = false) {
                code = TextFieldState()
                signIns.startOver(ref)
            }
        }
        val baseCaption = if (need.interactive == true) {
            "Your password goes only to $site, through your computer. Signing in lets Life act on $site for this task. Life keeps your password only if you tap Save, on this phone."
        } else {
            "Your password goes only to $site, through your computer. Life keeps it only if you tap Save, on this phone."
        }
        BasicText(
            if (staySignedIn) {
                "$baseCaption Life will keep you signed in to $site on your computer until you sign out in Settings."
            } else {
                baseCaption
            },
            style = small(brand.muted),
        )
    }
}

/** The site's CAPTCHA (the iPhone's `CaptchaPicture`), never wider than the site draws it, and where he pressed until the
 * next picture answers. `press`: at `x`, `y` of the picture's own points. */
@Composable
private fun CaptchaPicture(flow: Flow, words: String, press: (Double, Double) -> Unit) {
    val brand = Brand.current
    val captcha = flow.captcha
    val image = remember(captcha?.picture) {
        captcha?.let { Base64.decode(it.picture, Base64.DEFAULT) }?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }?.asImageBitmap()
    }
    // The room a CAPTCHA's first box takes, until its picture is here.
    val width = captcha?.width ?: 304.0
    val height = captcha?.height ?: 78.0
    val isWaiting = image == null || flow.isChecking
    val pressed by rememberUpdatedState(press)
    Box(
        Modifier.widthIn(max = width.dp).fillMaxWidth().aspectRatio((width / height).toFloat()).clip(RoundedCornerShape(Brand.control)).background(brand.card)
            .semantics { contentDescription = words }
            .pointerInput(width, isWaiting) {
                if (!isWaiting) detectTapGestures { at -> pressed(at.x * width / size.width, at.y * width / size.width) }
            }
            .drawWithContent {
                image?.let { drawImage(it, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt())) }
                val scale = size.width / width
                flow.presses.forEach {
                    drawCircle(brand.ai.copy(alpha = 0.5f), 12.dp.toPx(), Offset((it.x * scale).toFloat(), (it.y * scale).toFloat()))
                }
                if (isWaiting && image != null) drawRect(brand.card.copy(alpha = 0.5f))
                drawContent()
            },
        contentAlignment = Alignment.Center,
    ) {
        if (isWaiting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = brand.ink)
    }
}

/** The phone's password manager may fill `secrets`, and is never asked to keep them: it would be as Life's own. Compose
 * asks it by itself as the fields leave the screen, before anything here is told, so each change ends its session. */
@Composable
internal fun OutOfPasswordManager(secrets: List<TextFieldState>, beside: TextFieldState? = null) {
    val autofill = LocalAutofillManager.current
    LaunchedEffect(autofill, secrets, beside) {
        snapshotFlow { (secrets + listOfNotNull(beside)).map { it.text } }.drop(1).collect {
            // While he only types his account, it may still offer his logins.
            if (secrets.any { it.text.isNotEmpty() }) autofill?.cancel()
        }
    }
}

/** Who asks for no picture among the recent apps: several parts of a page may at once, and it comes back only as the last
 * one lets go. Main thread only. */
internal object Recents {
    private var holds = 0

    /** Hides it with `show`, and gives what lets this one hold go. */
    fun hold(show: (Boolean) -> Unit): () -> Unit {
        holds++
        show(false)
        return { if (--holds == 0) show(true) }
    }
}

/** No picture of this screen among the recent apps while it shows what he typed, or his logins. */
@Composable
internal fun OutOfRecents() {
    val activity = LocalActivity.current
    DisposableEffect(activity) {
        val letGo = Recents.hold { activity?.setRecentsScreenshotEnabled(it) }
        onDispose { letGo() }
    }
}
