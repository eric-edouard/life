package com.ericedouard.life.settings.phone

import android.os.SystemClock
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QrCode
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.qrSquares
import com.ericedouard.life.ui.title
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** The code that pairs a new phone: the whole `life://pair` link, for this phone to draw and never keep, log or copy. */
@Serializable data class NewPhoneCode(val link: String, val expiresAt: WireInstant) {
    /** Its link lets a phone in: never in a log. */
    override fun toString() = "NewPhoneCode"
}

private const val CODE_SECONDS = 30L

/** His phone's app alone, and over the Mac link alone (`new-phone-routes.ts`). */
suspend fun LifeAPI.makeNewPhoneCode(): NewPhoneCode =
    readable(phoneOnly("/phone/new-phone-code", JsonObject(emptyMap()), CODE_SECONDS, isSecret = true))

/** "Move to a new phone", the iPhone's `NewPhoneStage`, same words. `button` null: nothing to tap while the code shows. */
enum class NewPhoneStage(val title: String, val lead: String, val button: String?) {
    Start("Bring Life to your new phone", "Install Life on it first. This phone then shows the code that pairs it.", "Show the code"),
    Code("Scan this with your new phone", "Open Life there and scan. Works once, for 5 minutes.", null),
    RanOut("The code ran out", "Codes work for 5 minutes.", "Show a new code"),
    /** A newer code was made somewhere else. */
    Replaced("A newer code was made", "Only the newest one works.", "Show a new code"),
    WrongTries("Too many wrong tries", "This code no longer works. Get a new one.", "Show a new code"),
    /** His computer says this very code was used. */
    Paired("Your new phone is paired", "Saved logins, cards and your computer’s password stay on this phone.", "Done");

    /** Nothing changes by itself any more. */
    val isOver get() = this == Paired || this == Replaced || this == WrongTries

    companion object {
        const val NAME = com.ericedouard.life.settings.NEW_PHONE_TITLE

        /**
         * `ends`: when the code this phone asked for runs out; null when it asked for none. `isShowing`: the code itself is still
         * here. Once he left the app it is gone, and only its end is known.
         */
        fun of(view: SettingsView?, ends: Instant?, isShowing: Boolean, now: Instant): NewPhoneStage {
            if (ends == null) return Start
            /** How long after this phone's code another one ends, in ms; the same code within a second. */
            fun after(end: Instant?) = end?.let { Duration.between(ends, it).toMillis() }
            fun isThis(end: Instant?) = after(end)?.let { it in -999..999 } == true
            return when {
                isThis(view?.usedPairingExpiresAt) -> Paired
                listOf(view?.openPairingExpiresAt, view?.lockedPairingExpiresAt).any { (after(it) ?: 0) >= 1_000 } -> Replaced
                !now.isBefore(ends) -> RanOut
                isThis(view?.lockedPairingExpiresAt) -> WrongTries
                isShowing -> Code
                else -> Start
            }
        }
    }
}

/** The code its page holds. Leaving the app ends it, one still on its way included: coming back never brings it, only asking again. */
internal class NewPhoneCodeHeld private constructor(val link: String?, private val hasLeft: Boolean) {
    constructor() : this(null, false)

    fun asked() = NewPhoneCodeHeld()
    fun left() = NewPhoneCodeHeld(null, true)
    fun received(made: String) = if (hasLeft) this else NewPhoneCodeHeld(made, false)
    fun dropped() = NewPhoneCodeHeld(null, hasLeft)
}

/** How long Android's own check may take to uncover the app once it said yes. */
private const val BACK_IN_FRONT_MS = 3_000L

/** This phone shows the code that pairs the new one, after its own check that it's him. The code lives here alone, and goes as he leaves the app. */
@Composable
internal fun NewPhone(
    view: SettingsView?,
    api: () -> LifeAPI?,
    checkOwner: suspend (String) -> OwnerCheck.Outcome,
    refresh: suspend () -> Unit,
    done: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var held by remember { mutableStateOf(NewPhoneCodeHeld()) }
    val link = held.link
    var ends by remember { mutableStateOf<Instant?>(null) }
    var now by remember { mutableStateOf(Instant.now()) }
    var isAsking by remember { mutableStateOf(false) }
    var isInFront by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val stage = NewPhoneStage.of(view, ends, link != null, now)
    LifecycleResumeEffect(Unit) {
        isInFront = true
        onPauseOrDispose {
            isInFront = false
            held = held.left()
        }
    }
    LaunchedEffect(ends, isInFront, stage.isOver) {
        val end = ends ?: return@LaunchedEffect
        if (!isInFront || stage.isOver) return@LaunchedEffect
        // Every second for the bar; Life is read every third, and once as the code ends.
        var second = 0
        while (true) {
            now = Instant.now()
            val isOut = !now.isBefore(end)
            if (isOut || second++ % 3 == 0) refresh()
            if (isOut) break
            delay(1_000)
        }
    }
    LaunchedEffect(stage) { if (stage != NewPhoneStage.Code) held = held.dropped() }
    if (link != null) {
        val activity = LocalActivity.current
        DisposableEffect(activity) {
            val release = SecureWindow.hold(activity?.window)
            onDispose { release() }
        }
    }
    val left = ends?.let { Duration.between(now, it).toMillis() / (5 * 60_000f) }?.coerceIn(0f, 1f) ?: 0f
    NewPhoneLook(stage, link, left, isAsking, failure) {
        if (stage == NewPhoneStage.Paired) return@NewPhoneLook done()
        val life = api()
        if (isAsking || life == null) return@NewPhoneLook
        isAsking = true
        failure = null
        scope.launch {
            try {
                if (checkOwner("Show your new phone’s code") is OwnerCheck.Outcome.Passed) {
                    // Android's own check can cover the app, and say yes before it is back in front: that is no leaving.
                    // Later than that he left, and it is asked for again. Real time: a timeout stands still as the phone sleeps.
                    val passedAt = SystemClock.elapsedRealtime()
                    snapshotFlow { isInFront }.first { it }
                    if (SystemClock.elapsedRealtime() - passedAt > BACK_IN_FRONT_MS) return@launch
                    held = held.asked()
                    val code = life.makeNewPhoneCode()
                    now = Instant.now()
                    ends = code.expiresAt
                    held = held.received(code.link)
                } else {
                    failure = "Needs your fingerprint, face, or screen lock"
                }
            } catch (e: LifeError) {
                failure = e.reason
            } finally {
                isAsking = false
            }
        }
    }
}

/** How it looks, whatever it waits for. The picture's room never changes, so nothing under it moves as the code comes. */
@Composable
internal fun NewPhoneLook(stage: NewPhoneStage, link: String?, left: Float, isAsking: Boolean, failure: String?, act: () -> Unit) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().height(300.dp), Alignment.Center) {
            val squares = remember(link) { link?.let(::qrSquares) }
            if (stage != NewPhoneStage.Code) {
                TwoPhones(isJoined = stage == NewPhoneStage.Paired)
            } else if (squares != null) {
                Column(Modifier.width(280.dp), Arrangement.spacedBy(12.dp)) {
                    QrCode(squares, "Pairing code for your new phone", Modifier.size(280.dp))
                    Box(Modifier.fillMaxWidth().height(4.dp)) {
                        Box(Modifier.fillMaxWidth(left).fillMaxHeight().background(brand.ink, CircleShape))
                    }
                }
            }
        }
        BasicText(
            stage.title, Modifier.fillMaxWidth().semantics { heading(); liveRegion = LiveRegionMode.Polite },
            style = title(brand.ink).copy(textAlign = TextAlign.Center),
        )
        BasicText(
            stage.lead, Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
            style = body(brand.muted).copy(textAlign = TextAlign.Center),
        )
        failure?.let { Said(it, isProblem = true) }
        stage.button?.let { Pill(if (isAsking) "Getting a code…" else it, primary = true, Modifier.fillMaxWidth(), onClick = act) }
    }
}

/** This phone and the new one, and whether they are joined yet. */
@Composable
internal fun TwoPhones(isJoined: Boolean) {
    val brand = Brand.current
    Canvas(Modifier.size(width = 264.dp, height = 150.dp)) {
        val scale = size.height / 150f
        withTransform({ scale(scale, scale, pivot = Offset.Zero) }) {
            // `handset` stands 42 from the left of its own picture.
            for (x in listOf(-42f, 146f)) withTransform({ translate(left = x) }) { handset(brand) }
            drawRoundRect(
                if (isJoined) brand.ok else brand.muted, Offset(92f, 73f), Size(80f, 4f), CornerRadius(2f),
                alpha = if (isJoined) 1f else 0.3f,
            )
        }
    }
}
