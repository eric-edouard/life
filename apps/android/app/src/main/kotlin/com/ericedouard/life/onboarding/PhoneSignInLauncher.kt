package com.ericedouard.life.onboarding

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import com.ericedouard.life.connector.ComputerSignInStart
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Builds an Android Custom Tabs intent (falls back cleanly to any default HTTPS browser) without adding a library. */
fun customTabIntent(url: String): Intent =
    Intent(Intent.ACTION_VIEW, url.toUri()).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
        // Standard Custom Tabs protocol extra: Chrome/Firefox/Edge render it as an in-app tab sharing their cookies.
        putExtra("android.support.customtabs.extra.SESSION", null as android.os.IBinder?)
        putExtra("android.support.customtabs.extra.SHOW_TITLE", true)
    }

/** Opens `url` in a Custom Tab or default browser. Returns false if no browser can handle HTTPS. */
fun openInCustomTab(context: Context, url: String): Boolean = try {
    context.startActivity(customTabIntent(url))
    true
} catch (_: ActivityNotFoundException) {
    false
}

/** How a computer sign-in attempted on this phone ended (`PhoneSignInEnd` on iOS). */
sealed interface PhoneSignInEnd {
    data object Done : PhoneSignInEnd
    data object Stopped : PhoneSignInEnd
    /** Only the computer's own window can finish this sign-in. */
    data object AtComputer : PhoneSignInEnd
    data class Failed(val reason: String) : PhoneSignInEnd
}

/**
 * Coordinates one OAuth sign-in on this phone: start on computer, validate loopback URL, bind `SignInListener`, open
 * browser/Custom Tab, guard pairing identity, and finish or cancel on the computer. Pure coroutine runner for unit tests.
 */
class PhoneSignInRunner(
    private val currentPairingId: () -> String?,
    private val startRemote: suspend (pairingId: String, body: Map<String, String>) -> ComputerSignInStart,
    private val finishRemote: suspend (pairingId: String, flow: String, callback: String) -> Unit,
    private val cancelRemote: suspend (pairingId: String, flow: String) -> Unit,
    private val openBrowser: (url: String) -> Boolean,
    private val awaitCallback: suspend (page: SignInPage, open: () -> Boolean) -> Result<String> = ::defaultAwaitCallback,
    private val timeoutMillis: Long = SIGN_IN_TIMEOUT_MILLIS,
) {
    suspend fun run(body: Map<String, String>): PhoneSignInEnd {
        val pairingId = currentPairingId() ?: return PhoneSignInEnd.Failed(LifeError.NotPaired.reason)
        val started = try {
            startRemote(pairingId, body)
        } catch (e: LifeError) {
            return PhoneSignInEnd.Failed(e.reason)
        }
        if (started.atComputer == true || started.flow.isNullOrBlank()) return PhoneSignInEnd.AtComputer
        val flow = started.flow
        val page = started.url?.let(SignInPage::parse) ?: run {
            safeCancel(pairingId, flow)
            return PhoneSignInEnd.AtComputer
        }
        val callbackResult = try {
            withTimeoutOrNull(timeoutMillis) {
                awaitCallback(page) { openBrowser(page.url) }
            } ?: run {
                safeCancel(pairingId, flow)
                return PhoneSignInEnd.Failed("That took too long. Try again.")
            }
        } catch (c: CancellationException) {
            withContext(NonCancellable) { safeCancel(pairingId, flow) }
            throw c
        }
        val callback = callbackResult.getOrElse { err ->
            safeCancel(pairingId, flow)
            return when (err) {
                is SignInListener.Failure.PortTaken ->
                    PhoneSignInEnd.Failed("Another app on this phone is in the way. Finish at your computer.")
                is BrowserUnavailable -> PhoneSignInEnd.AtComputer
                else -> PhoneSignInEnd.Failed("Sign-in wasn’t finished. Try again.")
            }
        }
        if (currentPairingId() != pairingId) {
            safeCancel(pairingId, flow)
            return PhoneSignInEnd.Failed("This phone is paired with another computer now. Try again.")
        }
        return try {
            finishRemote(pairingId, flow, callback)
            PhoneSignInEnd.Done
        } catch (e: LifeError) {
            safeCancel(pairingId, flow)
            PhoneSignInEnd.Failed(e.reason)
        }
    }

    private suspend fun safeCancel(pairingId: String, flow: String) {
        if (currentPairingId() != pairingId) return
        runCatching { cancelRemote(pairingId, flow) }
    }

    object BrowserUnavailable : Exception()

    companion object {
        const val SIGN_IN_TIMEOUT_MILLIS = 300_000L

        private suspend fun defaultAwaitCallback(page: SignInPage, open: () -> Boolean): Result<String> {
            val listener = SignInListener(page)
            return try {
                listener.start()
                if (!open()) return Result.failure(BrowserUnavailable)
                Result.success(listener.callback())
            } catch (e: Throwable) {
                if (e is CancellationException) throw e
                Result.failure(e)
            } finally {
                listener.close()
            }
        }
    }
}
