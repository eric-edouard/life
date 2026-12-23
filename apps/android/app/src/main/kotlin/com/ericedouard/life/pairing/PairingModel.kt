package com.ericedouard.life.pairing

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.PairLink
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.maclink.MacLink
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A pairing link, from its arrival to what pairing did: `paired` runs once Life is paired. */
class PairingModel(
    private val store: PairingStore, private val macLink: MacLink,
    private val scope: CoroutineScope, private val paired: suspend () -> Unit,
) {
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

    /** His yes. Over the Mac link the computer takes this phone first, by the code and its secret; either half is
     * asked only then. */
    fun pair(link: PairLink) {
        offered = null
        note = PairNote("Pairing…", isProblem = false)
        scope.launch {
            val problem = try {
                if (!macLink.takesThisPhone(link)) {
                    "Your computer did not pair this phone. Make a new link on your computer."
                } else {
                    // Kept only once Life took it: a pairing that fails leaves the one before working.
                    val credentials = link.life?.let { withContext(Dispatchers.IO) { LifeOAuth(macLink::client).pair(it) } }
                    link.server?.let { store.pairing = it }
                    credentials?.let(store::save)
                    paired()
                    null
                }
            } catch (e: LifeError) {
                e.reason
            } catch (e: IOException) {
                LifeError.of(e).reason
            }
            note = PairNote(problem ?: "Paired.", isProblem = problem != null)
        }
    }
}
