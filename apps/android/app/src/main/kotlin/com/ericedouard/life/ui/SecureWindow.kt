package com.ericedouard.life.ui

import android.view.Window
import android.view.WindowManager
import java.util.WeakHashMap

/** Per-window reference-counted `FLAG_SECURE` hold so overlapping views and rotations never drop protection. Main thread only. */
object SecureWindow {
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
