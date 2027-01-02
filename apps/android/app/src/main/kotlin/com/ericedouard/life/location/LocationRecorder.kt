package com.ericedouard.life.location

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.content.pm.PackageManager
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import android.location.Location
import android.location.LocationManager
import android.location.LocationRequest
import android.os.CancellationSignal
import android.os.PowerManager
import android.os.SystemClock
import com.ericedouard.life.connector.attempt
import com.ericedouard.life.maclink.Pairing
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

private suspend inline fun <T> attempt(block: () -> T): Result<T> =
    runCatching(block).onFailure { if (it is CancellationException) currentCoroutineContext().ensureActive() }

/** Whether he allowed his exact location, at least while he uses the app. An approximate one records nothing. */
fun Context.mayLocate() = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

/** Whether he allowed it all the time too: after a restart of the phone, without the app opened. */
fun Context.mayAlwaysLocate() =
    mayLocate() && checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

/** Persisted in-app one-tap off toggle for location fixes; defaults ON when OS permission is granted and stays off across pairing changes if disabled. */
class LocationSwitch(private val prefs: SharedPreferences) {
    private val _enabled = MutableStateFlow(prefs.getBoolean(KEY, true))
    val isEnabled: StateFlow<Boolean> = _enabled.asStateFlow()

    fun set(enabled: Boolean, onOff: () -> Unit = {}) {
        prefs.edit { putBoolean(KEY, enabled) }
        _enabled.value = enabled
        if (!enabled) onOff()
    }

    companion object {
        const val KEY = "locationEnabled"
    }
}

/** Notes where the phone is, sparingly, as the iPhone's `LocationRecorder`: one fix every five minutes while the service runs with
 * Android's leave to locate (`isAllowed`), this phone has its pendant and its computer, and the pendant isn't known paused. Each
 * is sent to that computer and kept until it is there (`FixStore`). The computer finds the stays in them itself
 * (`apps/voice-server/src/phone/location.ts`). */
class LocationRecorder(
    private val context: Context,
    private val fixes: FixStore,
    private val isLocationEnabled: () -> Boolean,
    private val isPendantPaused: () -> Boolean,
    private val activeVoicePairing: () -> Pairing?,
    private val voiceHttp: (Pairing) -> OkHttpClient,
    private val awake: PowerManager.WakeLock,
    private val isAllowed: () -> Boolean,
) {
    private val looked = Channel<Unit>(Channel.CONFLATED)

    /** Something may have changed, he allowed location or paired the pendant: a turn that only waits looks again now. */
    fun look() {
        looked.trySend(Unit)
    }

    suspend fun run() {
        while (true) {
            val isLocating = isAllowed() && isLocationEnabled()
            awake.acquire(AWAKE_MILLIS)
            val computer = activeVoicePairing()
            // Wi-Fi and cells first; the satellites only when those can't tell.
            if (isLocating && computer != null && isWanted(computer)) attempt {
                (fix(LocationRequest.QUALITY_BALANCED_POWER_ACCURACY) ?: fix(LocationRequest.QUALITY_HIGH_ACCURACY))
                    ?.let { found -> fixes.add(found) { isWanted(computer) } }
            }
            attempt { send() }
            // Paused, it still wakes by the alarm: the next fix after he resumes can't wait for the phone to be awake.
            if (isLocating) sleep() else {
                awake.release()
                withTimeoutOrNull(EVERY_MILLIS) { looked.receive() }
            }
        }
    }

    /** Whether a fix for `computer` is still one to take and keep. */
    private fun isWanted(computer: Pairing) =
        isLocationEnabled() && context.mayLocate() &&
            !isPendantPaused() &&
            activeVoicePairing()?.isSameComputer(computer) == true

    /** One try, `TRY_MILLIS` at most; null when location is off, or the fix is too vague. */
    @SuppressLint("MissingPermission")
    private suspend fun fix(quality: Int): PlaceFix? {
        val manager = context.getSystemService(LocationManager::class.java)
        val provider = if (manager.hasProvider(LocationManager.FUSED_PROVIDER)) LocationManager.FUSED_PROVIDER else LocationManager.GPS_PROVIDER
        val request = LocationRequest.Builder(0).setQuality(quality).setDurationMillis(TRY_MILLIS).build()
        val found = suspendCancellableCoroutine<Location?> { turn ->
            val stop = CancellationSignal()
            turn.invokeOnCancellation { stop.cancel() }
            manager.getCurrentLocation(provider, request, stop, context.mainExecutor) { turn.resume(it) }
        } ?: return null
        return PlaceFix.of(found.accuracy.takeIf { found.hasAccuracy() }, found.latitude, found.longitude, found.time)
    }

    private suspend fun send() {
        val pairing = activeVoicePairing() ?: return
        sendFixes(fixes, pairing, voiceHttp(pairing))
    }

    /** Lets the phone sleep until the next fix. A coroutine's `delay` stands still while it sleeps, and two hours without a fix end a
     * stay: Android's alarm wakes it, about every ten minutes at worst on a phone long at rest. */
    private suspend fun sleep() = suspendCancellableCoroutine<Unit> { turn ->
        val alarms = context.getSystemService(AlarmManager::class.java)
        val alarm = PendingIntent.getBroadcast(context, 0, Intent(NEXT_FIX).setPackage(context.packageName), PendingIntent.FLAG_IMMUTABLE)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                awake.acquire(AWAKE_MILLIS)
                this@LocationRecorder.context.unregisterReceiver(this)
                turn.resume(Unit)
            }
        }
        context.registerReceiver(receiver, IntentFilter(NEXT_FIX), Context.RECEIVER_NOT_EXPORTED)
        turn.invokeOnCancellation {
            alarms.cancel(alarm)
            // Run too when a resume is cancelled before it got going: `onReceive` has unregistered it then, and a second time throws.
            runCatching { context.unregisterReceiver(receiver) }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY_MILLIS, alarm)
        awake.release()
    }

    @Serializable private class Sent(val fixes: List<PlaceFix>)

    internal companion object {
        suspend fun sendFixes(fixes: FixStore, pairing: Pairing, http: okhttp3.OkHttpClient) = runInterruptible(Dispatchers.IO) {
            val client = http.newBuilder().callTimeout(TRY_MILLIS, TimeUnit.MILLISECONDS).build()
            val url = pairing.server.toHttpUrl().newBuilder().addPathSegment("location-history").build()
            while (true) {
                val batch = fixes.waiting().take(MAX_SENT)
                if (batch.isEmpty()) break
                val body = Json.encodeToString(Sent(batch))
                val request = Request.Builder().url(url).post(body.toRequestBody("application/json".toMediaType())).build()
                client.newCall(request).execute().use {
                    if (!it.isSuccessful) throw IOException("The places were refused (HTTP ${it.code})")
                }
                fixes.sent(batch)
            }
        }

        const val NEXT_FIX = "com.ericedouard.life.NEXT_FIX"
        const val EVERY_MILLIS = 5 * 60_000L
        const val TRY_MILLIS = 30_000L
        const val AWAKE_MILLIS = 2 * 60_000L

        /** What the server takes at once. */
        const val MAX_SENT = 1000
    }
}
