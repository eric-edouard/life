package com.ericedouard.life.cards

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import com.ericedouard.life.answers.*
import com.ericedouard.life.browserturn.BrowserTurnCardPart
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.screen.BrowserTurnLaunch
import com.ericedouard.life.screen.parts
import com.ericedouard.life.signin.*
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable private class Approval(val ref: String, val cardVersion: String, val parts: List<BrowserTurnCardPart>)

internal suspend fun LifeAPI.pay(card: RequestForOwner, value: PaymentCard): PurchaseStep {
    val body = wireJson.encodeToString(Approval(card.ref, card.cardVersion, value.parts))
    val reply = try {
        exchange("/purchase", body, 100, isSecret = true)
    } catch (e: LifeError.Failed) {
        if (!e.hasGone) return PurchaseStep.Refused
        throw e
    }
    return purchaseReply(reply.code, reply.text, card.needs.single().purchase!!.browser)
}

@Composable
internal fun PurchaseCard(
    ask: RequestThreadItem, card: RequestForOwner?, answers: Answers, saved: SavedLogins, api: () -> LifeAPI?,
    cardNow: () -> RequestForOwner?, refresh: () -> Unit, openBrowserTurn: (BrowserTurnLaunch) -> Unit,
    busy: Boolean, offline: Boolean, modifier: Modifier,
) {
    val window = LocalActivity.current?.window
    DisposableEffect(window) { onDispose(SecureWindow.hold(window)) }
    OutOfRecents()
    val pairing = answers.pairingId
    val key = remember(pairing, ask.ref) { "purchase/" + sha256("$pairing/${ask.ref}") }
    val attempts = answers.purchases
    val status by attempts.status(key).collectAsState()
    val result = ask.closed?.purchaseResult
    val purchase = card?.needs?.singleOrNull()?.purchase
    val outcome = purchaseStep(result, status?.step)
    if (card == null || purchase == null) {
        BasicText(AnswerOutcome.of(ask.closed, card)?.line ?: "This purchase can't be opened. Update Life on your phone.", modifier, style = body(Brand.current.ink))
        return
    }

    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(card.deadline) {
        card.deadline?.let { delay(Duration.between(Instant.now(), it).toMillis().coerceAtLeast(0) + 1) }
        now = Instant.now()
    }
    val step = outcome ?: PurchaseStep.Closed.takeUnless { ask.isAnswerable && card.canPay(now) }
    val isLater = ask.state == RequestThreadItem.State.LATER && outcome == null
    if (isLater) {
        BasicText("Later · ${purchase.description}", modifier, style = body(Brand.current.muted))
        return
    }
    val scope = rememberCoroutineScope()
    var cards by remember { mutableStateOf<List<SavedCard>?>(null) }
    var selected by remember { mutableStateOf<SavedCard?>(null) }
    var adding by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    suspend fun reload() {
        val list = saved.cards()
        selected = list.firstOrNull { it !in cards.orEmpty() } ?: selected?.takeIf { it in list } ?: list.firstOrNull()
        cards = list
    }
    LaunchedEffect(step) { if (step == null) reload() }
    val bring = rememberLoginImport(saved, onProblem = { note = it }) { imported, file ->
        note = loginImportSummary(imported, file).first
        scope.launch { reload() }
    }
    if (adding) AddCardDialog(saved, { adding = false; bring() }, { adding = false }) {
        adding = false
        scope.launch { reload() }
    }
    val openLink = LocalOpenLink.current
    val clock = hisClock()
    val at = result?.at ?: status?.at
    val receipt = listOfNotNull("Paid", at?.let { "at ${clock.time(it)}" }, status?.cardName?.let { "with $it" }).joinToString(" ")
    val shown = selected
    fun current() = pairing != null && api()?.pairingId == pairing && cardNow()?.let {
        it.ref == card.ref && it.cardVersion == card.cardVersion && it.canPay(Instant.now())
    } == true && answers.runningAnswer(card.ref) == null

    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box {
            PurchaseView(
                purchase, step, shown?.name, shown?.expires, receipt,
                ready = !busy && !offline && pairing != null && cards != null,
                change = { picking = true }, bring = bring, type = { adding = true },
                pay = {
                    val connection = api()
                    if (shown != null && connection != null && connection.pairingId == pairing) scope.launch {
                        note = null
                        val end = attempts.approve(key, ::current, {
                            saved.card(shown, "Pay ${purchase.total} to ${purchase.checkout.seller} with ${shown.name}")
                                ?.takeIf { shown.isFor(it.face) && shown in saved.cards() }
                        }, shown.name) { connection.pay(card, it) }
                        currentCoroutineContext().ensureActive()
                        if (end == null) note = "Payment wasn’t started."
                        if (end == PurchaseStep.Hand && api()?.pairingId == pairing) openBrowserTurn(BrowserTurnLaunch(card, purchase.checkout.seller))
                        refresh()
                    }
                },
                later = { if (current() && status == null) answers.tell(AnswerRequest.later(card.ref), queueIfOutOfReach = false) },
                drop = {
                    val decline = card.purchaseDecline
                    if (current() && status == null && decline != null) card.answer(decline)?.let {
                        answers.answer(it, card, emptySet(), cardNow, queueIfOutOfReach = false)
                    }
                },
                check = {
                    val origin = purchase.checkout.origin
                    if (origin != null) openLink(origin) else note = "Life couldn’t open the shop’s website."
                },
                openComputer = { openBrowserTurn(BrowserTurnLaunch(card, purchase.checkout.seller)) },
            )
            DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                cards.orEmpty().forEach { choice ->
                    DropdownMenuItem(text = { Text("${choice.name} · ${choice.expires}") }, onClick = {
                        selected = choice
                        picking = false
                    })
                }
                DropdownMenuItem(text = { Text("Add a card") }, onClick = { picking = false; adding = true })
            }
        }
        val message = if (step == null && (offline || pairing == null)) "Paying needs your computer." else note.takeIf { step == null || step == PurchaseStep.Unknown }
        message?.let { BasicText(it, style = small(Brand.current.muted)) }
    }
}

@Composable
internal fun PurchaseView(
    purchase: Purchase, step: PurchaseStep?, name: String?, expires: String?, receipt: String, ready: Boolean,
    change: () -> Unit, bring: () -> Unit, type: () -> Unit, pay: () -> Unit, later: () -> Unit,
    drop: () -> Unit, check: () -> Unit, openComputer: () -> Unit,
) {
    val brand = Brand.current
    val shop = purchase.checkout
    val cost = "${purchase.total} to ${shop.seller}"
    val earlier = purchase.earlierPrice
    var picture by remember { mutableStateOf(false) }
    val working = step == PurchaseStep.Checking || step == PurchaseStep.Paying
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(24.dp)) {
        val headline = when (step) {
            PurchaseStep.Paid -> "Paid $cost"
            PurchaseStep.Bank -> "Your bank wants a yes from you"
            PurchaseStep.Unknown -> "This may have been paid"
            PurchaseStep.Hand -> "Finish this on your computer"
            PurchaseStep.Changed -> "The checkout changed, so Life paid nothing"
            PurchaseStep.Refused -> "Life couldn't start this purchase."
            PurchaseStep.Closed -> "This purchase is closed"
            else -> if (earlier != null) "The price changed, so Life paid nothing" else "Pay $cost for ${purchase.description}?"
        }
        val detail = when (step) {
            PurchaseStep.Bank -> "Open your bank's app and approve $cost. Life waits here."
            PurchaseStep.Unknown -> "The shop's page stopped before it confirmed. Life won't try again by itself."
            PurchaseStep.Changed -> "Life is looking at it again."
            PurchaseStep.Refused -> "Nothing was paid."
            PurchaseStep.Paid, PurchaseStep.Hand, PurchaseStep.Closed -> purchase.description
            else -> earlier?.let { "You approved $it. The shop now asks ${purchase.total}.\n${purchase.description} · ${shop.seller}" }
        }
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            BasicText(headline, style = title(if (step == PurchaseStep.Unknown) brand.flag else brand.ink).copy(lineHeight = 34.sp))
            detail?.let { BasicText(it, style = body(brand.muted)) }
            if (step == PurchaseStep.Unknown) BasicText("${purchase.description} · $cost", style = body(brand.ink))
            if (step == null || working || step == PurchaseStep.Paid) {
                purchase.variant?.let { BasicText(it, style = body(brand.muted)) }
            }
        }
        when (step) {
            PurchaseStep.Paid, PurchaseStep.Bank, PurchaseStep.Unknown -> Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (step == PurchaseStep.Unknown) Pill("Check my order", true, Modifier.fillMaxWidth(), onClick = check)
                else PurchaseProgress("Pay ${purchase.total}", paid = step == PurchaseStep.Paid)
                PurchaseCaption(when (step) {
                    PurchaseStep.Paid -> receipt
                    PurchaseStep.Bank -> "Up to 10 minutes"
                    else -> "Look in your bank's app too."
                })
            }
            PurchaseStep.Hand -> Pill("See my computer", true, Modifier.fillMaxWidth(), onClick = openComputer)
            PurchaseStep.Closed, PurchaseStep.Changed, PurchaseStep.Refused -> Unit
            null, PurchaseStep.Checking, PurchaseStep.Paying -> {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (name != null) {
                        Row(Modifier.fillMaxWidth().clickable(enabled = !working, role = Role.Button, onClick = change).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(42.dp, 29.dp).background(brand.ink, RoundedCornerShape(6.dp)).padding(5.dp)) {
                                Box(Modifier.align(Alignment.BottomStart).size(12.dp, 4.dp).background(brand.page, RoundedCornerShape(2.dp)))
                            }
                            Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                                BasicText(name, style = body(brand.ink))
                                expires?.let { BasicText(it, style = small(brand.muted)) }
                            }
                            BasicText("Change", style = small(brand.ai))
                        }
                    } else if (ready) BasicText("You have no card in your Vault yet.", style = body(brand.ink))
                    Row(Modifier.fillMaxWidth().clickable(enabled = !working, role = Role.Button) { picture = true }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(42.dp).background(brand.wash, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                            BasicText(shop.seller.take(1).uppercase(), style = body(brand.ink))
                        }
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            BasicText("See the checkout", style = body(brand.ink))
                            BasicText("Life's picture of the shop's page", style = small(brand.muted))
                        }
                    }
                }
                if (ready || working) Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (working) PurchaseProgress("Pay ${purchase.total}")
                    else if (name == null) Pill("Bring my card", true, Modifier.fillMaxWidth(), onClick = bring)
                    else Pill("Pay ${purchase.total}", true, Modifier.fillMaxWidth(), onClick = pay)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (working) {
                            InactiveChoice("Later", Modifier.weight(1f))
                            InactiveChoice("Drop it", Modifier.weight(1f))
                        } else {
                            if (name == null) Pill("Type it", false, Modifier.weight(1f), onClick = type)
                            else Pill("Later", false, Modifier.weight(1f), onClick = later)
                            Pill("Drop it", false, Modifier.weight(1f), onClick = drop)
                        }
                    }
                    PurchaseCaption(when {
                        step == PurchaseStep.Checking -> "Confirm it's you."
                        step == PurchaseStep.Paying -> "Life is checking the total again."
                        name == null -> "Bring it from your password app. It stays on this phone."
                        else -> "Biometrics next. Life pays once."
                    })
                }
            }
        }
    }
    if (picture) Dialog(onDismissRequest = { picture = false }, properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn)) {
        Column(Modifier.background(brand.page, RoundedCornerShape(Brand.block)).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            BasicText(shop.address, style = small(brand.muted))
            BasicText(shop.orderLine, style = body(brand.ink))
            val image = remember(shop.picture) {
                runCatching {
                    val bytes = Base64.decode(shop.picture, Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                }.getOrNull()
            }
            if (image != null) Image(image, "Checkout at ${shop.seller}", Modifier.fillMaxWidth())
            else BasicText("Life couldn’t open the picture.", style = body(brand.flag))
            Pill("Close", false, Modifier.fillMaxWidth()) { picture = false }
        }
    }
}

@Composable
private fun PurchaseCaption(words: String) {
    BasicText(words, Modifier.fillMaxWidth(), style = small(Brand.current.muted).copy(textAlign = TextAlign.Center))
}

@Composable
private fun PurchaseProgress(label: String, paid: Boolean = false) {
    val brand = Brand.current
    Box(
        Modifier.fillMaxWidth().background(if (paid) brand.ok else brand.ink, RoundedCornerShape(50))
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp).padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        // Keep the Pay label's height at any text scale without offering its action.
        BasicText(label, Modifier.alpha(0f).clearAndSetSemantics {}, style = androidx.compose.ui.text.TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
        if (paid) BasicText("✓", style = body(brand.page))
        else CircularProgressIndicator(Modifier.size(20.dp), color = brand.page, strokeWidth = 2.dp)
    }
}

@Composable
private fun InactiveChoice(label: String, modifier: Modifier) {
    val brand = Brand.current
    Box(
        modifier.alpha(0.45f).background(brand.tint, RoundedCornerShape(50)).semantics(mergeDescendants = true) { disabled() }
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp).padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(label, style = androidx.compose.ui.text.TextStyle(color = brand.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center))
    }
}
