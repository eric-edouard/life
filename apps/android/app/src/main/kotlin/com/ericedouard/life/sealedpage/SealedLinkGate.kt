package com.ericedouard.life.sealedpage

import com.ericedouard.life.shell.LinkAction

/**
 * Single-fire trusted-tap + focused-link + allowlist gate for `life:` links inside a sealed visual WebView.
 *
 * A link opens ONCE only when:
 * 1. `shouldOverrideUrlLoading` receives a `life:<ref>` URL (never `life://`, `http:`, `javascript:`, etc.).
 * 2. A real native single tap (`GestureDetector.onSingleTapUp`) happened within [TAP_WINDOW_MS].
 * 3. `webView.requestFocusNodeHref` confirms the exact same `href` is focused under the tap.
 * 4. The URL-decoded bare ref is plain (`LinkAction.isPlain`) and listed in the server's `refs`.
 */
class SealedLinkGate(private val tapWindowMs: Long = TAP_WINDOW_MS) {
    private var lastTapMs: Long = -1L
    private var tapConsumed: Boolean = true
    private var nextToken: Long = 0L
    private var pendingToken: Long? = null
    private var pendingUrl: String? = null

    /** Records a genuine native single-tap timestamp (from Android `GestureDetector.onSingleTapUp`). */
    fun recordNativeTap(nowMs: Long) {
        lastTapMs = nowMs
        tapConsumed = false
    }

    /**
     * Step 1 (called from `shouldOverrideUrlLoading`): checks scheme and consumes the single native tap token.
     * Returns a non-null token to verify against `requestFocusNodeHref`, or `null` if blocked (no tap, expired,
     * already consumed, or disallowed scheme).
     */
    fun consumeTapForNavigation(url: String?, nowMs: Long): Long? {
        if (url == null || !isLifeRefUrl(url)) return null
        if (tapConsumed || lastTapMs < 0L) return null
        val age = nowMs - lastTapMs
        if (age < 0L || age > tapWindowMs) {
            tapConsumed = true
            return null
        }
        tapConsumed = true
        val token = ++nextToken
        pendingToken = token
        pendingUrl = url
        return token
    }

    /**
     * Step 2 (called when `requestFocusNodeHref` replies): verifies the token is still active (consuming it so
     * it can never fire twice), confirms `focusedHref == requestedUrl`, decodes the bare ref, and validates it
     * against `allowedRefs`. Returns the validated bare ref, or `null`.
     */
    fun resolveFocusedHref(
        token: Long,
        requestedUrl: String,
        focusedHref: String?,
        allowedRefs: Collection<String>,
    ): String? {
        if (pendingToken != token || pendingUrl != requestedUrl) return null
        pendingToken = null
        pendingUrl = null
        if (focusedHref != requestedUrl) return null
        return validatedLifeRef(requestedUrl, allowedRefs)
    }

    /** Clears any pending tap/focus state on reload or teardown. */
    fun reset() {
        lastTapMs = -1L
        tapConsumed = true
        pendingToken = null
        pendingUrl = null
    }

    companion object {
        const val TAP_WINDOW_MS = 1_500L

        /** True only for `life:<non-empty>` and never for `life://...` or any other scheme. */
        fun isLifeRefUrl(url: String): Boolean =
            url.startsWith("life:") && !url.startsWith("life://", ignoreCase = true) && url.length > 5

        /** Validates `rawUrl` (`life:<ref>`) against server-listed `allowedRefs`, returning the decoded bare ref. */
        fun validatedLifeRef(rawUrl: String, allowedRefs: Collection<String>): String? {
            if (!isLifeRefUrl(rawUrl)) return null
            val bare = LinkAction.decoded(rawUrl.removePrefix("life:"))
            if (bare.isEmpty() || !LinkAction.isPlain(bare)) return null
            val normalizedAllowed = allowedRefs.mapTo(mutableSetOf()) { it.removePrefix("life:") }
            return bare.takeIf { it in normalizedAllowed }
        }
    }
}
