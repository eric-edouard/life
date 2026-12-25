package com.ericedouard.life.ui

/**
 * Single source of truth for Android messaging-network metadata: sent-bubble colours and companion app package names.
 * Bridged display names stay in generated `BridgedNetworks`.
 */
object NetworkCatalog {
    sealed interface BubbleSpec {
        data class Solid(val lightBg: Long, val lightText: Long, val darkBg: Long = lightBg, val darkText: Long = lightText) : BubbleSpec
        data class Gradient(val stops: List<Long>, val text: Long) : BubbleSpec
    }

    data class Entry(
        val bubble: BubbleSpec? = null,
        val androidPackage: String? = null,
    )

    private val entries: Map<String, Entry> = mapOf(
        "whatsapp" to Entry(
            bubble = BubbleSpec.Solid(lightBg = 0xFFD9FDD3, lightText = 0xFF111B21, darkBg = 0xFF005C4B, darkText = 0xFFE9EDEF),
            androidPackage = "com.whatsapp",
        ),
        "imessage" to Entry(
            bubble = BubbleSpec.Solid(lightBg = 0xFF0A84FF, lightText = 0xFFFFFFFF),
        ),
        "line" to Entry(
            bubble = BubbleSpec.Solid(lightBg = 0xFF06C755, lightText = 0xFF111111),
            androidPackage = "jp.naver.line.android",
        ),
        "telegram" to Entry(
            bubble = BubbleSpec.Solid(lightBg = 0xFFDCF2BF, lightText = 0xFF000000, darkBg = 0xFF2B5278, darkText = 0xFFFFFFFF),
            androidPackage = "org.telegram.messenger",
        ),
        "messenger" to Entry(
            bubble = BubbleSpec.Solid(lightBg = 0xFF0866FF, lightText = 0xFFFFFFFF),
        ),
        "instagram" to Entry(
            bubble = BubbleSpec.Gradient(listOf(0xFF7A3CF7, 0xFF2F6BFF), text = 0xFFFFFFFF),
        ),
    )

    fun bubble(network: String): BubbleSpec? = entries[network]?.bubble

    /** The messenger's own app on this phone, where a sign-in code is typed. */
    fun androidPackage(network: String): String? = entries[network]?.androidPackage
}
