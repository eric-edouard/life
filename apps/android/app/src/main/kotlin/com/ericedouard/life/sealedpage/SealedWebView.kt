package com.ericedouard.life.sealedpage

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color as AndroidColor
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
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
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.webkit.WebViewCompat
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.ui.Brand
import kotlinx.coroutines.delay
import java.io.ByteArrayInputStream
import kotlin.math.roundToInt

/**
 * Isolated offline WebView for a `LifeBlock.Visual` (`sealed-pages.md`, A094 & A177).
 * Falls back cleanly to [fallback] whenever WebView < 123, `PROXY_OVERRIDE` is missing, C2 site sign-in is active,
 * TalkBack is on, digest fails, 10 s foreground watchdog expires, or a second renderer crash occurs.
 */
@Composable
fun SealedVisualView(
    visual: LifeBlock.Visual,
    proxy: SealedProxy,
    heights: VisualHeightStore,
    onOpenRef: (String) -> Unit,
    fallback: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val isDark = isSystemInDarkTheme()
    val fontScale = LocalConfiguration.current.fontScale
    val proxyState by proxy.state.collectAsStateWithLifecycle()
    val talkBackOn = rememberTalkBackEnabled(context)
    val webViewMajor = remember(context) {
        SealedFallback.parseChromiumMajor(WebViewCompat.getCurrentWebViewPackage(context)?.versionName)
    }
    val digest = remember(visual.html) { SealedDigest.shortDigest(visual.html) }
    val digestValid = remember(visual.html, visual.digest) { SealedDigest.verifyVisual(visual.html, visual.digest) }

    var containerWidthDp by remember { mutableIntStateOf(360) }
    val widthBucket = VisualHeightStore.widthBucket(containerWidthDp)
    val cacheKey = VisualHeightStore.key(digest, containerWidthDp, fontScale)

    var lifecycle by remember(visual.html) {
        mutableStateOf(SealedLifecycle().resetForNewContent(hasCachedHeight = heights.exactHeight(cacheKey) != null))
    }
    var measuredHeightDp by remember(visual.html, widthBucket, fontScale) {
        mutableStateOf(heights.exactHeight(cacheKey))
    }
    var proxyReady by remember(visual.html, proxyState) {
        mutableStateOf(proxyState == SealedProxy.State.Armed)
    }

    val shouldFallback = SealedFallback.shouldFallback(
        webViewMajor = webViewMajor,
        proxySupported = proxy.isSupported,
        proxySuspendedForSignIn = proxyState == SealedProxy.State.SuspendedForSignIn,
        talkBackOn = talkBackOn,
        digestValid = digestValid,
        failed = lifecycle.failed,
    )

    LaunchedEffect(visual.html, shouldFallback, proxyState) {
        if (!shouldFallback && proxyState != SealedProxy.State.Armed) {
            proxyReady = proxy.ensureArmed()
            if (!proxyReady && proxy.state.value != SealedProxy.State.SuspendedForSignIn) {
                lifecycle = lifecycle.onFailure()
            }
        }
    }

    val isResumed = rememberIsResumed()
    var activeWebView by remember { mutableStateOf<WebView?>(null) }

    // 10 s foreground watchdog: giving up also terminates the shared renderer process.
    LaunchedEffect(visual.html, lifecycle.reloadGeneration, isResumed, shouldFallback, proxyReady) {
        if (shouldFallback || !proxyReady || !isResumed || lifecycle.hasPainted || lifecycle.failed) return@LaunchedEffect
        val gen = lifecycle.reloadGeneration
        delay(SealedLifecycle.FOREGROUND_TIMEOUT_MS)
        val timedOut = lifecycle.onWatchdogTimeout(gen)
        lifecycle = timedOut
        if (timedOut.failed) {
            terminateAndDestroy(activeWebView)
            activeWebView = null
        }
    }

    if (shouldFallback) {
        fallback()
        return
    }

    val placeholderHeightDp = measuredHeightDp
        ?: heights.height(cacheKey, digest)
        ?: VisualHeightStore.DEFAULT_HEIGHT_DP

    val htmlBytes = remember(visual.html, lifecycle.reloadGeneration) {
        SealedPolicy.wrappedVisualHtml(
            fragment = visual.html,
            isDark = isDark,
            textScale = fontScale.toDouble(),
        ).toByteArray(Charsets.UTF_8)
    }

    Box(
        Modifier
            .fillMaxWidth()
            .onSizeChanged { size ->
                if (size.width > 0) {
                    val nextWidth = (size.width / density.density).roundToInt().coerceAtLeast(1)
                    if (VisualHeightStore.widthBucket(nextWidth) != widthBucket) {
                        containerWidthDp = nextWidth
                        val nextKey = VisualHeightStore.key(digest, nextWidth, fontScale)
                        measuredHeightDp = heights.exactHeight(nextKey)
                        lifecycle = lifecycle.dropHeldHeight()
                    }
                }
            }
            .then(
                if (lifecycle.hasPainted) {
                    Modifier.heightIn(min = VisualHeightStore.MIN_HEIGHT_DP.dp, max = VisualHeightStore.MAX_HEIGHT_DP.dp)
                } else {
                    Modifier.height(placeholderHeightDp.dp).clipToBounds()
                },
            ),
    ) {
        if (!lifecycle.hasPainted) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(placeholderHeightDp.dp)
                    .clip(RoundedCornerShape(Brand.block))
                    .background(Brand.current.card),
            )
        }
        if (proxyReady) {
            key(digest, lifecycle.reloadGeneration) {
                SealedWebViewHost(
                    origin = SealedPolicy.VISUAL_ORIGIN,
                    documentBytes = htmlBytes,
                    allowsScripts = true,
                    isInline = true,
                    isDark = isDark,
                    fontScale = fontScale,
                    allowedRefs = visual.refs,
                    proxy = proxy,
                    onOpenRef = onOpenRef,
                    onWebViewChanged = { activeWebView = it },
                    onMeasuredHeightPx = { px ->
                        val dp = (px / density.density).roundToInt()
                            .coerceIn(VisualHeightStore.MIN_HEIGHT_DP, VisualHeightStore.MAX_HEIGHT_DP)
                        if (!lifecycle.hasPainted) {
                            val next = lifecycle.onHeightMeasured(dp)
                            lifecycle = next
                            if (next.hasPainted) {
                                val resting = next.heldHeightDp ?: dp
                                measuredHeightDp = resting
                                heights.store(resting, cacheKey, digest)
                            }
                        } else if (SealedLifecycle.shouldApplyPostPaintHeight(measuredHeightDp, dp, hasPainted = true)) {
                            measuredHeightDp = dp
                            heights.store(dp, cacheKey, digest)
                        }
                    },
                    onPageFinished = {
                        val next = lifecycle.onPageFinished()
                        lifecycle = next
                        if (next.hasPainted) {
                            next.heldHeightDp?.let { resting ->
                                measuredHeightDp = resting
                                heights.store(resting, cacheKey, digest)
                            }
                        }
                    },
                    onRenderProcessGone = {
                        activeWebView = null
                        lifecycle = lifecycle.onRenderProcessGone()
                    },
                    onFailure = {
                        lifecycle = lifecycle.onFailure()
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (lifecycle.hasPainted) Modifier else Modifier.wrapContentHeight(align = Alignment.Top, unbounded = true))
                        .heightIn(min = VisualHeightStore.MIN_HEIGHT_DP.dp, max = VisualHeightStore.MAX_HEIGHT_DP.dp)
                        .alpha(if (lifecycle.hasPainted) 1f else 0f),
                )
            }
        }
    }
}

/**
 * Isolated offline WebView for a digest-verified private artifact preview (A099).
 * Runs scripts ONLY when `allowsScripts` is true (`format == "html"` and host sandbox allowed scripts),
 * with the same Walls 1–4 lockdown and zero links leaving the preview.
 */
@Composable
fun SealedPreviewWebView(
    prepared: PreparedArtifactPreview,
    allowsScripts: Boolean,
    proxy: SealedProxy,
    onFailed: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val isDark = isSystemInDarkTheme()
    val fontScale = LocalConfiguration.current.fontScale
    val proxyState by proxy.state.collectAsStateWithLifecycle()
    val talkBackOn = rememberTalkBackEnabled(context)
    val webViewMajor = remember(context) {
        SealedFallback.parseChromiumMajor(WebViewCompat.getCurrentWebViewPackage(context)?.versionName)
    }

    var lifecycle by remember(prepared) { mutableStateOf(SealedLifecycle()) }
    var proxyReady by remember(prepared, proxyState) {
        mutableStateOf(proxyState == SealedProxy.State.Armed)
    }

    val blocked = SealedFallback.shouldFallback(
        webViewMajor = webViewMajor,
        proxySupported = proxy.isSupported,
        proxySuspendedForSignIn = proxyState == SealedProxy.State.SuspendedForSignIn,
        talkBackOn = talkBackOn,
        digestValid = true,
        failed = lifecycle.failed,
    )

    LaunchedEffect(blocked) {
        if (blocked) onFailed()
    }

    LaunchedEffect(prepared, blocked, proxyState) {
        if (!blocked && proxyState != SealedProxy.State.Armed) {
            proxyReady = proxy.ensureArmed()
            if (!proxyReady && proxy.state.value != SealedProxy.State.SuspendedForSignIn) {
                lifecycle = lifecycle.onFailure()
            }
        }
    }

    val isResumed = rememberIsResumed()
    var activeWebView by remember { mutableStateOf<WebView?>(null) }

    LaunchedEffect(prepared, lifecycle.reloadGeneration, isResumed, blocked, proxyReady) {
        if (blocked || !proxyReady || !isResumed || lifecycle.hasPainted || lifecycle.failed) return@LaunchedEffect
        val gen = lifecycle.reloadGeneration
        delay(SealedLifecycle.FOREGROUND_TIMEOUT_MS)
        val timedOut = lifecycle.onWatchdogTimeout(gen)
        lifecycle = timedOut
        if (timedOut.failed) {
            terminateAndDestroy(activeWebView)
            activeWebView = null
        }
    }

    if (blocked || !proxyReady) return

    val documentBytes = remember(prepared, allowsScripts, lifecycle.reloadGeneration) {
        SealedPolicy.wrappedArtifactHtml(prepared.documentHTML, allowsScripts).toByteArray(Charsets.UTF_8)
    }

    key(prepared, lifecycle.reloadGeneration) {
        SealedWebViewHost(
            origin = SealedPolicy.PREVIEW_ORIGIN,
            documentBytes = documentBytes,
            allowsScripts = allowsScripts,
            isInline = false,
            isDark = isDark,
            fontScale = fontScale,
            allowedRefs = emptyList(),
            proxy = proxy,
            onOpenRef = null,
            onWebViewChanged = { activeWebView = it },
            onMeasuredHeightPx = {},
            onPageFinished = { lifecycle = lifecycle.onPreviewPainted() },
            onRenderProcessGone = {
                activeWebView = null
                lifecycle = lifecycle.onRenderProcessGone()
            },
            onFailure = { lifecycle = lifecycle.onFailure() },
            modifier = modifier.fillMaxSize(),
        )
    }
}

@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
private fun SealedWebViewHost(
    origin: String,
    documentBytes: ByteArray,
    allowsScripts: Boolean,
    isInline: Boolean,
    isDark: Boolean,
    fontScale: Float,
    allowedRefs: List<String>,
    proxy: SealedProxy,
    onOpenRef: ((String) -> Unit)?,
    onWebViewChanged: (WebView?) -> Unit,
    onMeasuredHeightPx: (Int) -> Unit,
    onPageFinished: () -> Unit,
    onRenderProcessGone: () -> Unit,
    onFailure: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val holder = remember { WebViewHolder() }
    val linkGate = remember { SealedLinkGate() }
    holder.allowedRefs = allowedRefs
    holder.onOpenRef = onOpenRef

    DisposableEffect(proxy, holder) {
        val unregister = proxy.registerActive {
            destroyWebView(holder.view)
            holder.view = null
            linkGate.reset()
            onWebViewChanged(null)
        }
        onDispose {
            unregister()
            destroyWebView(holder.view)
            holder.view = null
            linkGate.reset()
            onWebViewChanged(null)
        }
    }

    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            val mainHandler = Handler(Looper.getMainLooper())
            WebView(ctx).apply {
                holder.view = this
                onWebViewChanged(this)
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    if (isInline) ViewGroup.LayoutParams.WRAP_CONTENT else ViewGroup.LayoutParams.MATCH_PARENT,
                )
                setBackgroundColor(AndroidColor.TRANSPARENT)
                overScrollMode = View.OVER_SCROLL_NEVER
                if (isInline) isVerticalScrollBarEnabled = false
                configureSealedSettings(this, allowsScripts)

                val gestureDetector = GestureDetector(
                    ctx,
                    object : GestureDetector.SimpleOnGestureListener() {
                        override fun onSingleTapUp(e: MotionEvent): Boolean {
                            linkGate.recordNativeTap(SystemClock.uptimeMillis())
                            return false
                        }
                    },
                )
                setOnTouchListener { _, event ->
                    gestureDetector.onTouchEvent(event)
                    false
                }

                if (isInline) {
                    addOnLayoutChangeListener { view, _, top, _, bottom, _, _, _, _ ->
                        val measured = bottom - top
                        if (measured > 0 && holder.pageFinished) {
                            onMeasuredHeightPx(measured)
                        } else if (view is WebView && view.contentHeight > 0 && holder.pageFinished) {
                            val px = (view.contentHeight * view.resources.displayMetrics.density).roundToInt()
                            if (px > 0) onMeasuredHeightPx(px)
                        }
                    }
                }

                webChromeClient = SealedChromeClient()
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?,
                    ): WebResourceResponse {
                        val method = request?.method
                        val url = request?.url?.toString()
                        val isMainFrame = request?.isForMainFrame == true
                        return if (SealedPolicy.isAllowedDocumentRequest(method, url, origin, isMainFrame)) {
                            WebResourceResponse(
                                "text/html",
                                "utf-8",
                                200,
                                "OK",
                                SealedPolicy.responseHeaders(allowsScripts),
                                ByteArrayInputStream(documentBytes),
                            )
                        } else {
                            WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                403,
                                "Blocked",
                                SealedPolicy.blockedHeaders(),
                                ByteArrayInputStream(ByteArray(0)),
                            )
                        }
                    }

                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val url = request?.url?.toString()
                        val open = holder.onOpenRef
                        val refs = holder.allowedRefs
                        if (view != null && url != null && open != null && refs.isNotEmpty()) {
                            val token = linkGate.consumeTapForNavigation(url, SystemClock.uptimeMillis())
                            if (token != null) {
                                val msg = Message.obtain(
                                    Handler(Looper.getMainLooper()) { reply ->
                                        val focused = reply.data.getString("url")
                                        val ref = linkGate.resolveFocusedHref(token, url, focused, holder.allowedRefs)
                                        if (ref != null) open(ref)
                                        true
                                    },
                                )
                                view.requestFocusNodeHref(msg)
                            }
                        }
                        // Unconditionally cancel all WebView navigations.
                        return true
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        if (view == null || url != origin) return
                        if (allowsScripts) {
                            view.evaluateJavascript(SealedPolicy.LOCKDOWN_VERIFY_SCRIPT) { raw ->
                                if (raw != "true") {
                                    onFailure()
                                } else {
                                    holder.pageFinished = true
                                    onPageFinished()
                                    if (isInline) {
                                        val px = view.height.takeIf { it > 0 }
                                            ?: (view.contentHeight * view.resources.displayMetrics.density).roundToInt()
                                        if (px > 0) mainHandler.post { onMeasuredHeightPx(px) }
                                    }
                                }
                            }
                        } else {
                            holder.pageFinished = true
                            onPageFinished()
                        }
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?,
                    ) {
                        if (request?.isForMainFrame == true) onFailure()
                    }

                    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                        destroyWebView(view)
                        holder.view = null
                        linkGate.reset()
                        onRenderProcessGone()
                        // Always return true so Android never kills the app process.
                        return true
                    }
                }

                holder.lastIsDark = isDark
                holder.lastFontScale = fontScale
                if (proxy.state.value == SealedProxy.State.Armed) {
                    loadUrl(origin)
                } else {
                    destroyWebView(this)
                    holder.view = null
                    onWebViewChanged(null)
                }
            }
        },
        update = { webView ->
            if (isInline && allowsScripts && holder.pageFinished &&
                (holder.lastIsDark != isDark || holder.lastFontScale != fontScale)
            ) {
                holder.lastIsDark = isDark
                holder.lastFontScale = fontScale
                webView.evaluateJavascript(SealedPolicy.themeUpdateScript(isDark, fontScale.toDouble()), null)
            }
        },
        onRelease = { webView ->
            destroyWebView(webView)
            if (holder.view === webView) holder.view = null
            linkGate.reset()
        },
    )
}

private class WebViewHolder {
    var view: WebView? = null
    var pageFinished: Boolean = false
    var lastIsDark: Boolean? = null
    var lastFontScale: Float? = null
    var allowedRefs: List<String> = emptyList()
    var onOpenRef: ((String) -> Unit)? = null
}

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun configureSealedSettings(webView: WebView, allowsScripts: Boolean) {
    val s = webView.settings
    s.javaScriptEnabled = allowsScripts
    s.allowFileAccess = false
    s.allowContentAccess = false
    s.domStorageEnabled = false
    s.databaseEnabled = false
    s.setGeolocationEnabled(false)
    s.cacheMode = WebSettings.LOAD_NO_CACHE
    s.safeBrowsingEnabled = false
    s.textZoom = 100
    s.blockNetworkLoads = true
    s.setSupportMultipleWindows(false)
    s.javaScriptCanOpenWindowsAutomatically = false
    s.mediaPlaybackRequiresUserGesture = true
    s.useWideViewPort = false
    s.loadWithOverviewMode = false
    s.setSupportZoom(false)
    s.builtInZoomControls = false
    s.displayZoomControls = false
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)
}

/** Silences console output, JS dialogs, new windows, geolocation and hardware permissions. */
private class SealedChromeClient : WebChromeClient() {
    override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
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
    override fun onCreateWindow(
        view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?,
    ): Boolean = false
    override fun onGeolocationPermissionsShowPrompt(
        origin: String?, callback: GeolocationPermissions.Callback?,
    ) {
        callback?.invoke(origin, false, false)
    }
    override fun onPermissionRequest(request: PermissionRequest?) {
        request?.deny()
    }
}

private fun destroyWebView(webView: WebView?) {
    if (webView == null) return
    check(Looper.myLooper() == Looper.getMainLooper()) { "Sealed WebView teardown must run on the main thread" }
    runCatching {
        webView.stopLoading()
        webView.webChromeClient = null
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.clearHistory()
        webView.clearCache(false)
        webView.destroy()
    }
}

private fun terminateAndDestroy(webView: WebView?) {
    if (webView == null) return
    runCatching { webView.webViewRenderProcess?.terminate() }
    destroyWebView(webView)
}

@Composable
private fun rememberTalkBackEnabled(context: Context): Boolean {
    val manager = remember(context) { context.getSystemService(AccessibilityManager::class.java) }
    var enabled by remember(manager) { mutableStateOf(manager?.isTouchExplorationEnabled == true) }
    DisposableEffect(manager) {
        if (manager == null) return@DisposableEffect onDispose {}
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { isOn -> enabled = isOn }
        manager.addTouchExplorationStateChangeListener(listener)
        enabled = manager.isTouchExplorationEnabled
        onDispose { manager.removeTouchExplorationStateChangeListener(listener) }
    }
    return enabled
}

@Composable
private fun rememberIsResumed(): Boolean {
    val owner = LocalLifecycleOwner.current
    var resumed by remember(owner) { mutableStateOf(owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, _ ->
            resumed = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    return resumed
}
