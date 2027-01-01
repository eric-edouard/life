package com.ericedouard.life.signin

import android.graphics.BitmapFactory
import android.util.Base64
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.signin.SiteSignIns.Flow
import com.ericedouard.life.signin.SiteSignIns.Step
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

internal const val SOLVE_THE_CAPTCHA = "Solve the CAPTCHA to continue"

internal fun captchaCaption(site: String) = "Your taps go to $site, open in Life’s browser on your computer."

/** The CAPTCHA a site shows in Life's browser on his computer (the iPhone's `CaptchaStep`), followed while it is on his
 * screen: a sign-in's, or a public page's. `under`: what stands below it, kept on screen with it. */
@Composable
internal fun CaptchaStep(ref: String, site: String, flow: Flow, signIns: SiteSignIns, under: @Composable () -> Unit = {}) {
    LifecycleStartEffect(ref) {
        val following = lifecycleScope.launch { signIns.followCaptcha(ref) }
        onStopOrDispose { following.cancel() }
    }
    // Whole on his screen, above the field, as its picture lands or grows.
    val whole = remember { BringIntoViewRequester() }
    LaunchedEffect(flow.captcha?.height) { if (flow.captcha != null) whole.bringIntoView() }
    Column(Modifier.bringIntoViewRequester(whole), Arrangement.spacedBy(10.dp)) {
        CaptchaPicture(flow, "CAPTCHA from $site") { x, y -> signIns.pressCaptcha(ref, x, y) }
        under()
    }
}

/** A public page's CAPTCHA on the card of the agent that reads it (the iPhone's `PageCaptcha`): solved, Life closes the
 * card and the agent goes on; ended, why, and another look for as long as the card is open. */
@Composable
fun PageCaptcha(card: RequestForOwner, site: String, held: Flow?, signIns: SiteSignIns, refresh: () -> Unit) {
    val brand = Brand.current
    val spoken = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
    // The card as he sees it now: a changed one is looked at afresh.
    LaunchedEffect(card.ref, card.cardVersion) {
        if (held?.cardVersion != card.cardVersion) signIns.open(card, Step.Captcha)
    }
    DisposableEffect(card.ref) { onDispose { signIns.left(card.ref) } }
    val flow = held ?: return
    val isOver = flow.isDone || flow.step != Step.Captcha
    LaunchedEffect(isOver) { if (isOver) refresh() }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        if (flow.isDone) {
            BasicText("Done. Life is reading the site again.", spoken, style = body(brand.ink))
            return@Column
        }
        if (!isOver) BasicText(SOLVE_THE_CAPTCHA, Modifier.semantics { heading() }, style = heading(brand.ink))
        flow.said?.let { BasicText(it, spoken, style = small(brand.flag)) }
        if (isOver) Pill("Try again", primary = false) { signIns.open(card, Step.Captcha) } else CaptchaStep(card.ref, site, flow, signIns)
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
