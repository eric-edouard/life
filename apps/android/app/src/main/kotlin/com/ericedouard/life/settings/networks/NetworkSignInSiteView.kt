package com.ericedouard.life.settings.networks

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.ericedouard.life.App
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.WeakHashMap

/** Per-window reference-counted `FLAG_SECURE` hold so overlapping views and rotations never drop protection. Main thread only. */
internal object SecureWindow {
    private val holds = WeakHashMap<Window, Int>()

    fun hold(window: Window?): () -> Unit {
        if (window == null) return {}
        val count = (holds[window] ?: 0) + 1
        holds[window] = count
        if (count == 1) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        var released = false
        return {
            if (!released) {
                released = true
                val next = (holds[window] ?: 1) - 1
                if (next <= 0) {
                    holds.remove(window)
                    window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                } else {
                    holds[window] = next
                }
            }
        }
    }
}

/**
 * Isolated Android `WebView` for a C2 messaging network `cookies` step (`work-orders.md` C2, `PhoneSignInWebView.swift`).
 * - Suspends T4's `SealedProxy` before opening and erases its dedicated WebView profile before open & on close.
 * - Enforces public `https:` + step-site boundary in `shouldOverrideUrlLoading`, main-frame `shouldInterceptRequest`,
 *   and `onPageStarted`; off-site navigation ends the flow with a clear sentence.
 * - Captures cookies via the profile's `CookieManager.getCookie`, request headers natively, and `localStorage` +
 *   `extractJs` every 500 ms via `evaluateJavascript` — zero `addJavascriptInterface` bridge.
 * - Sets `FLAG_SECURE`, disables Safe Browsing and multiple windows, and silences console logs.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun NetworkSignInSiteView(
    app: App,
    name: String,
    site: SignInStep.Site,
    isOutOfReach: Boolean,
    onCaptured: (Map<String, String>) -> Unit,
    onFailed: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val activity = LocalActivity.current
    val outOfReach by rememberUpdatedState(isOutOfReach)
    val gate = app.store.siteSignInGate
    val session = remember(site) { Any() }
    val slot = remember(site) { "__life_s_${UUID.randomUUID().toString().replace("-", "")}" }
    val catcher = remember(site) { SiteSignInCatch() }
    val holder = remember(site) { SiteWebViewHolder() }
    val localStorageNames = remember(site) {
        site.fields.flatMap { it.sources }
            .filter { it.type == SignInStep.CookieSource.Kind.LocalStorage }
            .map { it.name }
            .distinct()
    }
    val probeScript = remember(localStorageNames, site.extractJs, slot) {
        SiteSignInPolicy.probeScript(localStorageNames, site.extractJs, slot)
    }

    var isReady by remember(site) { mutableStateOf(false) }
    var hasLoaded by remember(site) { mutableStateOf(false) }

    // FLAG_SECURE while shown (no screenshots or screen recording of credentials/cookies).
    DisposableEffect(activity) {
        val releaseWindow = SecureWindow.hold(activity?.window)
        onDispose { releaseWindow() }
    }

    // Acquire isolated profile + suspend T4's dead proxy BEFORE creating the WebView; always erase + resume on exit.
    LaunchedEffect(session) {
        if (!gate.isSupported) {
            onFailed(SiteSignInPolicy.unsupportedProfileMessage(name))
            return@LaunchedEffect
        }
        val acquired = gate.acquire(session)
        if (!acquired) {
            onFailed(SiteSignInPolicy.unsupportedProfileMessage(name))
        } else {
            isReady = true
        }
    }

    DisposableEffect(session) {
        onDispose {
            holder.isDone = true
            catcher.clear()
            destroySiteWebView(holder.view)
            holder.view = null
            // App-level scope ensures profile erase + SealedProxy.resumeAfterSiteSignIn finish even after navigating away.
            app.store.scope.launch { gate.release(session) }
        }
    }

    fun finishWithFailure(message: String) {
        if (holder.isDone) return
        holder.isDone = true
        catcher.clear()
        holder.view?.stopLoading()
        onFailed(message)
    }

    fun evaluateCapture(webView: WebView) {
        if (holder.isDone || outOfReach) return
        val currentUrl = webView.url ?: return
        if (currentUrl != "about:blank" && !SiteSignInPolicy.isAllowedMainFrame(currentUrl, site.url)) {
            finishWithFailure(SiteSignInPolicy.offSiteMessage(name))
            return
        }
        if (!SiteSignInCatch.matches(currentUrl, site.waitForUrlPattern)) return

        val profile = runCatching { ProfileStore.getInstance().getProfile(SiteSignInProfile.PROFILE_NAME) }.getOrNull()
            ?: return
        val cm = profile.cookieManager
        catcher.cookies = SiteSignInCatch.cookieQueryUrls(currentUrl, site).flatMap { (queryUrl, domain) ->
            SiteSignInCatch.parseCookieHeader(runCatching { cm.getCookie(queryUrl) }.getOrNull(), domain)
        }

        val needsJs = localStorageNames.isNotEmpty() || !site.extractJs.isNullOrBlank()
        fun checkReady() {
            if (holder.isDone || outOfReach) return
            when (val result = catcher.answers(site)) {
                SiteSignInCatch.Answers.Waiting -> {}
                is SiteSignInCatch.Answers.Ready -> {
                    holder.isDone = true
                    catcher.clear()
                    webView.stopLoading()
                    onCaptured(result.values)
                }
            }
        }

        if (!needsJs) {
            checkReady()
            return
        }
        webView.evaluateJavascript(probeScript) { raw ->
            if (holder.isDone) return@evaluateJavascript
            val parsed = SiteSignInPolicy.parseProbeResult(raw)
            if (parsed.localStorage.isNotEmpty()) catcher.localStorage = parsed.localStorage
            if (parsed.extracted.isNotEmpty()) catcher.extracted = parsed.extracted
            checkReady()
        }
    }

    // Poll every 500 ms once loaded until all required fields are captured.
    LaunchedEffect(isReady, hasLoaded, isOutOfReach, session) {
        if (!isReady || !hasLoaded) return@LaunchedEffect
        while (isActive && !holder.isDone) {
            holder.view?.let { evaluateCapture(it) }
            delay(POLL_MILLIS)
        }
    }

    Box(modifier.fillMaxSize()) {
        if (!isReady) return@Box
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                val mainHandler = Handler(Looper.getMainLooper())
                WebView(ctx).apply {
                    holder.view = this
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    // Attach dedicated isolated profile before any network request or cookie write.
                    val profile = ProfileStore.getInstance().getOrCreateProfile(SiteSignInProfile.PROFILE_NAME)
                    WebViewCompat.setProfile(this, SiteSignInProfile.PROFILE_NAME)
                    profile.cookieManager.setAcceptCookie(true)
                    profile.cookieManager.setAcceptThirdPartyCookies(this, true)

                    configureSiteSettings(this, site.userAgent)
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                        WebViewCompat.addDocumentStartJavaScript(this, SiteSignInPolicy.NO_PASSKEYS_SCRIPT, setOf("*"))
                    }
                    webChromeClient = SilentSiteChromeClient()
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                            val target = request?.url?.toString()
                            if (SiteSignInPolicy.isEmbeddedRefusal(target)) {
                                finishWithFailure(SiteSignInPolicy.embeddedRefusedMessage(name))
                                return true
                            }
                            if (!SiteSignInPolicy.isAllowedMainFrame(target, site.url)) {
                                finishWithFailure(SiteSignInPolicy.offSiteMessage(name))
                                return true
                            }
                            return false
                        }

                        override fun shouldInterceptRequest(
                            view: WebView?,
                            request: WebResourceRequest?,
                        ): WebResourceResponse? {
                            val reqUrl = request?.url?.toString()
                            if (request?.isForMainFrame == true) {
                                if (!SiteSignInPolicy.isAllowedMainFrame(reqUrl, site.url)) {
                                    mainHandler.post { finishWithFailure(SiteSignInPolicy.offSiteMessage(name)) }
                                    return blockedResponse()
                                }
                            } else if (!SiteSignInPolicy.isPublicHttps(reqUrl)) {
                                return blockedResponse()
                            }
                            if (reqUrl != null && !holder.isDone && SiteSignInCatch.shouldCaptureRequest(reqUrl, site)) {
                                val headers = request?.requestHeaders?.toMap().orEmpty()
                                mainHandler.post {
                                    if (!holder.isDone) {
                                        catcher.requests += SiteSignInCatch.Request(reqUrl, headers, body = null)
                                        holder.view?.let { evaluateCapture(it) }
                                    }
                                }
                            }
                            return null
                        }

                        override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                            if (url == null || url == "about:blank") return
                            if (SiteSignInPolicy.isEmbeddedRefusal(url)) {
                                finishWithFailure(SiteSignInPolicy.embeddedRefusedMessage(name))
                                return
                            }
                            if (!SiteSignInPolicy.isAllowedMainFrame(url, site.url)) {
                                finishWithFailure(SiteSignInPolicy.offSiteMessage(name))
                                return
                            }
                            view?.evaluateJavascript(SiteSignInPolicy.NO_PASSKEYS_SCRIPT, null)
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            if (view == null || holder.isDone) return
                            hasLoaded = true
                            view.evaluateJavascript(SiteSignInPolicy.NO_PASSKEYS_SCRIPT, null)
                            evaluateCapture(view)
                        }

                        override fun onReceivedError(
                            view: WebView?,
                            request: WebResourceRequest?,
                            error: WebResourceError?,
                        ) {
                            if (request?.isForMainFrame == true) {
                                finishWithFailure("$name couldn’t load on this phone. Try again, or sign in on your computer.")
                            }
                        }

                        override fun onReceivedHttpError(
                            view: WebView?,
                            request: WebResourceRequest?,
                            errorResponse: WebResourceResponse?,
                        ) {
                            if (request?.isForMainFrame == true &&
                                SiteSignInPolicy.isEmbeddedRefusal(request.url?.toString(), errorResponse?.statusCode)
                            ) {
                                finishWithFailure(SiteSignInPolicy.embeddedRefusedMessage(name))
                            }
                        }

                        override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                            destroySiteWebView(view)
                            holder.view = null
                            finishWithFailure("The sign-in page stopped unexpectedly. Try again, or sign in on your computer.")
                            return true
                        }
                    }

                    if (SiteSignInPolicy.isAllowedMainFrame(site.url, site.url)) {
                        loadUrl(site.url)
                    } else {
                        finishWithFailure(SiteSignInPolicy.offSiteMessage(name))
                    }
                }
            },
            onRelease = { webView ->
                destroySiteWebView(webView)
                if (holder.view === webView) holder.view = null
            },
        )
    }
}

private const val POLL_MILLIS = 500L

private class SiteWebViewHolder {
    var view: WebView? = null
    @Volatile var isDone: Boolean = false
}

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun configureSiteSettings(webView: WebView, userAgent: String?) {
    val s = webView.settings
    s.javaScriptEnabled = true
    s.domStorageEnabled = true
    s.allowFileAccess = false
    s.allowContentAccess = false
    s.databaseEnabled = false
    s.setGeolocationEnabled(false)
    s.cacheMode = WebSettings.LOAD_NO_CACHE
    s.safeBrowsingEnabled = false
    s.setSupportMultipleWindows(false)
    s.javaScriptCanOpenWindowsAutomatically = false
    if (!userAgent.isNullOrBlank()) s.userAgentString = userAgent
    val desktop = SiteSignInPolicy.prefersDesktopContent(userAgent)
    s.useWideViewPort = desktop
    s.loadWithOverviewMode = desktop
}

private fun blockedResponse(): WebResourceResponse =
    WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

/** Silences console messages (no tokens in logcat), blocks second windows, and denies hardware permissions. */
private class SilentSiteChromeClient : WebChromeClient() {
    override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
    override fun onCreateWindow(
        view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?,
    ): Boolean = false
    override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
        result?.cancel()
        return true
    }
    override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
        result?.cancel()
        return true
    }
    override fun onJsPrompt(
        view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult?,
    ): Boolean {
        result?.cancel()
        return true
    }
    override fun onGeolocationPermissionsShowPrompt(
        origin: String?, callback: GeolocationPermissions.Callback?,
    ) {
        callback?.invoke(origin, false, false)
    }
    override fun onPermissionRequest(request: PermissionRequest?) {
        request?.deny()
    }
}

private fun destroySiteWebView(webView: WebView?) {
    if (webView == null) return
    runCatching {
        webView.stopLoading()
        webView.webChromeClient = null
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.clearHistory()
        webView.clearCache(true)
        webView.destroy()
    }
}
