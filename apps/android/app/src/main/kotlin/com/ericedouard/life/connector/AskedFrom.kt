package com.ericedouard.life.connector

import kotlinx.serialization.Serializable

/** Where he asked from: the tab, the thing open with its title, which Life reads as context, never his words, and what the
 * thread shows him, by ref, top to bottom (20 at most). */
@Serializable
data class AskedFrom(
    val open: String? = null,
    val tab: String? = null,
    val title: String? = null,
    val visible: List<String>? = null,
)
