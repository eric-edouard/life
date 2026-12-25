package com.ericedouard.life.sealedpage

/**
 * Deterministic lifecycle state for one sealed WebView (`sealed-pages.md`, ported from `RichVisualLifecycle`):
 * synchronizes first height + navigation finish, reloads at most once on renderer death (`onRenderProcessGone`
 * always returns `true` to Android), and enforces the 10-second foreground watchdog.
 */
data class SealedLifecycle(
    val reloadGeneration: Int = 0,
    val crashCount: Int = 0,
    val hasFinishedNavigation: Boolean = false,
    val hasMeasuredHeight: Boolean = false,
    val hasPainted: Boolean = false,
    val failed: Boolean = false,
    val heldHeightDp: Int? = null,
) {
    /** Resets state for new HTML content; a cached height lets navigation finish reveal at once. */
    fun resetForNewContent(hasCachedHeight: Boolean = false): SealedLifecycle = SealedLifecycle(
        hasMeasuredHeight = hasCachedHeight,
    )

    /** Records a measured height (clamped to 44..2400 dp). Reveals once navigation has also finished. */
    fun onHeightMeasured(heightDp: Int): SealedLifecycle {
        val clamped = heightDp.coerceIn(VisualHeightStore.MIN_HEIGHT_DP, VisualHeightStore.MAX_HEIGHT_DP)
        return copy(
            heldHeightDp = clamped,
            hasMeasuredHeight = true,
            hasPainted = hasPainted || hasFinishedNavigation,
        )
    }

    /** Drops a held height measured at another width or font scale. */
    fun dropHeldHeight(): SealedLifecycle = copy(heldHeightDp = null)

    /** Records `onPageFinished`. Reveals once a height is known (measured or cached). */
    fun onPageFinished(): SealedLifecycle = copy(
        hasFinishedNavigation = true,
        hasPainted = hasPainted || hasMeasuredHeight,
    )

    /** Marks painted directly (used for full-screen previews where layout height is fixed to the viewport). */
    fun onPreviewPainted(): SealedLifecycle = copy(
        hasFinishedNavigation = true,
        hasMeasuredHeight = true,
        hasPainted = true,
    )

    /**
     * Records a renderer process death (`onRenderProcessGone`). First death increments `reloadGeneration` for one
     * clean reload; a second death falls back to plain words permanently.
     */
    fun onRenderProcessGone(): SealedLifecycle {
        val nextCrashes = crashCount + 1
        return if (nextCrashes <= 1) {
            copy(
                crashCount = nextCrashes,
                reloadGeneration = reloadGeneration + 1,
                hasFinishedNavigation = false,
                hasPainted = false,
                heldHeightDp = null,
            )
        } else {
            copy(crashCount = nextCrashes, failed = true)
        }
    }

    /** Watchdog fired after 10 s in foreground without painting: falls back to plain words if generation still matches. */
    fun onWatchdogTimeout(generation: Int): SealedLifecycle =
        if (!hasPainted && generation == reloadGeneration) copy(failed = true) else this

    /** Marks a hard failure (error, lockdown failure, digest failure) to show plain words. */
    fun onFailure(): SealedLifecycle = copy(failed = true)

    companion object {
        /** Watchdog limit while the view is in front (`sealed-pages.md`: "not drawn after 10 s in front"). */
        const val FOREGROUND_TIMEOUT_MS = 10_000L

        /** Post-paint height delta threshold in dp to avoid scroll jitter (mirrors iOS `<4 pt` guard). */
        fun shouldApplyPostPaintHeight(currentDp: Int?, nextDp: Int, hasPainted: Boolean): Boolean {
            if (!hasPainted || currentDp == null) return true
            val wasCapped = currentDp >= VisualHeightStore.MAX_HEIGHT_DP
            val isCapped = nextDp >= VisualHeightStore.MAX_HEIGHT_DP
            if (wasCapped != isCapped) return true
            return kotlin.math.abs(nextDp - currentDp) >= 4
        }
    }
}

/** Fail-closed fallback rules for sealed WebViews (`sealed-pages.md`). */
object SealedFallback {
    /** Minimum Chromium WebView major version (`light-dark()` CSS support). */
    const val MIN_WEBVIEW_MAJOR = 123

    /** Parses the leading Chromium major version from `PackageInfo.versionName` (e.g. `"123.0.6312.80"` -> `123`). */
    fun parseChromiumMajor(versionName: String?): Int? {
        val lead = versionName?.trim()?.substringBefore('.')?.takeIf { it.isNotEmpty() } ?: return null
        return lead.toIntOrNull()?.takeIf { it > 0 }
    }

    /** True whenever plain words must be shown instead of mounting or keeping a WebView. */
    fun shouldFallback(
        webViewMajor: Int?,
        proxySupported: Boolean,
        proxySuspendedForSignIn: Boolean,
        talkBackOn: Boolean,
        digestValid: Boolean,
        failed: Boolean,
    ): Boolean =
        webViewMajor == null ||
            webViewMajor < MIN_WEBVIEW_MAJOR ||
            !proxySupported ||
            proxySuspendedForSignIn ||
            talkBackOn ||
            !digestValid ||
            failed
}
