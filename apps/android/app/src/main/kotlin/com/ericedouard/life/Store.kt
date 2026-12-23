package com.ericedouard.life

import android.content.Context
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.PendantStore
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsStore
import com.ericedouard.life.thread.AnswerKeyStore
import com.ericedouard.life.thread.SystemThreadNotices
import com.ericedouard.life.thread.ToldStore
import kotlinx.coroutines.MainScope

/**
 * What the phone keeps besides the outbox, in app-private preferences (the app opts out of backup): one part per
 * feature, each in its feature's package, all over one file, so a write across two parts is still one write.
 */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("life", Context.MODE_PRIVATE)

    private val notices = SystemThreadNotices(context)
    val pairing = PairingStore(prefs, left = notices::clear)
    val answerKeys = AnswerKeyStore(prefs)
    val pendant = PendantStore(prefs)
    val told = ToldStore(prefs, pairing, notices)
    val settings = SettingsStore(prefs)

    /** Work that outlives a screen: a turned one never loses his change. */
    val scope = MainScope()
    val settingsModel by lazy { SettingsModel(::api, scope, settings::follow) }

    private val client by lazy { MCPClient(pairing) }

    /** Life's connector under the pairing held now; null when not paired. */
    fun api(): LifeAPI? = pairing.load()?.let { LifeAPI(client, it.pairingId) }

    companion object {
        @Volatile private var shared: Store? = null

        fun of(context: Context) = shared ?: synchronized(this) {
            shared ?: Store(context.applicationContext).also { shared = it }
        }
    }
}
