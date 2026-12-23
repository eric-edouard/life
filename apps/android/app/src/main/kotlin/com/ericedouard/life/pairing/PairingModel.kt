package com.ericedouard.life.pairing

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.LifeTransport
import com.ericedouard.life.PairLink
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A pairing link, from its arrival to what pairing did: `paired` runs once Life is paired. */
class PairingModel(private val store: PairingStore, private val scope: CoroutineScope, private val paired: suspend () -> Unit) {
    /** A pairing link waiting for the owner's yes: a link never repoints the app alone. */
    var offered by mutableStateOf<PairLink?>(null)
        private set

    /** What the last pairing did, in words. */
    var note by mutableStateOf<PairNote?>(null)
        private set

    /** A link scanned, opened or pasted: offered on the pairing sheet, or why it is no link. */
    fun offer(link: String) {
        val parsed = PairLink.parse(link.trim())
        offered = parsed
        note = if (parsed == null) PairNote("That is not a pairing link from Life.", isProblem = true) else null
    }

    fun dismiss() {
        offered = null
    }

    /** His yes: each half this phone can reach is kept; a half it cannot is said, never tried. */
    fun pair(link: PairLink) {
        offered = null
        note = PairNote("Pairing…", isProblem = false)
        scope.launch {
            val notes = mutableListOf<String>()
            link.server?.let { server ->
                LifeTransport.refusal(server.server, link.macLink)?.let(notes::add) ?: run { store.pairing = server }
            }
            link.life?.let { life ->
                val refusal = LifeTransport.refusal(life.origin, link.macLink)
                if (refusal != null) {
                    notes += refusal
                } else {
                    try {
                        store.save(withContext(Dispatchers.IO) { LifeOAuth().pair(life) })
                        paired()
                    } catch (e: LifeError) {
                        notes += e.reason
                    }
                }
            }
            note = PairNote(notes.distinct().joinToString("\n").ifEmpty { "Paired." }, isProblem = notes.isNotEmpty())
        }
    }
}
