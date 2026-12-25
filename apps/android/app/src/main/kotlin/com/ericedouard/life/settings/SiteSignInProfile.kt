package com.ericedouard.life.settings

import android.os.Handler
import android.os.Looper
import androidx.webkit.ProfileStore
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import com.ericedouard.life.sealedpage.SealedProxy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.Executor
import kotlin.coroutines.resume

/**
 * Isolated WebView profile & crash-recovery eraser for C2 network sign-ins (`work-orders.md` C2).
 * Serializes every open/close/startup erase one at a time via a [Mutex], using a marker file so a kill mid-sign-in
 * still erases cookies and web storage on the next `Store` startup.
 */
class SiteSignInProfile(
    private val markerFile: File,
    private val backend: Backend,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    interface Backend {
        fun isSupported(): Boolean
        fun eraseProfile(profileName: String, onDone: () -> Unit)
    }

    private val mutex = Mutex()

    val isSupported: Boolean
        get() = backend.isSupported()

    /** Called once from `Store` startup: if a previous run died mid-sign-in, erases its profile before removing the marker. */
    suspend fun eraseIfMarked() {
        mutex.withLock {
            val marked = withContext(ioDispatcher) { markerFile.exists() }
            if (!marked) return
            if (backend.isSupported()) eraseNow()
            withContext(ioDispatcher) { runCatching { markerFile.delete() } }
        }
    }

    /** Marks the profile active and erases any leftover data before opening the sign-in WebView. */
    suspend fun prepareForOpen(): Boolean = mutex.withLock {
        if (!backend.isSupported()) return false
        withContext(ioDispatcher) {
            markerFile.parentFile?.mkdirs()
            markerFile.writeText("1")
        }
        eraseNow()
        true
    }

    /** Erases cookies, storage, and cache on close (success, failure, or cancel), removing the marker only AFTER erase finishes. */
    suspend fun eraseOnClose() {
        mutex.withLock {
            if (backend.isSupported()) eraseNow()
            withContext(ioDispatcher) { runCatching { markerFile.delete() } }
        }
    }

    private suspend fun eraseNow() {
        suspendCancellableCoroutine<Unit> { cont ->
            backend.eraseProfile(PROFILE_NAME) {
                if (cont.isActive) cont.resume(Unit)
            }
        }
    }

    companion object {
        const val PROFILE_NAME = "life-network-sign-in"
        const val MARKER_FILE = "site-sign-in-active"
    }
}

/**
 * Coordinates T4's `SealedProxy` dead-proxy suspension with C2's isolated sign-in profile so a sealed WebView and a
 * live network sign-in WebView NEVER run together, and `resumeAfterSiteSignIn()` + `eraseOnClose()` ALWAYS run on exit.
 */
class SiteSignInGate(
    private val proxy: SealedProxy,
    private val profile: SiteSignInProfile,
) {
    private val mutex = Mutex()
    private var activeSession: Any? = null

    val isSupported: Boolean
        get() = profile.isSupported

    /**
     * Suspends T4's dead proxy (closing every active sealed WebView first) and erases the isolated sign-in profile
     * before returning `true`. If unsupported, touches nothing and returns `false`. Cancellation-safe.
     */
    suspend fun acquire(session: Any): Boolean = mutex.withLock {
        if (!profile.isSupported) return false
        var proxySuspended = false
        try {
            proxy.suspendForSiteSignIn()
            proxySuspended = true
            val ready = profile.prepareForOpen()
            if (!ready) {
                proxy.resumeAfterSiteSignIn()
                return false
            }
            activeSession = session
            true
        } catch (e: CancellationException) {
            if (proxySuspended) {
                withContext(NonCancellable) {
                    try {
                        profile.eraseOnClose()
                    } finally {
                        proxy.resumeAfterSiteSignIn()
                    }
                }
            }
            throw e
        }
    }

    /** Erases the sign-in profile and then restores T4's proxy back to `Idle` so the next sealed page re-arms first. */
    suspend fun release(session: Any) = withContext(NonCancellable) {
        mutex.withLock {
            if (activeSession !== session) return@withLock
            activeSession = null
            try {
                profile.eraseOnClose()
            } finally {
                proxy.resumeAfterSiteSignIn()
            }
        }
    }
}

/** Real AndroidX WebKit `ProfileStore` + `WebStorageCompat` backend (requires `MULTI_PROFILE` + `DELETE_BROWSING_DATA`). */
object AndroidSiteSignInProfileBackend : SiteSignInProfile.Backend {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { runnable ->
        if (Looper.myLooper() == Looper.getMainLooper()) runnable.run() else mainHandler.post(runnable)
    }

    override fun isSupported(): Boolean = runCatching {
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)
    }.getOrDefault(false)

    override fun eraseProfile(profileName: String, onDone: () -> Unit) {
        mainExecutor.execute {
            val profile = runCatching { ProfileStore.getInstance().getProfile(profileName) }.getOrNull()
            if (profile == null) {
                onDone()
                return@execute
            }
            val clearStorage = {
                val cleared = runCatching {
                    WebStorageCompat.deleteBrowsingData(profile.webStorage) { onDone() }
                    true
                }.getOrDefault(false)
                if (!cleared) onDone()
            }
            val clearedCookies = runCatching {
                profile.cookieManager.removeAllCookies {
                    runCatching { profile.cookieManager.flush() }
                    clearStorage()
                }
                true
            }.getOrDefault(false)
            if (!clearedCookies) clearStorage()
        }
    }
}
