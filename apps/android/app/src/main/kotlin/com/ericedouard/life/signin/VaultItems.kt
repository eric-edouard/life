package com.ericedouard.life.signin

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.messaging.CodeSaves
import java.security.SecureRandom
import java.time.Instant
import java.time.YearMonth
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/** Only these values can cross the device boundary, sealed. No data-class rendering of secrets. */
@Serializable
internal sealed class VaultItem {
    @Serializable @SerialName("login")
    class Login(val site: String, val account: String, val password: String) : VaultItem() {
        init {
            require(site.isNotEmpty() && siteOf("https://$site") == site)
            require(account.isNotBlank() && account == account.trim() && password.isNotEmpty())
        }
    }

    @Serializable @SerialName("card")
    class Card(val number: String, val holder: String, val month: Int, val year: Int, val code: String? = null) : VaultItem() {
        constructor(card: PaymentCard) : this(card.number, card.holder, card.expiry.monthValue, card.expiry.year, card.code)

        // A saved card can expire between syncs. Checkout still checks today's date.
        fun payment() = requireNotNull(PaymentCard.of(number, holder, YearMonth.of(year, month).toString(), code, Instant.EPOCH))
        init {
            require(year in 1970..9999)
            val card = payment()
            require(card.number == number && card.holder == holder && card.code == code)
        }
    }

    @Serializable @SerialName("deleted")
    class Deleted(val previous: String) : VaultItem()

    val identity get() = when (this) {
        is Login -> site to account
        is Card -> number to YearMonth.of(year, month)
        is Deleted -> error("Deleted item")
    }

    fun matches(other: VaultItem) = identity == other.identity && when (this) {
        is Login -> other is Login && password == other.password
        is Card -> other is Card && holder == other.holder && code == other.code
        is Deleted -> false
    }
}

internal class VaultProblem(val words: String) : Exception(words)

internal class VaultItemsKey private constructor(private val bytes: ByteArray) {
    val vault = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(bytes, "HmacSHA256"))
        doFinal("life-items-id-v1".toByteArray()).hex()
    }

    fun seal(item: VaultItem): CodeSaves.Record {
        val id = ByteArray(16).also(random::nextBytes).hex()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(bytes, "AES"))
        cipher.updateAAD("life-items-v1/$id".toByteArray())
        val clear = json.encodeToString<VaultItem>(item).toByteArray()
        try {
            require(cipher.iv.size == 12 && clear.size <= 65536 - 28)
            return CodeSaves.Record(id, Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(clear)))
        } finally {
            clear.fill(0)
        }
    }

    fun open(saves: CodeSaves?): Map<String, VaultItem> {
        if (saves == null) return emptyMap()
        if (saves.vault != vault) throw VaultProblem("That key doesn’t match this computer’s Vault. Check your recovery key.")
        val ids = saves.deleted + saves.records.map { it.id }
        require(ids.all { idPattern.matches(it) } && ids.toSet().size == ids.size)
        val removed = saves.deleted.toMutableSet()
        return buildMap {
            for ((id, sealed) in saves.records) {
                require(sealed.length in 40..87384)
                val data = Base64.getDecoder().decode(sealed)
                require(data.size in 28..65536 && Base64.getEncoder().encodeToString(data) == sealed)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(bytes, "AES"), GCMParameterSpec(128, data, 0, 12))
                cipher.updateAAD("life-items-v1/$id".toByteArray())
                val clear = cipher.doFinal(data, 12, data.size - 12)
                val item = try {
                    json.decodeFromString<VaultItem>(clear.decodeToString(throwOnInvalidSequence = true))
                } finally {
                    clear.fill(0)
                }
                if (item is VaultItem.Deleted) require(removed.remove(item.previous)) else put(id, item)
            }
        }
    }

    companion object {
        private val json = Json { classDiscriminator = "kind" }
        private val random = SecureRandom()
        private val idPattern = Regex("[0-9a-f]{32}")
        private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
        private fun text(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        fun generate() = text(ByteArray(32).also(random::nextBytes))
        fun parse(words: String): VaultItemsKey {
            val bytes = if (words.length == 43) runCatching { Base64.getUrlDecoder().decode(words) }.getOrNull() else null
            if (bytes == null || bytes.size != 32 || text(bytes) != words) throw VaultProblem("Check all 43 characters of your recovery key.")
            return VaultItemsKey(bytes)
        }
    }
}

private const val PATH = "/vault/items"

internal suspend fun LifeAPI.readVaultItems(): CodeSaves? = exchange(PATH, { get() }, cancelCallOnCancel = true) {
    val source = it.body.source()
    require(!source.request(8 * 1024 * 1024L + 1))
    Json.decodeFromString<CodeSaves?>(source.readUtf8())
}

@Serializable private class Saved(val ok: Boolean)

internal suspend fun LifeAPI.changeVaultItems(change: CodeSaves.Change) {
    val body = Json.encodeToString(change).toRequestBody("application/json".toMediaType())
    exchange(PATH, { post(body) }, cancelCallOnCancel = true) {
        require(!it.body.source().request(1025))
        require(Json.decodeFromString<Saved>(it.body.string()).ok)
    }
}
