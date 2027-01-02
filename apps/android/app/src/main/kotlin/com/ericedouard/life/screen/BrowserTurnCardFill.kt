package com.ericedouard.life.screen

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.browserturn.BrowserTurnCardPart
import com.ericedouard.life.signin.AddCardDialog
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.signin.SavedCard
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.VaultRefusal
import com.ericedouard.life.signin.expires
import com.ericedouard.life.signin.loginImportSummary
import com.ericedouard.life.signin.name
import com.ericedouard.life.signin.rememberLoginImport
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** What of it a page may ask for; a card with no code or name kept has none to give. */
internal val PaymentCard.parts: List<BrowserTurnCardPart>
    get() = listOfNotNull(
        BrowserTurnCardPart(BrowserTurnCardPart.Kind.Number, number),
        BrowserTurnCardPart(
            BrowserTurnCardPart.Kind.Expiry,
            "%02d/%02d".format(Locale.ROOT, expiry.monthValue, expiry.year % 100),
        ),
        code?.let { BrowserTurnCardPart(BrowserTurnCardPart.Kind.Code, it) },
        holder.takeIf { it.isNotEmpty() }?.let { BrowserTurnCardPart(BrowserTurnCardPart.Kind.Holder, it) },
    )

internal sealed interface BrowserTurnCardFillOutcome {
    data class Filled(val parts: Set<BrowserTurnCardPart.Kind>) : BrowserTurnCardFillOutcome
    data class Failed(val why: String) : BrowserTurnCardFillOutcome
}

/**
 * "Fill card" on a handed-over browser turn (`POST /browser-turn/card`, matching iOS `BrowserTurnCardFill`):
 * his card typed into the shop's page after his check, all at once, then part by part into the fields he taps
 * when Life could not tell them. He presses Pay himself. The card is held here only meanwhile.
 */
internal class BrowserTurnCardFill(
    private val fill: suspend (parts: List<BrowserTurnCardPart>, isTapped: Boolean) -> BrowserTurnCardFillOutcome,
) {
    enum class Step { Ready, Filling, ByHand, Filled }

    var step by mutableStateOf(Step.Ready)
        private set

    /** The parts he may put in a field himself. */
    var byHand by mutableStateOf<List<BrowserTurnCardPart.Kind>>(emptyList())
        private set
    private var card: PaymentCard? = null
    private var placed = emptySet<BrowserTurnCardPart.Kind>()

    /** What comes back for a page he left is no longer his to use. */
    private var round = 0

    /** Fills the page with the card `read` gives after his check. Answers what to tell him; null: the screen shows it. */
    suspend fun fill(read: suspend () -> PaymentCard?): String? {
        if (step == Step.Filling) return null
        letGo()
        val asked = round
        step = Step.Filling
        val opened = read()
        if (asked != round) return null
        if (opened == null) {
            step = Step.Ready
            return "Card not filled"
        }
        val outcome = fill(opened.parts, false)
        if (asked != round) return null
        return when (outcome) {
            is BrowserTurnCardFillOutcome.Failed -> {
                step = Step.Ready
                outcome.why
            }
            is BrowserTurnCardFillOutcome.Filled -> {
                card = opened
                placed = outcome.parts
                settle()
            }
        }
    }

    /** His tap on a part, for the field he tapped on the page. */
    suspend fun put(kind: BrowserTurnCardPart.Kind): String? {
        val part = card?.parts?.firstOrNull { it.part == kind }
        if (step != Step.ByHand || part == null) return null
        val asked = round
        step = Step.Filling
        val outcome = fill(listOf(part), true)
        if (asked != round) return null
        return when (outcome) {
            is BrowserTurnCardFillOutcome.Failed -> {
                step = Step.ByHand
                outcome.why
            }
            is BrowserTurnCardFillOutcome.Filled -> {
                placed = placed + outcome.parts
                val next = settle()
                if (outcome.parts.isEmpty()) "Tap the field on the page first" else next
            }
        }
    }

    /** The page is gone or away: the card goes with it. */
    fun letGo() {
        round++
        placed = emptySet()
        card = null
        byHand = emptyList()
        if (step != Step.Filled) step = Step.Ready
    }

    /** Filled once the page holds all it must; not every page asks for the name. */
    private fun settle(): String? {
        val held = card ?: return null
        val kinds = held.parts.map { it.part }
        if (!kinds.all { it == BrowserTurnCardPart.Kind.Holder || it in placed }) {
            byHand = kinds
            step = Step.ByHand
            return null
        }
        card = null
        byHand = emptyList()
        step = Step.Filled
        return if (held.code == null) "Type the security code yourself" else null
    }
}

/** The button under the page: ink when it can be filled, its spinner in place, quiet and ticked once filled. */
@Composable
internal fun BrowserTurnFillCard(
    fill: BrowserTurnCardFill,
    saved: SavedLogins,
    scope: CoroutineScope,
    isReady: Boolean,
    say: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var cards by remember { mutableStateOf<List<SavedCard>>(emptyList()) }
    var isPicking by remember { mutableStateOf(false) }
    var isAdding by remember { mutableStateOf(false) }
    val bringFromApp = rememberLoginImport(saved, onProblem = { it?.let(say) }) { outcome, isFile ->
        say(loginImportSummary(outcome, isFile).first)
        scope.launch { cards = saved.cards() }
    }
    LaunchedEffect(saved) { cards = saved.cards() }

    fun use(card: SavedCard) {
        scope.launch {
            var isCancelled = false
            val words = fill.fill { saved.card(card, "Fill ${card.name} on this page", refused = { isCancelled = it == VaultRefusal.Cancelled }) }
            // His own Cancel says nothing. Any other failure reads the cards again: this one may be gone.
            if (words == null || isCancelled) return@launch
            say(words)
            cards = saved.cards()
        }
    }

    val isFilled = fill.step == BrowserTurnCardFill.Step.Filled
    Box(modifier) {
        Pill(
            if (isFilled) "Filled" else "Fill card",
            primary = isReady && !isFilled,
            modifier = Modifier.fillMaxWidth(),
            enabled = isReady,
            isBusy = fill.step == BrowserTurnCardFill.Step.Filling,
            mark = if (isFilled) R.drawable.ic_tick else null,
        ) {
            if (fill.step == BrowserTurnCardFill.Step.Filling) return@Pill
            scope.launch {
                // None known may be none read yet.
                if (cards.isEmpty()) cards = saved.cards()
                when (cards.size) {
                    0 -> isAdding = true
                    1 -> use(cards.single())
                    else -> isPicking = true
                }
            }
        }
        DropdownMenu(expanded = isPicking, onDismissRequest = { isPicking = false }) {
            cards.forEach { card ->
                DropdownMenuItem(
                    text = { Text(card.name + " · " + card.expires) },
                    onClick = {
                        isPicking = false
                        use(card)
                    },
                )
            }
        }
    }
    if (isAdding) {
        AddCardDialog(saved, bringFromApp = { isAdding = false; bringFromApp() }, onDismiss = { isAdding = false }) {
            isAdding = false
            scope.launch { cards = saved.cards() }
        }
    }
}

/** The parts of his card, for fields Life could not tell: he taps a field on the page, then what goes in it. */
@Composable
internal fun BrowserTurnCardParts(
    fill: BrowserTurnCardFill,
    scope: CoroutineScope,
    say: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (fill.byHand.isEmpty()) return
    val brand = Brand.current
    Column(
        modifier
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(Brand.panel))
            .background(brand.card)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(
            "Tap an empty field on the page, then what goes in it.",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = small(brand.ink),
        )
        FlowRow(Modifier.fillMaxWidth(), maxItemsInEachRow = if (isLargeText) 2 else fill.byHand.size) {
            fill.byHand.forEach { kind ->
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .clickable(
                            enabled = fill.step != BrowserTurnCardFill.Step.Filling,
                            role = Role.Button,
                        ) { scope.launch { fill.put(kind)?.let(say) } },
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(kind.label, style = body(brand.ink), maxLines = 1)
                }
            }
        }
    }
}

private val BrowserTurnCardPart.Kind.label
    get() = when (this) {
        BrowserTurnCardPart.Kind.Number -> "Number"
        BrowserTurnCardPart.Kind.Expiry -> "Expiry"
        BrowserTurnCardPart.Kind.Code -> "Code"
        BrowserTurnCardPart.Kind.Holder -> "Name"
    }
