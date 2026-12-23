package com.ericedouard.life.pendant

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import com.ericedouard.life.Pairing
import com.ericedouard.life.Store
import com.ericedouard.life.maclink.AppMacLink
import java.io.IOException
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Sends a heartbeat (`POST /health/heartbeat`) whenever one is due, for as long as the service runs. One that did not
 * arrive is not kept: the next try, within minutes, says how things are then. */
class HeartbeatReporter(private val context: Context, private val store: Store, private val awake: PowerManager.WakeLock) {
    suspend fun run(): Unit = coroutineScope {
        val moments = moments().stateIn(this)
        val pendant = store.pendant
        fun news(status: PendantStatus, moment: Moment) =
            HeartbeatNews.of(status, pendant.chosen.value != null, moment, ZoneId.systemDefault().id, System.currentTimeMillis())

        var last: HeartbeatNews? = null
        var lastAt = 0L
        var isConnected: Boolean? = null
        var since = 0L
        while (true) {
            val now = System.currentTimeMillis()
            val status = pendant.status.value
            val next = news(status, moments.value)
            if (next.isConnected != isConnected) {
                isConnected = next.isConnected
                since = status.apartSince ?: now
            }
            val pairing = store.pairing.pairing
            val reason = Heartbeat.reason(last, lastAt, next, now)
            if (pairing != null && reason != null) {
                awake.acquire(AWAKE_MILLIS)
                attempt { send(pairing, Heartbeat.body(reason, status, next, phone(), since, now)) }.onSuccess {
                    last = next
                    lastAt = now
                }
                awake.release()
            }
            withTimeoutOrNull(LOOK_EVERY_MILLIS) { combine(pendant.status, moments) { status, moment -> news(status, moment) }.first { it != next } }
        }
    }

    private suspend fun send(pairing: Pairing, body: JsonObject) = runInterruptible(Dispatchers.IO) {
        val request = Request.Builder().url(pairing.server.toHttpUrl().newBuilder().addPathSegments("health/heartbeat").build())
            .header("authorization", "Bearer ${pairing.token}")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        AppMacLink.of(context).client(pairing.macLink).newBuilder().callTimeout(AWAKE_MILLIS, TimeUnit.MILLISECONDS).build()
            .newCall(request).execute().use { if (!it.isSuccessful) throw IOException("The heartbeat was refused (HTTP ${it.code})") }
    }

    private fun phone(): PhoneFacts {
        val battery = context.getSystemService(BatteryManager::class.java)
        return PhoneFacts(
            version = context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty(),
            model = Build.MODEL, os = "Android ${Build.VERSION.RELEASE}",
            battery = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }?.let { it / 100.0 },
            isCharging = battery.isCharging, isSavingPower = context.getSystemService(PowerManager::class.java).isPowerSaveMode,
            freeBytes = context.filesDir.usableSpace,
        )
    }

    /** Do Not Disturb and calls as they change. Neither read needs a permission. */
    private fun moments() = callbackFlow {
        val notifications = context.getSystemService(NotificationManager::class.java)
        val audio = context.getSystemService(AudioManager::class.java)
        fun tell() {
            trySend(Moment.of(notifications.currentInterruptionFilter, audio.mode))
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = tell()
        }
        val listener = AudioManager.OnModeChangedListener { tell() }
        context.registerReceiver(receiver, IntentFilter(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED), Context.RECEIVER_NOT_EXPORTED)
        audio.addOnModeChangedListener(context.mainExecutor, listener)
        tell()
        awaitClose {
            context.unregisterReceiver(receiver)
            audio.removeOnModeChangedListener(listener)
        }
    }

    private companion object {
        const val AWAKE_MILLIS = 30_000L
        const val LOOK_EVERY_MILLIS = 5 * 60_000L
    }
}
