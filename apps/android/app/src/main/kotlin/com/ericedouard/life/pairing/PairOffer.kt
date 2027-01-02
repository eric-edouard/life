package com.ericedouard.life.pairing

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.voiceHttp
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.maclink.addressWords
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.maclink.MacLink
import com.ericedouard.life.toasts.Toast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException

/** What a phone pairs with: Life, and its voice service. */
enum class Half(val title: String, val answerer: String) { Life("Life", "computer"), Voice("Voice service", "server") }

/** A pairing that failed, in words, and whether the link itself was at fault. */
class PairingFailed(val reason: String, val isLink: Boolean = false) : Exception(reason)

/** What a pairing asks of the computer and of this phone (`AppPairDoor`, or a test's). Each throws why it failed. */
interface PairDoor {
    /** The computer takes this phone's requests, proved over its Mac link when the link has one. */
    suspend fun takesThisPhone(link: PairLink): Boolean

    /** Signs in with the code and keeps Life's tokens. */
    suspend fun pairLife(life: LifePairing)

    /** Keeps the voice server's token once the server takes it. */
    suspend fun pairVoice(voice: Pairing)

    /** Reads his thread; why it did not read, or null. */
    suspend fun readThread(): String?
}

/**
 * A link he is asked to confirm, and how far its pairing got (the iPhone's `PairOffer`). A link could come from anywhere,
 * so nothing is asked or kept before his yes. A half that failed keeps the pairing he had; trying again leaves the half
 * that worked alone and proves the code no second time, as Life's sign-in spends it.
 */
class PairOffer(
    val link: PairLink,
    /** It leads elsewhere than the pairing it replaces (`PairingStore.isElsewhere`). */
    val isElsewhere: Boolean = false,
) {
    enum class Phase { Confirming, Pairing, Done }

    /** One half's lines passed, and where and why it failed. */
    data class Run(val passed: Int = 1, val failedAt: Int? = null, val reason: String? = null)

    var phase by mutableStateOf(Phase.Confirming)
        private set
    private val runs = mutableStateMapOf<Half, Run>()
    private val kept = mutableStateMapOf<Half, Boolean>()
    private var hasProved = false
    private var job: Job? = null

    val halves = listOfNotNull(Half.Life.takeIf { link.life != null }, Half.Voice.takeIf { link.server != null })
    val isPaired get() = phase == Phase.Done && halves.all { kept[it] == true && runs[it]?.failedAt == null }
    /** The pairing is kept, though his thread did not read. */
    val isKept get() = phase == Phase.Done && halves.all { kept[it] == true }
    val isEncryptedLink get() = (link.life?.macLink ?: link.server?.macLink) != null

    fun address(half: Half) = if (half == Half.Life) link.life!!.let { addressWords(it.origin, it.macLink) } else link.server!!.host

    /** How it ended, for him who looked away meanwhile. */
    fun ending(): Toast {
        val (done, missing) = halves.partition { kept[it] == true }
        return when {
            isPaired -> Toast("Paired", tone = Toast.Tone.Done)
            isKept -> Toast("Paired", detail = "Your thread hasn’t loaded yet. Life keeps trying.", tone = Toast.Tone.Done)
            // Its code is spent: the same link would be refused.
            done.isNotEmpty() -> Toast(
                "Pairing did not finish", detail = "${done.single().title} is paired. ${missing.single().title} did not pair. Make a new link on your computer.",
                tone = Toast.Tone.Problem,
            )
            else -> Toast("Pairing did not finish", detail = "Open the link again, or make a new one on your computer.", tone = Toast.Tone.Problem)
        }
    }

    /** Why `half` failed; `hadPairing`: it had one before, which still works. */
    fun reason(half: Half, hadPairing: Boolean) =
        runs[half]?.reason?.let { if (hadPairing && kept[half] != true) "$it Your old pairing still works." else it }

    /** A line of a half's progress; null `isPassed`: under way. */
    data class Line(val words: String, val isPassed: Boolean?, val isFailed: Boolean = false)

    /** The lines reached so far, the one under way or failed last. */
    fun lines(half: Half): List<Line> {
        val run = runs[half] ?: Run()
        val words = listOf("The link is valid", "Your ${half.answerer} accepts this phone", "Your thread is ready")
        val failed = listOf("The link did not work", "Your ${half.answerer} did not accept this phone", "Your thread did not read")
        return words.take(if (half == Half.Life) 3 else 2).mapIndexedNotNull { index, line ->
            when {
                run.failedAt == index -> Line(failed[index], isPassed = false, isFailed = true)
                run.failedAt != null && index > run.failedAt -> null
                index < run.passed -> Line(line, isPassed = true)
                index == run.passed && phase == Phase.Pairing -> Line(line, isPassed = null)
                else -> null
            }
        }
    }

    fun start(scope: CoroutineScope, door: PairDoor) {
        if (phase != Phase.Pairing) job = scope.launch { run(door) }
    }

    /** Ends the run under way: a computer that never answers does not trap him. */
    fun cancel() {
        job?.cancel()
        phase = Phase.Confirming
    }

    suspend fun run(door: PairDoor) {
        phase = Phase.Pairing
        val pending = halves.filter { kept[it] != true }
        pending.forEach { runs[it] = Run() }
        val refusal = if (hasProved || pending.isEmpty()) null else failureOf {
            if (!door.takesThisPhone(link)) throw PairingFailed("Your computer did not pair this phone. Make a new link on your computer.")
            hasProved = true
        }
        for (half in halves) {
            if (half in pending) {
                val failure = refusal ?: failureOf { if (half == Half.Life) door.pairLife(link.life!!) else door.pairVoice(link.server!!) }
                if (failure != null) {
                    runs[half] = Run(failedAt = if (failure.isLink) 0 else 1, reason = failure.reason)
                    continue
                }
                kept[half] = true
                runs[half] = Run(passed = 2)
            } else if (runs[half]?.failedAt == null) {
                continue
            }
            if (half == Half.Life) {
                runs[half] = Run(passed = 2)
                val problem = door.readThread()
                runs[half] = if (problem == null) Run(passed = 3) else Run(passed = 2, failedAt = 2, reason = problem)
            }
        }
        phase = Phase.Done
    }

    private suspend fun failureOf(work: suspend () -> Unit): PairingFailed? = try {
        work()
        null
    } catch (e: CancellationException) {
        throw e
    } catch (e: PairingFailed) {
        e
    } catch (_: LifeError.WrongCode) {
        PairingFailed("This code has expired. On your computer, open Life and click Pair an app for a fresh code.", isLink = true)
    } catch (e: LifeError) {
        PairingFailed(e.reason)
    } catch (e: IOException) {
        PairingFailed(LifeError.of(e).reason)
    } catch (_: IllegalArgumentException) {
        // An address no request can be made of, such as port 99999.
        PairingFailed("This link’s address is not valid. Make a new one on your computer.", isLink = true)
    }
}

/** The app's own: over the pairing's Mac link when it has one, kept in `PairingStore`. */
class AppPairDoor(
    private val store: PairingStore, private val macLink: MacLink, private val thread: suspend () -> String?,
) : PairDoor {
    override suspend fun takesThisPhone(link: PairLink) = macLink.takesThisPhone(link)

    override suspend fun pairLife(life: LifePairing) {
        val credentials = runInterruptible(Dispatchers.IO) { LifeOAuth(macLink::client).pair(life) }
        keeping { store.save(credentials) }
    }

    override suspend fun pairVoice(voice: Pairing) {
        voice.check(MCPClient(store, macLink::client).voiceHttp(voice, store.load(), macLink.client(voice.macLink)))
        keeping { store.pairing = voice }
    }

    override suspend fun readThread() = thread()

    private fun keeping(work: () -> Unit) {
        try {
            store.renewIfBroken()
            work()
        } catch (_: Kept.NotKept) {
            throw PairingFailed("This phone could not keep the pairing.")
        }
    }
}

/** One small read of the voice server with this phone's token: the code it answers. */
suspend fun Pairing.ask(http: OkHttpClient): Int {
    val request = Request.Builder().url("${server.trimEnd('/')}/switches").build()
    return runInterruptible(Dispatchers.IO) { http.newCall(request).execute().use { it.code } }
}

private val voiceGatewayCodes = setOf(502, 503, 504, 530)

/** The computer may still be starting voice after accepting the phone. Repeat only the switches read. */
suspend fun Pairing.check(http: OkHttpClient, pause: suspend (Long) -> Unit = ::delay) {
    val first = try {
        ask(http)
    } catch (_: java.net.SocketTimeoutException) {
        null
    }
    val code = if (first == null || first in voiceGatewayCodes) {
        pause(1000L)
        ask(http)
    } else first
    if (code == 401) throw PairingFailed("The server did not accept this link’s token. Make a new one on your computer.")
    if (code in voiceGatewayCodes) throw PairingFailed("Your computer’s voice service isn’t ready yet. Try again in a moment.")
    if (code != 200) throw PairingFailed("The server answered $code.")
}
