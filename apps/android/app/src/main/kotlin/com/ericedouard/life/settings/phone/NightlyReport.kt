package com.ericedouard.life.settings.phone

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.serialization.Serializable

/** `read_settings`' `nightlyReport`: where alerts reach him, and how the nightly report's email stands (the iPhone's `NightlyReport`). */
@Serializable
data class NightlyReport(
    /** Null while Google can't be read: never "none". */
    val accounts: List<Account>? = null,
    val alertsOn: String,
    val last: Last? = null,
) {
    /** A Google account he connected; without `canSend`, he signed in and left sending out. */
    @Serializable
    data class Account(val address: String, val canSend: Boolean)

    /** The last email to the account it goes to now: `sent`, `failed`, or `unsure` when Gmail never said. */
    @Serializable
    data class Last(val state: String, val at: String, val needsSignIn: Boolean = false)

    sealed interface Act {
        data class TurnOn(val address: String) : Act
        /** He signs in with Google first, on this phone. */
        data object SignIn : Act
        data object Nothing : Act
    }

    /** One way to get it by email, and what a tap on it does. */
    data class Choice(val id: String, val detail: String, val act: Act, val isChosen: Boolean)

    data class Standing(val words: String, val isFlagged: Boolean)

    /** Each account he can get it at; with `chosen`, the one it goes to now, always there. */
    fun choices(chosen: String?): List<Choice> {
        val accounts = accounts ?: return listOf(
            Choice(chosen.orEmpty(), chosen ?: "Google can’t be reached right now", Act.Nothing, chosen != null),
        )
        val held = accounts.map { account ->
            val isNow = account.address.equals(chosen, ignoreCase = true)
            // Google refused the last one, whatever permission it still lists.
            val isRefused = isNow && last?.needsSignIn == true
            Choice(
                account.address,
                if (account.canSend || isNow) account.address else "${account.address}\nAllow sending first",
                if (!account.canSend || isRefused) Act.SignIn else if (isNow) Act.Nothing else Act.TurnOn(account.address),
                isNow,
            )
        }
        return when {
            chosen != null && held.none { it.isChosen } -> listOf(Choice(chosen, chosen, Act.SignIn, true)) + held
            held.isEmpty() -> listOf(Choice("", "Connect Google to get it by email", Act.SignIn, false))
            else -> held
        }
    }

    /**
     * The account a sign-in just made ready for the choice he tapped: one that could not send in `before`, the one he named
     * if he named one. Null when it can't be told which, so nothing is turned on that he did not sign in.
     */
    fun newlyReady(choice: Choice, before: List<Account>): String? = accounts.orEmpty().filter { account ->
        account.canSend && (choice.id.isEmpty() || choice.id == account.address) &&
            before.none { it.address == account.address && it.canSend }
    }.singleOrNull()?.address

    /** What the email to `chosen` last did, said under it. */
    fun standing(chosen: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): Standing {
        val isShort = choices(chosen).any { it.isChosen && it.act == Act.SignIn }
        if (isShort || last?.needsSignIn == true) return Standing("Google needs you to sign in again.", true)
        return when (last?.state) {
            null -> Standing("First one tomorrow morning", false)
            "sent" -> Standing(moment(last.at, now, zone, locale)?.let { "Last sent $it" } ?: "Sent", false)
            "failed" -> Standing("The last one couldn’t be sent. It is on your computer.", true)
            "unsure" -> Standing("The last one may not have arrived. It is on your computer.", false)
            else -> Standing("Unknown", false)
        }
    }

    private fun moment(at: String, now: Instant, zone: ZoneId, locale: Locale): String? {
        val sent = runCatching { Instant.parse(at) }.getOrNull()?.atZone(zone) ?: return null
        val today: LocalDate = now.atZone(zone).toLocalDate()
        val day = when (sent.toLocalDate()) {
            today -> "today"
            today.minusDays(1) -> "yesterday"
            else -> sent.format(DateTimeFormatter.ofPattern("d MMM", locale))
        }
        return "$day, ${sent.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))}"
    }

    /** His tap on a choice that needs a sign-in first, held until that sign-in closes; anything he taps since drops it. */
    class WaitingTap {
        class Tap(val choice: Choice, val before: List<Account>)

        /** The tap now held; null with none. */
        var held: Tap? = null
            private set

        fun hold(choice: Choice, over: NightlyReport) {
            held = Tap(choice, over.accounts.orEmpty())
        }
        fun drop() {
            held = null
        }

        /** The account to turn on for `tap`, asked once, after the read that follows its sign-in; null when none became ready. A tap held since is left for its own read. */
        fun take(tap: Tap?, report: NightlyReport?): String? {
            if (tap == null || tap !== held) return null
            held = null
            return report?.newlyReady(tap.choice, tap.before)
        }
    }
}
