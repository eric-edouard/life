package com.ericedouard.life.settings.phone

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.changeDesign
import com.ericedouard.life.settings.readDesignCatalog
import com.ericedouard.life.ui.Design
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.with

/** His changes of the thread's text and spacing: each shows at once and goes to Life in the order he made them. `took`
 * gets the whole catalog Life answers with. */
class LookChanges(
    private val api: () -> LifeAPI?, private val scope: CoroutineScope, private val took: suspend (LifeAPI, String) -> Unit,
) {
    /** What he picked that Life hasn't answered yet, by basic. */
    private val picks = mutableStateMapOf<String, String>()
    private val turn = Mutex()

    /** Why the last change was not kept. */
    var problem by mutableStateOf<String?>(null)
        private set

    fun shown(design: Design): Design = if (picks.isEmpty()) design else design.with(picks.toMap())

    /** Runs `read` between his changes, never while one is on its way. */
    suspend fun inTurn(read: suspend () -> Unit) = turn.withLock { read() }

    fun set(name: String, value: String) {
        picks[name] = value
        // A newer pick of the same basic goes instead.
        send(change("set") { put("name", name); put("value", value) }, isWanted = { picks[name] == value }) {
            if (picks[name] == value) picks.remove(name)
        }
    }

    fun undo() = send(change("undo"))

    fun resetAll() = send(change("resetAll"))

    fun forget() {
        picks.clear()
        problem = null
    }

    private fun change(kind: String, parts: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("kind", kind)
        parts()
    }

    private fun send(change: JsonObject, isWanted: () -> Boolean = { true }, ended: () -> Unit = {}) {
        val life = api()
        if (life == null) {
            problem = LifeError.NotPaired.reason
            return ended()
        }
        problem = null
        scope.launch {
            turn.withLock {
                if (api()?.pairingId != life.pairingId || !isWanted()) return@withLock
                try {
                    took(life, life.changeDesign(change))
                } catch (e: LifeError) {
                    if (api()?.pairingId == life.pairingId) problem = e.reason
                    // It may have gone through all the same: what Life holds now says.
                    try {
                        took(life, life.readDesignCatalog())
                    } catch (_: LifeError) {
                    }
                }
                ended()
            }
        }
    }
}
