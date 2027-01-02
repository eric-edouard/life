package com.ericedouard.life.signin

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.coroutines.launch

/** A payment card typed once, which autofill may fill. It is in these fields alone: gone with the dialog, and in no saved
 * state (`rememberTextFieldState` would put it there). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddCardDialog(saved: SavedLogins, bringFromApp: () -> Unit, onDismiss: () -> Unit, onSaved: () -> Unit) {
    val scope = rememberCoroutineScope()
    val autofill = LocalAutofillManager.current
    val number = remember { TextFieldState() }
    val holder = remember { TextFieldState() }
    val expiry = remember { TextFieldState() }
    var code by remember { mutableStateOf(TextFieldState()) }
    val secrets = remember(code) { listOf(number, expiry, code) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var needsScreenLock by remember { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { code = TextFieldState() }
    // Back with a screen lock set: only the next tap saves.
    WhileInFront {
        if (needsScreenLock && saved.hasScreenLock()) {
            needsScreenLock = false
            problem = null
        }
    }
    OutOfRecents()
    OutOfPasswordManager(secrets, beside = holder)

    fun save() {
        if (isSaving) return
        val month = typedExpiry(expiry.text.toString())
        if (month == null) {
            problem = "Check the expiry date. It looks like 08/29."
            return
        }
        val card = PaymentCard.of(number.text.toString(), holder.text.toString(), month.toString(), code.text.toString(), Instant.now())
        if (card == null) {
            problem = "Check the card number, the expiry date and the security code."
            return
        }
        autofill?.cancel()
        isSaving = true
        scope.launch {
            val result = saved.importBatch(emptyList(), listOf(card))
            val outcome = result.cards
            isSaving = false
            when {
                outcome?.saved == 1 -> onSaved()
                outcome?.skipped == 1 -> problem = "This card is already in your Vault."
                else -> {
                    problem = saveProblem(result.refusal)
                    needsScreenLock = result.refusal == VaultRefusal.NoScreenLock
                }
            }
        }
    }

    @Composable
    fun field(state: TextFieldState, label: String, content: ContentType, keyboard: KeyboardType) = TextField(
        state, Modifier.fillMaxWidth().semantics { contentType = content }, label = { Text(label) },
        lineLimits = TextFieldLineLimits.SingleLine,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboard, imeAction = ImeAction.Next),
        shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
    )

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text("Add a card") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp)) {
                Text("Saved here unless you choose to sync. You approve each use.", style = small(Brand.current.muted))
                field(number, "Card number", ContentType.CreditCardNumber, KeyboardType.Number)
                field(holder, "Name on the card", ContentType.PersonFullName, KeyboardType.Text)
                field(expiry, "Expires MM/YY", ContentType.CreditCardExpirationDate, KeyboardType.Number)
                SecureTextField(
                    code, Modifier.fillMaxWidth().semantics { contentType = ContentType.CreditCardSecurityCode }, label = { Text("Security code") },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                    onKeyboardAction = { save() }, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
                )
                problem?.let { Text(it, Modifier.testTag("vault.card.problem"), style = small(Brand.current.flag)) }
                TextButton(enabled = !isSaving, onClick = bringFromApp) { Text("Bring it from your password app") }
            }
        },
        confirmButton = {
            SaveButton(
                if (isSaving) "Saving…" else "Save card",
                !isSaving && number.text.isNotBlank() && expiry.text.isNotBlank(),
                needsScreenLock,
                ::save,
                modifier = Modifier.testTag("vault.card.save"),
            )
        },
        dismissButton = { TextButton(enabled = !isSaving, onClick = onDismiss) { Text("Cancel") } },
    )
}

/** `08/29`, `08/2029`, or `0829` from a number pad with no slash. */
internal fun typedExpiry(words: String): YearMonth? {
    val typed = words.filterNot { it.isWhitespace() }
    val (month, year) = Regex("([0-9]{1,2})/([0-9]{2}|[0-9]{4})").matchEntire(typed)?.destructured
        ?: Regex("([0-9]{2})([0-9]{2}|[0-9]{4})").matchEntire(typed)?.destructured ?: return null
    if (month.toInt() !in 1..12) return null
    return YearMonth.of(if (year.length == 2) 2000 + year.toInt() else year.toInt(), month.toInt())
}

private fun cardName(brand: String, lastFour: String) = "$brand ending $lastFour"
private fun expires(month: YearMonth) = "Expires %02d/%02d".format(java.util.Locale.ROOT, month.monthValue, month.year % 100)
private fun expired(month: YearMonth) = "Expired %02d/%02d. Add it again with its new date.".format(java.util.Locale.ROOT, month.monthValue, month.year % 100)

internal val PaymentCard.Face.name get() = cardName(brand, lastFour)
internal val PaymentCard.Face.expires get() = expires(expiry)
internal val SavedCard.name get() = cardName(brand, lastFour) + if (position > 1) ", card $position" else ""
internal val SavedCard.expires get() = expires(YearMonth.parse(expiry))

internal fun SavedCard.parsedExpiry(): YearMonth? = runCatching { YearMonth.parse(expiry) }.getOrNull()

/** Matches `PaymentCard.of`: valid through the whole of its month plus a day of grace past UTC. */
internal fun SavedCard.isExpired(now: Instant = Instant.now()): Boolean {
    val month = parsedExpiry() ?: return true
    val ends = month.plusMonths(1).atDay(2).atStartOfDay().toInstant(ZoneOffset.UTC)
    return now >= ends
}

internal fun SavedCard.isExpiringThisMonth(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Boolean {
    if (isExpired(now)) return false
    val month = parsedExpiry() ?: return false
    return month == YearMonth.from(now.atZone(zone))
}

internal fun SavedCard.expiryLine(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String {
    val month = parsedExpiry() ?: return "Expired. Add it again with its new date."
    return when {
        isExpired(now) -> expired(month)
        isExpiringThisMonth(now, zone) -> "Expires this month"
        else -> expires(month)
    }
}

/** Presentation-time `(brand, lastFour)` ordinals: `", card 1"`, `", card 2"` across cards sharing `(brand, lastFour)`
 * regardless of differing expiries, in the order supplied. */
internal fun cardDisplayNames(cards: List<SavedCard>): List<String> {
    val totals = cards.groupingBy { it.brand to it.lastFour }.eachCount()
    val seen = mutableMapOf<Pair<String, String>, Int>()
    return cards.map { card ->
        val key = card.brand to card.lastFour
        val base = cardName(card.brand, card.lastFour)
        if (totals.getValue(key) > 1) {
            val ordinal = (seen[key] ?: 0) + 1
            seen[key] = ordinal
            "$base, card $ordinal"
        } else {
            base
        }
    }
}

/** Presentation-time `(brand, lastFour)` ordinals for distinct cards in Sync, regardless of differing expiries. */
internal fun syncCardDisplayNames(cards: List<VaultItem.Card>): Map<Pair<String, YearMonth>, String> {
    val distinct = cards.distinctBy { it.identity }
    val totals = distinct.groupingBy { it.payment().face.let { face -> face.brand to face.lastFour } }.eachCount()
    val seen = mutableMapOf<Pair<String, String>, Int>()
    return distinct.associate { card ->
        val face = card.payment().face
        val key = face.brand to face.lastFour
        val base = cardName(face.brand, face.lastFour)
        val label = if (totals.getValue(key) > 1) {
            val ordinal = (seen[key] ?: 0) + 1
            seen[key] = ordinal
            "$base, card $ordinal"
        } else {
            base
        }
        (card.number to YearMonth.of(card.year, card.month)) to label
    }
}

/** "2 logins and 1 card", leaving out what there is none of. */
internal fun loginsAndCards(logins: Int, cards: Int): String =
    listOf(logins to "login", cards to "card").filter { it.first > 0 }
        .joinToString(" and ") { (count, name) -> if (count == 1) "1 $name" else "$count ${name}s" }
        .ifEmpty { "0 logins" }
