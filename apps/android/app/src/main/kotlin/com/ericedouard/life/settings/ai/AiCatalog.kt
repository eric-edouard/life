package com.ericedouard.life.settings.ai

import com.ericedouard.life.settings.PAY_AS_YOU_GO
import com.ericedouard.life.settings.priceOf

import com.ericedouard.life.settings.OpenRouterRetention

/**
 * Single source of truth for AI provider data-retention and pricing copy, keyed by a memory AI's stored value
 * or the driver of an agents' account. For OpenRouter, retention follows the chosen model.
 */
object AiCatalog {
    const val PAY_AS_YOU_GO = "Pay as you go"

    private data class ProviderPolicy(
        val termsKept: String,
        val recipientKept: String,
        val price: String?,
    )

    private val policies: Map<String, ProviderPolicy> = mapOf(
        "openrouter" to ProviderPolicy("Depends on the model", "Depends on the model", PAY_AS_YOU_GO),
        "claude" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "codex" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "claudeAgent" to ProviderPolicy("Your plan sets what it keeps", "Set by your plan", "Included in your plan"),
        "pi" to ProviderPolicy("What it keeps is unknown", "Life can’t say", PAY_AS_YOU_GO),
    )

    /** How an account is paid; null when Life doesn't know. */
    fun priceOf(provider: String?): String? = policies[provider]?.price

    /** What an AI keeps of what it is given and what it costs, in one line. */
    fun termsOf(provider: String?, openRouterRetention: OpenRouterRetention? = null): String {
        val policy = policies[provider]
        val kept = if (openRouterRetention != null && (provider == "openrouter" || provider == "pi")) {
            termsKeptOf(openRouterRetention)
        } else {
            policy?.termsKept ?: "What it keeps is unknown"
        }
        val price = policy?.price ?: "Price unknown"
        return "$kept. $price."
    }

    /** How long an account keeps what it reads, for the Data sharing breakdown. */
    fun dataKeptOf(provider: String?, openRouterRetention: OpenRouterRetention? = null): String {
        if (openRouterRetention != null && (provider == "openrouter" || provider == "pi")) {
            return dataKeptOf(openRouterRetention)
        }
        return policies[provider]?.recipientKept ?: "Life can’t say"
    }

    fun termsKeptOf(retention: OpenRouterRetention): String = when (retention) {
        OpenRouterRetention.Nothing -> "Not normally stored"
        OpenRouterRetention.Flagged, OpenRouterRetention.NoPromise -> "May keep a copy"
        OpenRouterRetention.Unknown -> "Couldn’t check what it keeps"
    }

    fun dataKeptOf(retention: OpenRouterRetention): String = when (retention) {
        OpenRouterRetention.Nothing -> "Not normally stored"
        OpenRouterRetention.Flagged, OpenRouterRetention.NoPromise -> "May keep a copy"
        OpenRouterRetention.Unknown -> "Couldn’t check"
    }
}
