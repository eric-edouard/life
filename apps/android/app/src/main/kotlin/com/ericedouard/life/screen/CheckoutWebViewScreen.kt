package com.ericedouard.life.screen

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.os.Message
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ProfileStore
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.ericedouard.life.R
import com.ericedouard.life.browserturn.BrowserTurnCookie
import com.ericedouard.life.browserturn.BrowserTurnHandoff
import com.ericedouard.life.browserturn.CheckoutCookieHeader
import com.ericedouard.life.browserturn.handoffBrowserTurn
import com.ericedouard.life.settings.networks.SiteSignInGate
import com.ericedouard.life.settings.networks.SiteSignInPolicy
import com.ericedouard.life.settings.networks.SiteSignInProfile
import com.ericedouard.life.shell.Page
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.openInCustomTab
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.ByteArrayInputStream
import kotlin.coroutines.resume

/**
 * Clean, zero-JS-injection in-app checkout WebView (Tier 2, `CheckoutWebViewPage.swift`).
 * - Acquires [SiteSignInGate] (suspends `SealedProxy`, erases isolated `ProfileStore` profile before open & on exit).
 * - Fetches guest cookies + checkout URL over the Mac link (`POST /browser-turn/handoff`), seeds every valid cookie
 *   via [CheckoutCookieHeader] before `loadUrl`, and falls back immediately via [onOpenOnComputer] on any failure.
 * - Zero `addDocumentStartJavaScript`, zero `addJavascriptInterface`, zero `evaluateJavascript`.
 * - Enables Payment Request / Google Pay via `WebSettingsCompat.setPaymentRequestEnabled`.
 * - Enforces public `https:` in both `shouldOverrideUrlLoading` and `shouldInterceptRequest` (main frame + subresources).
 * - Supports 3DS GET & POST popups via `onCreateWindow` on the same isolated profile with a "Close popup" control.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun CheckoutWebViewScreen(
    launch: BrowserTurnLaunch,
    host: BrowserTurnHost,
    gate: SiteSignInGate,
    page: Page,
    onOpenOnComputer: () -> Unit,
) {
    val brand = Brand.current
    val activity = LocalActivity.current
    val context = LocalContext.current
    val session = remember(launch.card.ref, launch.card.cardVersion) { Any() }
    val holder = remember(session) { CheckoutWebViewHolder() }
    val onFallback by rememberUpdatedState(onOpenOnComputer)
    val card = rememberComputerScreenCard(host.card, launch.answer, isFollowed = false)

    var handoff by remember(session) { mutableStateOf<BrowserTurnHandoff?>(null) }
    var mainWebView by remember(session) { mutableStateOf<WebView?>(null) }
    var currentUrl by remember(session) { mutableStateOf<String?>(null) }
    var currentHost by remember(session) { mutableStateOf(launch.site) }
    var canGoBack by remember(session) { mutableStateOf(false) }
    var hasLoaded by remember(session) { mutableStateOf(false) }
    var popupView by remember(session) { mutableStateOf<WebView?>(null) }
    var popupHost by remember(session) { mutableStateOf<String?>(null) }

    fun closePopup() {
        val child = holder.popupView ?: return
        holder.popupView = null
        popupView = null
        popupHost = null
        destroyCheckoutWebView(child)
    }

    // Payment checkout reaches no screenshot, recording, or recent-apps preview.
    OutOfRecents()
    DisposableEffect(activity) {
        val releaseWindow = SecureWindow.hold(activity?.window)
        onDispose { releaseWindow() }
    }

    // Acquire isolated profile + fetch guest checkout cookies over Mac link before creating the WebView.
    LaunchedEffect(session) {
        if (!gate.isSupported) {
            if (!holder.isDisposed) onFallback()
            return@LaunchedEffect
        }
        val acquired = try {
            gate.acquire(session)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            false
        }
        if (!acquired) {
            if (!holder.isDisposed) onFallback()
            return@LaunchedEffect
        }
        val fetched = try {
            host.life().handoffBrowserTurn(launch.card.ref, launch.card.cardVersion)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }
        val startHost = fetched?.url?.let(SiteSignInPolicy::publicHttpsHost)
        if (fetched == null || startHost == null) {
            if (!holder.isDisposed) onFallback()
            return@LaunchedEffect
        }
        currentUrl = fetched.url
        currentHost = startHost
        handoff = fetched
    }

    // Seed every cookie on the isolated profile and flush BEFORE the first loadUrl.
    LaunchedEffect(mainWebView, handoff) {
        val view = mainWebView ?: return@LaunchedEffect
        val target = handoff ?: return@LaunchedEffect
        if (holder.isDisposed || holder.hasStartedLoad) return@LaunchedEffect
        holder.hasStartedLoad = true
        val seeded = seedCheckoutCookies(target.cookies)
        if (!seeded) {
            if (!holder.isDisposed) onFallback()
            return@LaunchedEffect
        }
        if (!holder.isDisposed) {
            view.loadUrl(target.url)
        }
    }

    // Always destroy both WebViews and release the isolated profile + SealedProxy in app scope on exit.
    DisposableEffect(session) {
        onDispose {
            holder.isDisposed = true
            destroyCheckoutWebView(holder.popupView)
            holder.popupView = null
            destroyCheckoutWebView(holder.mainView)
            holder.mainView = null
            host.scope.launch { gate.release(session) }
        }
    }

    val finish = card.finish
    BackHandler(enabled = finish == null && (popupView != null || canGoBack)) {
        if (popupView != null) {
            closePopup()
        } else {
            holder.mainView?.goBack()
        }
    }

    Box(Modifier.fillMaxSize().background(brand.page), contentAlignment = Alignment.Center) {
        if (finish != null) {
            ComputerScreenFinishView(finish) { card.moveOn(page, finish) }
        } else {
            Column(
                Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .imePadding(),
            ) {
                CheckoutTopBar(
                    host = currentHost,
                    canGoBack = canGoBack && popupView == null,
                    canOpenInChrome = currentUrl != null,
                    onBack = { holder.mainView?.goBack() },
                    onOpenInChrome = { currentUrl?.let { openInCustomTab(context, it) } },
                    onClose = { host.card.pages.back() },
                )

                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    if (handoff != null) {
                        AndroidView(
                            modifier = Modifier.fillMaxSize(),
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    holder.mainView = this
                                    layoutParams = ViewGroup.LayoutParams(
                                        ViewGroup.LayoutParams.MATCH_PARENT,
                                        ViewGroup.LayoutParams.MATCH_PARENT,
                                    )
                                    val profile = ProfileStore.getInstance().getOrCreateProfile(SiteSignInProfile.PROFILE_NAME)
                                    WebViewCompat.setProfile(this, SiteSignInProfile.PROFILE_NAME)
                                    profile.cookieManager.setAcceptCookie(true)
                                    profile.cookieManager.setAcceptThirdPartyCookies(this, true)

                                    configureCheckoutSettings(this, allowPopups = true)
                                    webViewClient = createCheckoutWebViewClient(
                                        onUrlChanged = { url, hostName ->
                                            currentUrl = url
                                            currentHost = hostName
                                        },
                                        onCanGoBackChanged = { canGoBack = it },
                                        onLoaded = { hasLoaded = true },
                                        onRenderGone = { gone ->
                                            destroyCheckoutWebView(gone)
                                            if (holder.mainView === gone) holder.mainView = null
                                            onFallback()
                                        },
                                    )
                                    webChromeClient = object : WebChromeClient() {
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
                                        override fun onGeolocationPermissionsShowPrompt(
                                            origin: String?, callback: GeolocationPermissions.Callback?,
                                        ) {
                                            callback?.invoke(origin, false, false)
                                        }
                                        override fun onPermissionRequest(request: PermissionRequest?) {
                                            request?.deny()
                                        }
                                        override fun onCreateWindow(
                                            view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?,
                                        ): Boolean {
                                            if (view == null || resultMsg == null || holder.isDisposed) return false
                                            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                                            closePopup()
                                            val child = WebView(view.context).apply {
                                                layoutParams = ViewGroup.LayoutParams(
                                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                                )
                                                val childProfile = ProfileStore.getInstance().getOrCreateProfile(SiteSignInProfile.PROFILE_NAME)
                                                WebViewCompat.setProfile(this, SiteSignInProfile.PROFILE_NAME)
                                                childProfile.cookieManager.setAcceptCookie(true)
                                                childProfile.cookieManager.setAcceptThirdPartyCookies(this, true)
                                                configureCheckoutSettings(this, allowPopups = false)
                                                webViewClient = createCheckoutWebViewClient(
                                                    onUrlChanged = { _, hostName -> popupHost = hostName },
                                                    onCanGoBackChanged = {},
                                                    onLoaded = {},
                                                    onRenderGone = { gone ->
                                                        destroyCheckoutWebView(gone)
                                                        if (holder.popupView === gone) {
                                                            holder.popupView = null
                                                            popupView = null
                                                            popupHost = null
                                                        }
                                                    },
                                                )
                                                webChromeClient = object : WebChromeClient() {
                                                    override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
                                                    override fun onCreateWindow(
                                                        view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?,
                                                    ): Boolean = false
                                                    override fun onCloseWindow(window: WebView?) {
                                                        closePopup()
                                                    }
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
                                            }
                                            holder.popupView = child
                                            popupHost = null
                                            popupView = child
                                            transport.webView = child
                                            resultMsg.sendToTarget()
                                            return true
                                        }
                                    }
                                    mainWebView = this
                                }
                            },
                            onRelease = { webView ->
                                destroyCheckoutWebView(webView)
                                if (holder.mainView === webView) holder.mainView = null
                                if (mainWebView === webView) mainWebView = null
                            },
                        )
                    }

                    if (!hasLoaded) {
                        CheckoutLoadingVeil()
                    }

                    val activePopup = popupView
                    if (activePopup != null) {
                        CheckoutPopupOverlay(
                            popup = activePopup,
                            host = popupHost,
                            onClosePopup = ::closePopup,
                        )
                    }

                    card.problem?.let { problem ->
                        Box(
                            Modifier
                                .align(Alignment.BottomCenter)
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                        ) {
                            ComputerScreenCardProblem(
                                problem = problem,
                                onAgain = card::done,
                                onCheck = card::check,
                                onViewCard = { card.open(page) },
                            )
                        }
                    }
                }

                CheckoutBottomBar(
                    doneLabel = if (card.launch.doneOptionId != null) card.launch.doneButtonLabel else null,
                    isDoneEnabled = popupView == null,
                    isDoneBusy = card.isRunning,
                    onOpenOnComputer = onFallback,
                    onDone = card::done,
                )
            }
        }
    }
}

@Composable
private fun CheckoutTopBar(
    host: String,
    canGoBack: Boolean,
    canOpenInChrome: Boolean,
    onBack: () -> Unit,
    onOpenInChrome: () -> Unit,
    onClose: () -> Unit,
) {
    val stacked = isLargeText
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(MIN_TOUCH_TARGET_DP.dp), contentAlignment = Alignment.Center) {
                if (canGoBack) {
                    CheckoutIconButton(R.drawable.ic_back, "Back", onBack)
                }
            }
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                if (host.isNotEmpty()) {
                    CheckoutHostPill(host)
                }
            }
            if (!stacked) {
                CheckoutQuietBarButton(
                    label = "Open in Chrome",
                    enabled = canOpenInChrome,
                    onClick = onOpenInChrome,
                )
            }
            CheckoutIconButton(R.drawable.ic_close, "Close", onClose)
        }
        if (stacked) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                CheckoutQuietBarButton(
                    label = "Open in Chrome",
                    enabled = canOpenInChrome,
                    onClick = onOpenInChrome,
                )
            }
        }
    }
}

@Composable
private fun CheckoutHostPill(host: String) {
    val brand = Brand.current
    Row(
        Modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.card)
            .clearAndSetSemantics { contentDescription = "Secure checkout on $host" }
            .padding(horizontal = 14.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.ic_lock), contentDescription = null, Modifier.size(12.dp), tint = brand.muted)
        var hidden by remember(host) { mutableIntStateOf(0) }
        BasicText(
            if (hidden == 0) host else "…" + host.drop(hidden),
            style = body(brand.ink).copy(textAlign = TextAlign.Center),
            maxLines = 1,
            onTextLayout = {
                if (it.hasVisualOverflow) {
                    val left = it.layoutInput.text.length - it.getLineEnd(it.lineCount - 1)
                    hidden = (hidden + left.coerceAtLeast(1)).coerceAtMost(host.length)
                }
            },
        )
    }
}

@Composable
private fun CheckoutIconButton(icon: Int, label: String, onClick: () -> Unit) {
    val brand = Brand.current
    Box(
        Modifier
            .size(MIN_TOUCH_TARGET_DP.dp)
            .overScreen(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(icon),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = brand.ink,
        )
    }
}

@Composable
private fun CheckoutQuietBarButton(
    label: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Box(
        Modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clip(RoundedCornerShape(50))
            .background(brand.card)
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun CheckoutBottomBar(
    doneLabel: String?,
    isDoneEnabled: Boolean,
    isDoneBusy: Boolean,
    onOpenOnComputer: () -> Unit,
    onDone: () -> Unit,
) {
    val brand = Brand.current
    if (isLargeText) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (doneLabel != null) {
                Pill(
                    text = doneLabel,
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = isDoneEnabled,
                    isBusy = isDoneBusy,
                    onClick = onDone,
                )
            }
            Box(
                Modifier
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clickable(enabled = !isDoneBusy, role = Role.Button, onClick = onOpenOnComputer)
                    .alpha(if (isDoneBusy) 0.45f else 1f)
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText("Open on computer instead", style = small(brand.muted))
            }
        }
    } else {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                    .clickable(enabled = !isDoneBusy, role = Role.Button, onClick = onOpenOnComputer)
                    .alpha(if (isDoneBusy) 0.45f else 1f)
                    .padding(horizontal = 8.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                BasicText("Open on computer instead", style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (doneLabel != null) {
                Pill(
                    text = doneLabel,
                    primary = false,
                    enabled = isDoneEnabled,
                    isBusy = isDoneBusy,
                    onClick = onDone,
                )
            }
        }
    }
}

@Composable
private fun CheckoutPopupOverlay(
    popup: WebView,
    host: String?,
    onClosePopup: () -> Unit,
) {
    val brand = Brand.current
    Column(Modifier.fillMaxSize().background(brand.page)) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(brand.page)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                Modifier.weight(1f).padding(end = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (!host.isNullOrEmpty()) {
                    Icon(painterResource(R.drawable.ic_lock), contentDescription = null, Modifier.size(12.dp), tint = brand.muted)
                }
                BasicText(
                    host?.takeIf { it.isNotEmpty() } ?: "Verification",
                    style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            CheckoutQuietBarButton(label = "Close popup", onClick = onClosePopup)
        }
        key(popup) {
            AndroidView(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                factory = {
                    (popup.parent as? ViewGroup)?.removeView(popup)
                    popup
                },
            )
        }
    }
}

@Composable
private fun CheckoutLoadingVeil() {
    val brand = Brand.current
    var isWaiting by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(CHECKOUT_SPINNER_AFTER_MS)
        isWaiting = true
    }
    if (isWaiting) {
        Column(
            Modifier
                .fillMaxSize()
                .background(brand.page)
                .semantics { liveRegion = LiveRegionMode.Polite },
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        ) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = brand.ink)
            BasicText("Opening checkout", style = small(brand.muted))
        }
    }
}

private class CheckoutWebViewHolder {
    var mainView: WebView? = null
    var popupView: WebView? = null
    @Volatile var isDisposed: Boolean = false
    var hasStartedLoad: Boolean = false
}

private suspend fun seedCheckoutCookies(cookies: List<BrowserTurnCookie>): Boolean = runCatching {
    val profile = ProfileStore.getInstance().getOrCreateProfile(SiteSignInProfile.PROFILE_NAME)
    val cm = profile.cookieManager
    cm.setAcceptCookie(true)
    for (cookie in cookies) {
        val seeded = CheckoutCookieHeader.format(cookie) ?: continue
        suspendCancellableCoroutine<Unit> { cont ->
            cm.setCookie(seeded.url, seeded.header) {
                if (cont.isActive) cont.resume(Unit)
            }
        }
    }
    cm.flush()
    true
}.getOrDefault(false)

@SuppressLint("SetJavaScriptEnabled")
@Suppress("DEPRECATION")
private fun configureCheckoutSettings(webView: WebView, allowPopups: Boolean) {
    val s = webView.settings
    s.javaScriptEnabled = true
    s.domStorageEnabled = true
    s.allowFileAccess = false
    s.allowContentAccess = false
    s.databaseEnabled = false
    s.setGeolocationEnabled(false)
    s.cacheMode = WebSettings.LOAD_NO_CACHE
    s.safeBrowsingEnabled = false
    s.setSupportMultipleWindows(allowPopups)
    s.javaScriptCanOpenWindowsAutomatically = allowPopups
    if (WebViewFeature.isFeatureSupported(WebViewFeature.PAYMENT_REQUEST)) {
        WebSettingsCompat.setPaymentRequestEnabled(s, true)
    }
}

private fun createCheckoutWebViewClient(
    onUrlChanged: (url: String, host: String) -> Unit,
    onCanGoBackChanged: (Boolean) -> Unit,
    onLoaded: () -> Unit,
    onRenderGone: (WebView?) -> Unit,
): WebViewClient = object : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val target = request?.url?.toString()
        return !SiteSignInPolicy.isPublicHttps(target)
    }

    override fun shouldInterceptRequest(
        view: WebView?,
        request: WebResourceRequest?,
    ): WebResourceResponse? {
        val reqUrl = request?.url?.toString()
        return if (SiteSignInPolicy.isPublicHttps(reqUrl)) null else checkoutBlockedResponse()
    }

    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        if (url == null || url == "about:blank") return
        val host = SiteSignInPolicy.publicHttpsHost(url)
        if (host == null) {
            view?.stopLoading()
            return
        }
        onUrlChanged(url, host)
        onCanGoBackChanged(view?.canGoBack() == true)
    }

    override fun onPageFinished(view: WebView?, url: String?) {
        onLoaded()
        onCanGoBackChanged(view?.canGoBack() == true)
        if (url != null) {
            SiteSignInPolicy.publicHttpsHost(url)?.let { host -> onUrlChanged(url, host) }
        }
    }

    override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
        onCanGoBackChanged(view?.canGoBack() == true)
        if (url != null) {
            SiteSignInPolicy.publicHttpsHost(url)?.let { host -> onUrlChanged(url, host) }
        }
    }

    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        onRenderGone(view)
        return true
    }
}

private fun checkoutBlockedResponse(): WebResourceResponse =
    WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

private fun destroyCheckoutWebView(webView: WebView?) {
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

private const val CHECKOUT_SPINNER_AFTER_MS = 300L
