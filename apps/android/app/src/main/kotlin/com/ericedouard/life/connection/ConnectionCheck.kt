package com.ericedouard.life.connection

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readLifeConversation
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairOffer.Line
import com.ericedouard.life.pairing.ask
import java.io.IOException
import okhttp3.OkHttpClient

/** What asking one half of the pairing found, and when (the iPhone's `CheckOutcome` and `ConnectionCheck`). */
data class ConnectionCheck(val found: Found, val at: Long, val reason: String? = null) {
    enum class Found(val word: String) {
        Works("Works"), NoAnswer("No answer"), NotPaired("Not paired"),

        /** It answered, but not what was asked. */
        Unreadable("No answer"),

        /** This phone has no network: it says nothing of the computer. */
        Offline("You’re offline"),

        /** The phone cannot open its own pairing now, so nobody was asked. */
        Unopened("Can’t be read right now"),
    }

    companion object {
        /** The lines of `half`: all under way while it is asked (`check` null), else up to the one that failed; none when
         * nobody could be asked. */
        fun lines(half: Half, check: ConnectionCheck?): List<Line> {
            val words = listOf("Your ${half.answerer} answers", "It knows this phone", "Your thread is ready").take(countOf(half))
            val failed = listOf("Your ${half.answerer} did not answer", "It does not know this phone", "Your thread did not read")
            if (check == null) return listOf(Line(words.first(), isPassed = null))
            val failedAt = when (check.found) {
                Found.Works -> words.size
                Found.NoAnswer -> 0
                Found.NotPaired -> 1
                Found.Unreadable -> words.lastIndex
                Found.Offline, Found.Unopened -> return emptyList()
            }
            return words.take(failedAt).map { Line(it, isPassed = true) } +
                listOfNotNull(failed.getOrNull(failedAt)?.takeIf { failedAt < words.size }?.let { Line(it, isPassed = false, isFailed = true) })
        }

        private fun countOf(half: Half) = if (half == Half.Life) 3 else 2

        /** Asks Life for his thread, as every screen starts from it. */
        suspend fun ofLife(api: LifeAPI, hasNetwork: () -> Boolean, now: () -> Long): ConnectionCheck = try {
            api.readLifeConversation()
            ConnectionCheck(Found.Works, now())
        } catch (e: LifeError) {
            of(Half.Life, e, hasNetwork(), now())
        }

        /** One small read of the voice server, with this phone's token. */
        suspend fun ofVoice(pairing: Pairing, http: OkHttpClient, hasNetwork: () -> Boolean, now: () -> Long): ConnectionCheck = try {
            when (val code = pairing.ask(http)) {
                200 -> ConnectionCheck(Found.Works, now())
                401 -> of(Half.Voice, LifeError.NotPaired, hasNetwork(), now())
                else -> ConnectionCheck(Found.NoAnswer, now(), "The server answered $code. $WAITING")
            }
        } catch (e: IOException) {
            of(Half.Voice, LifeError.of(e), hasNetwork(), now())
        }

        internal fun of(half: Half, error: LifeError, hasNetwork: Boolean, at: Long) = when (error) {
            LifeError.NotPaired, LifeError.UnknownPhone ->
                ConnectionCheck(Found.NotPaired, at, "Your ${half.answerer} does not know this phone any more. Pair again.")
            LifeError.Unreachable, LifeError.StreamDropped, LifeError.TimedOut ->
                if (hasNetwork) silent(half, at)
                else ConnectionCheck(Found.Offline, at, if (half == Half.Life) "Your computer can’t be asked until this phone is back online." else WAITING)
            // Nothing left this phone: no line may say the computer answered.
            LifeError.KeyUnusable -> ConnectionCheck(Found.NoAnswer, at, error.reason)
            // A proxy's page in front of a computer that is gone, or no sign-in for the call to leave with.
            is LifeError.Failed ->
                if (error.isGateways) silent(half, at) else ConnectionCheck(if (error.hasGone) Found.Unreadable else Found.NoAnswer, at, error.reason)
            else -> ConnectionCheck(Found.Unreadable, at, error.reason)
        }

        private const val WAITING = "Recordings wait on this phone."

        private fun silent(half: Half, at: Long) = ConnectionCheck(
            Found.NoAnswer, at,
            if (half == Half.Life) "Your computer did not answer. It may be asleep or offline." else "The server did not answer. $WAITING",
        )
    }
}

/** The checks of one half, one at a time. Asked again while one is under way, it checks once more after it: what that one
 * finds may be older than the reason to ask. */
class ConnectionChecks(private val check: suspend () -> ConnectionCheck?) {
    var last by mutableStateOf<ConnectionCheck?>(null)
        private set
    var isUnderWay by mutableStateOf(false)
        private set
    private var isDue = false

    suspend fun ask() {
        isDue = true
        if (isUnderWay) return
        isUnderWay = true
        try {
            while (isDue) {
                isDue = false
                check()?.let { last = it }
            }
        } finally {
            isUnderWay = false
        }
    }
}
