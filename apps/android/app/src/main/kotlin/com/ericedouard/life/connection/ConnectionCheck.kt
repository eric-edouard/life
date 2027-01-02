package com.ericedouard.life.connection

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairOffer.Line
import com.ericedouard.life.pairing.ask
import com.ericedouard.life.thread.ThreadModel
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import okhttp3.OkHttpClient

/** What asking one half of the pairing found, and when (the iPhone's `CheckOutcome` and `ConnectionCheck`). */
data class ConnectionCheck(val found: Found, val at: Long, val reason: String? = null) {
    enum class Found(val word: String) {
        Works("Works"), NoAnswer("No answer"), NotPaired("Not paired"),

        /** It answered, but not what was asked. */
        Unreadable("No answer"),

        /** This phone has no network: it says nothing of the computer. */
        Offline("You’re offline"),

        /** Its sign-in failed for now: whoever answered it, the computer or one in front, is not known. */
        NotSignedIn("Not signed in"),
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
                Found.Offline -> return emptyList()
                Found.NotSignedIn -> return listOf(Line("This phone could not sign in", isPassed = false, isFailed = true))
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
                ConnectionCheck(
                    Found.NotPaired, at,
                    if (half == Half.Life) OutOfReachReason.UNKNOWN_PHONE_CONNECTION_LINE
                    else OutOfReachReason.UNKNOWN_PHONE_VOICE_LINE,
                )
            LifeError.Unreachable, LifeError.StreamDropped, LifeError.TimedOut ->
                if (hasNetwork) silent(half, at)
                else ConnectionCheck(Found.Offline, at, if (half == Half.Life) "Your computer can’t be asked until this phone is back online." else WAITING)
            // Nothing left this phone: no line may say the computer answered.
            LifeError.KeyUnusable -> ConnectionCheck(Found.NoAnswer, at, error.reason)
            // A proxy's page in front of a computer that is gone, or no sign-in for the call to leave with (`hasGone` false).
            is LifeError.Failed ->
                if (error.isGateways) silent(half, at) else ConnectionCheck(if (error.hasGone) Found.Unreadable else Found.NotSignedIn, at, error.reason)
            else -> ConnectionCheck(Found.Unreadable, at, error.reason)
        }

        private const val WAITING = "Recordings wait on this phone."

        private fun silent(half: Half, at: Long) = ConnectionCheck(
            Found.NoAnswer, at,
            if (half == Half.Life) "Your computer did not answer. It may be asleep or offline." else "The server did not answer. $WAITING",
        )
    }
}

/** Each time the rest of the app finds the computer gone or back, or the phone is on another network: what a check found may
 * no longer hold. */
fun changesOfReach(thread: ThreadModel, network: StateFlow<*>): Flow<*> =
    combine(snapshotFlow { (thread.problem == null) to thread.outOfReachReason }, network) { reach, on -> reach to on }.distinctUntilChanged().drop(1)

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
