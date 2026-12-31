package com.ericedouard.life.settings.privacy

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The Google accounts the computer holds (`GET /google-accounts`, `google-accounts.ts`), in Life's own words. */
@Serializable
data class GoogleAccounts(
    val accounts: List<GoogleAccount> = emptyList(),
    /** Under the page's row in Data sources. */
    val summary: String,
)

@Serializable
data class GoogleAccount(
    val address: String,
    /** Under its address: what Life reads from it, or what is wrong. */
    val line: String,
    /** What Life does with it, on its own page. */
    val about: String,
    /** Only a new sign-in mends it. */
    val needsSignIn: Boolean = false,
    /** What its removal changes, said before he confirms. */
    val removal: String,
)

/** Both go over the Mac link alone (`isSecret`). The computer may ask Google whether each account still works. */
private const val GOOGLE_SECONDS = 60L

suspend fun LifeAPI.readGoogleAccounts(): GoogleAccounts = readable(phoneOnly("/google-accounts", null, GOOGLE_SECONDS, isSecret = true))

suspend fun LifeAPI.removeGoogleAccount(address: String) {
    phoneOnly("/google-accounts/remove", buildJsonObject { put("address", address) }, GOOGLE_SECONDS, isSecret = true)
}
