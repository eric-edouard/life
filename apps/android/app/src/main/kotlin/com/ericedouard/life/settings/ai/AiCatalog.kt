package com.ericedouard.life.settings.ai

/**
 * Single source of truth for AI provider data-retention and pricing copy, keyed by a memory AI's stored value
 * or the driver of an agents' account. The memory runs only on hosts that keep no prompts (SECURITY.md, "What leaves the Mac").
 */
object AiCatalog {
    const val PAY_AS_YOU_GO = "Pay as you go"

    private data class ProviderPolicy(
        val termsKept: String,
        val recipientKept: String,
        val price: String?,
    )

    private val policies: Map<String, ProviderPolicy> = mapOf(
        "openrouter" to ProviderPolicy("Keeps no data", "None", PAY_AS_YOU_GO),
        "allmodels" to ProviderPolicy("Keeps no data", "None", PAY_AS_YOU_GO),
        "claude" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "codex" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "claudeAgent" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "pi" to ProviderPolicy("What it keeps is unknown", "Life can’t say", PAY_AS_YOU_GO),
    )

    /** How an account is paid; null when Life doesn't know. */
    fun priceOf(provider: String?): String? = policies[provider]?.price

    /** What an AI keeps of what it is given and what it costs, in one line. */
    fun termsOf(provider: String?): String {
        val policy = policies[provider]
        val kept = policy?.termsKept ?: "What it keeps is unknown"
        val price = policy?.price ?: "Price unknown"
        return "$kept. $price."
    }

    /** How long an account keeps what it reads, for the Data sharing breakdown. */
    fun dataKeptOf(provider: String?): String = policies[provider]?.recipientKept ?: "Life can’t say"
}
