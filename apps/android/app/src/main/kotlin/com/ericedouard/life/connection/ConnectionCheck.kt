package com.ericedouard.life.connection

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
    }

    companion object {
        /** The lines of `half`: all under way while it is asked (`check` null), else up to the one that failed. */
        fun lines(half: Half, check: ConnectionCheck?): List<Line> {
            val words = listOf("Your ${half.answerer} answers", "It knows this phone", "Your thread is ready").take(countOf(half))
            val failed = listOf("Your ${half.answerer} did not answer", "It does not know this phone", "Your thread did not read")
            if (check == null) return listOf(Line(words.first(), isPassed = null))
            val failedAt = when (check.found) {
                Found.Works -> words.size
                Found.NoAnswer -> 0
                Found.NotPaired -> 1
                Found.Unreadable -> words.lastIndex
            }
            return words.take(failedAt).map { Line(it, isPassed = true) } +
                listOfNotNull(failed.getOrNull(failedAt)?.takeIf { failedAt < words.size }?.let { Line(it, isPassed = false, isFailed = true) })
        }

        private fun countOf(half: Half) = if (half == Half.Life) 3 else 2

        /** Asks Life for his thread, as every screen starts from it. */
        suspend fun ofLife(api: LifeAPI, now: () -> Long): ConnectionCheck = try {
            api.readLifeConversation()
            ConnectionCheck(Found.Works, now())
        } catch (e: LifeError) {
            of(Half.Life, e, now())
        }

        /** One small read of the voice server, with this phone's token. */
        suspend fun ofVoice(pairing: Pairing, http: OkHttpClient, now: () -> Long): ConnectionCheck = try {
            when (val code = pairing.ask(http)) {
                200 -> ConnectionCheck(Found.Works, now())
                401 -> of(Half.Voice, LifeError.NotPaired, now())
                else -> ConnectionCheck(Found.NoAnswer, now(), "The server answered $code. Recordings wait on this phone.")
            }
        } catch (e: IOException) {
            of(Half.Voice, LifeError.of(e), now())
        }

        internal fun of(half: Half, error: LifeError, at: Long) = when (error) {
            LifeError.NotPaired, LifeError.UnknownPhone ->
                ConnectionCheck(Found.NotPaired, at, "Your ${half.answerer} does not know this phone any more. Pair again.")
            LifeError.Unreachable, LifeError.StreamDropped, LifeError.TimedOut -> ConnectionCheck(
                Found.NoAnswer, at,
                if (half == Half.Life) "Your computer did not answer. It may be asleep or offline."
                else "The server did not answer. Recordings wait on this phone.",
            )
            // Nothing left this phone: no line may say the computer answered.
            LifeError.KeyUnusable -> ConnectionCheck(Found.NoAnswer, at, error.reason)
            else -> ConnectionCheck(Found.Unreadable, at, error.reason)
        }
    }
}
