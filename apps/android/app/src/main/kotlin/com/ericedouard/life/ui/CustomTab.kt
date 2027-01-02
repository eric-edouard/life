package com.ericedouard.life.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.net.toUri

/**
 * Builds an Android Custom Tabs intent (falls back cleanly to any default HTTPS browser) without adding a library.
 * [heightPx] asks for a sheet that tall over the app, which a browser grants only to an activity started for a result;
 * one that has no such sheet opens the page whole.
 */
fun customTabIntent(url: String, heightPx: Int? = null): Intent =
    Intent(Intent.ACTION_VIEW, url.toUri()).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
        // Standard Custom Tabs protocol extras: Chrome/Firefox/Edge render it as an in-app tab sharing their cookies.
        putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        putExtra("android.support.customtabs.extra.TITLE_VISIBILITY", 1)
        heightPx?.let { putExtra("androidx.browser.customtabs.extra.INITIAL_ACTIVITY_HEIGHT_PX", it) }
    }

/** Opens `url` in a Custom Tab or default browser. Returns false if no browser can handle HTTPS. */
fun openInCustomTab(context: Context, url: String): Boolean = try {
    context.startActivity(customTabIntent(url))
    true
} catch (_: ActivityNotFoundException) {
    false
}
