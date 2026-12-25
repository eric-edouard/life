package com.ericedouard.life.sealedpage

import android.os.Handler
import android.os.Looper
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.Executor
import kotlin.coroutines.resume

/**
 * Wall 1 (`sealed-pages.md`): coordinates Chromium's process-wide WebView dead proxy (`127.0.0.1:9`,
 * `removeImplicitRules()`) AND mutual exclusion with C2's site sign-in WebView so the two never run together.
 *
 * Pure Kotlin state machine over [Backend] so every transition and C2 handoff is unit-tested on JVM.
 */
class SealedProxy(private val backend: Backend) {
    /** Platform adapter around `androidx.webkit.ProxyController`. */
    interface Backend {
        fun isSupported(): Boolean
        fun setDeadProxy(onDone: () -> Unit)
        fun clearProxy(onDone: () -> Unit)
    }

    enum class State {
        Idle,
        Arming,
        Armed,
        SuspendedForSignIn,
        Unsupported,
    }

    private val lock = Any()
    private val _state = MutableStateFlow(if (backend.isSupported()) State.Idle else State.Unsupported)
    val state: StateFlow<State> = _state.asStateFlow()

    private val armWaiters = mutableListOf<(Boolean) -> Unit>()
    private val activeTeardowns = LinkedHashMap<Long, () -> Unit>()
    private var nextHandle = 0L

    val isSupported: Boolean
        get() = _state.value != State.Unsupported

    val isSuspendedForSignIn: Boolean
        get() = _state.value == State.SuspendedForSignIn

    /**
     * Registers an active sealed WebView's synchronous teardown callback. Invoked immediately before C2's
     * site sign-in lifts the dead proxy so no sealed WebView ever runs without the dead proxy.
     */
    fun registerActive(teardown: () -> Unit): () -> Unit {
        val handle: Long
        val suspendNow: Boolean
        synchronized(lock) {
            if (_state.value == State.SuspendedForSignIn) {
                suspendNow = true
                handle = -1L
            } else {
                suspendNow = false
                handle = ++nextHandle
                activeTeardowns[handle] = teardown
            }
        }
        if (suspendNow) {
            teardown()
            return {}
        }
        return {
            synchronized(lock) { activeTeardowns.remove(handle) }
        }
    }

    /**
     * Ensures the dead proxy (`127.0.0.1:9`) is active before any sealed page loads.
     * Completes ONLY after Chromium's proxy listener runs. Returns `false` if unsupported or suspended for C2 sign-in.
     */
    suspend fun ensureArmed(): Boolean = suspendCancellableCoroutine { cont ->
        ensureArmed { armed ->
            if (cont.isActive) cont.resume(armed)
        }
    }

    /** Callback entry for [ensureArmed]. */
    fun ensureArmed(onResult: (Boolean) -> Unit) {
        val startArming: Boolean
        val immediate: Boolean?
        synchronized(lock) {
            when (_state.value) {
                State.Armed -> {
                    startArming = false
                    immediate = true
                }
                State.SuspendedForSignIn, State.Unsupported -> {
                    startArming = false
                    immediate = false
                }
                State.Arming -> {
                    armWaiters += onResult
                    startArming = false
                    immediate = null
                }
                State.Idle -> {
                    if (!backend.isSupported()) {
                        _state.value = State.Unsupported
                        startArming = false
                        immediate = false
                    } else {
                        _state.value = State.Arming
                        armWaiters += onResult
                        startArming = true
                        immediate = null
                    }
                }
            }
        }
        if (immediate != null) {
            onResult(immediate)
            return
        }
        if (startArming) {
            backend.setDeadProxy {
                val waiters: List<(Boolean) -> Unit>
                val armed: Boolean
                synchronized(lock) {
                    if (_state.value == State.Arming) {
                        _state.value = State.Armed
                        armed = true
                    } else {
                        armed = false
                    }
                    waiters = armWaiters.toList()
                    armWaiters.clear()
                }
                waiters.forEach { it(armed) }
            }
        }
    }

    /**
     * C2 lifecycle hook: closes every active sealed WebView first, refuses new sealed loads, then clears the
     * process-wide dead proxy so C2's site sign-in WebView can reach its network host.
     */
    suspend fun suspendForSiteSignIn() = suspendCancellableCoroutine { cont ->
        suspendForSiteSignIn {
            if (cont.isActive) cont.resume(Unit)
        }
    }

    /** Callback entry for [suspendForSiteSignIn]. */
    fun suspendForSiteSignIn(onCleared: () -> Unit) {
        val teardowns: List<() -> Unit>
        val waiters: List<(Boolean) -> Unit>
        val needsClear: Boolean
        synchronized(lock) {
            val prev = _state.value
            if (prev != State.Unsupported) _state.value = State.SuspendedForSignIn
            needsClear = prev == State.Armed || prev == State.Arming
            teardowns = activeTeardowns.values.toList()
            activeTeardowns.clear()
            waiters = armWaiters.toList()
            armWaiters.clear()
        }
        waiters.forEach { it(false) }
        teardowns.forEach { it() }
        if (needsClear) backend.clearProxy(onCleared) else onCleared()
    }

    /**
     * C2 lifecycle hook: ends site sign-in suspension. Moves back to [State.Idle] so the next sealed page
     * re-arms the dead proxy (and waits for its listener) before loading.
     */
    fun resumeAfterSiteSignIn() {
        synchronized(lock) {
            if (_state.value == State.SuspendedForSignIn) {
                _state.value = if (backend.isSupported()) State.Idle else State.Unsupported
            }
        }
    }

    companion object {
        /** Loopback discard port under 1024: no Android app may bind it (`sealed-pages.md`). */
        const val DEAD_PROXY_RULE = "127.0.0.1:9"
    }
}

/** Real Android `ProxyController` backend (`androidx.webkit:webkit:1.18.0`). */
object AndroidProxyBackend : SealedProxy.Backend {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { runnable ->
        if (Looper.myLooper() == Looper.getMainLooper()) runnable.run() else mainHandler.post(runnable)
    }

    override fun isSupported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)

    override fun setDeadProxy(onDone: () -> Unit) {
        if (!isSupported()) {
            onDone()
            return
        }
        val config = ProxyConfig.Builder()
            .addProxyRule(SealedProxy.DEAD_PROXY_RULE)
            .removeImplicitRules()
            .build()
        ProxyController.getInstance().setProxyOverride(config, mainExecutor, onDone)
    }

    override fun clearProxy(onDone: () -> Unit) {
        if (!isSupported()) {
            onDone()
            return
        }
        ProxyController.getInstance().clearProxyOverride(mainExecutor, onDone)
    }
}
