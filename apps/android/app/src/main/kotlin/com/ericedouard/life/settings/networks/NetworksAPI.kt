package com.ericedouard.life.settings.networks

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.messaging.NetworkReach
import com.ericedouard.life.connector.failingAsLifeError

/** The messaging networks he has, from the shortest page of his chats (`read_chat_list`): Life says there how each stands. */
suspend fun LifeAPI.readNetworkReach(): List<NetworkReach> {
    val text = call("read_chat_list", buildJsonObject { put("limit", 1) })
    return failingAsLifeError { LifeAPI.json.decodeFromString<WireReach>(text).networkReach }
}

/** How a network's drafts tell him (`change_local_chat_state`): Life's own mark, never the network's. */
suspend fun LifeAPI.changeDraftAlerts(source: String, level: DraftAlerts) {
    call(
        "change_local_chat_state", buildJsonObject {
            put("source", source)
            put("notify", level.wire)
        },
        isChange = true,
    )
}

@Serializable private data class WireReach(val networkReach: List<NetworkReach>)
