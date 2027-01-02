package com.ericedouard.life.connector

import kotlinx.serialization.Serializable

/** Optional icon metadata carried on `/plugin-chat` responses. */
@Serializable
data class PluginChatAppearance(
    val symbol: String? = null,
    val path: String? = null,
    val iconPaths: List<String>? = null,
)
