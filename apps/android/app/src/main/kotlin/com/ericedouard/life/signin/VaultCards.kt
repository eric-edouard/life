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
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.YearMonth
import kotlinx.coroutines.launch

/** The payment cards kept on this phone (brand, last four digits and expiry alone), and the way to add one. */
@Composable
internal fun CardsPart(saved: SavedLogins, cards: List<SavedCard>, bringFromApp: () -> Unit, reread: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var toDelete by remember { mutableStateOf<SavedCard?>(null) }
    var isAdding by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    SettingsHeading("Cards")
    cards.forEach { card ->
        PlainRow(card.name, card.expires, trailing = { RowButton("Delete", card.name) { toDelete = card } })
    }
    problem?.let { Said(it, isProblem = true) }
    SettingsRow("Add a card", "From your password app, or type it") { isAdding = true }
    if (isAdding) {
        AddCardDialog(saved, bringFromApp = { isAdding = false; bringFromApp() }, onDismiss = { isAdding = false }) {
            isAdding = false
            scope.launch { reread() }
        }
    }
    toDelete?.let { card ->
        AreYouSure("Delete this card?", "${card.name}. Life can’t pay with it until you add it again.", "Delete", isDestructive = true) { isYes ->
            toDelete = null
            if (isYes) scope.launch {
                problem = if (saved.delete(card)) null else "The card wasn’t deleted. Try again."
                reread()
            }
        }
    }
}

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
    val code = remember { TextFieldState() }
    val secrets = remember { listOf(number, expiry, code) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var needsScreenLock by remember { mutableStateOf(false) }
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
                problem?.let { Text(it, style = small(Brand.current.flag)) }
                TextButton(enabled = !isSaving, onClick = bringFromApp) { Text("Bring it from your password app") }
            }
        },
        confirmButton = {
            SaveButton(if (isSaving) "Saving…" else "Save card", !isSaving && number.text.isNotBlank() && expiry.text.isNotBlank(), needsScreenLock, ::save)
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

internal val PaymentCard.Face.name get() = cardName(brand, lastFour)
internal val PaymentCard.Face.expires get() = expires(expiry)
internal val SavedCard.name get() = cardName(brand, lastFour) + if (position > 1) " · Card $position" else ""
internal val SavedCard.expires get() = expires(YearMonth.parse(expiry))

/** "2 logins and 1 card", leaving out what there is none of. */
internal fun loginsAndCards(logins: Int, cards: Int): String =
    listOf(logins to "login", cards to "card").filter { it.first > 0 }
        .joinToString(" and ") { (count, name) -> if (count == 1) "1 $name" else "$count ${name}s" }
        .ifEmpty { "0 logins" }
