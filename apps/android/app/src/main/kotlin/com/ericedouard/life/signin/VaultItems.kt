package com.ericedouard.life.signin

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.CodeSaves
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.YearMonth
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.ExperimentalSerializationApi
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

/** One authenticated live record, retaining its exact wire id and ciphertext so untouched entries never re-encrypt. */
internal class OpenedRecord(val record: CodeSaves.Record, val item: VaultItem)

internal class VaultProblem(val words: String) : Exception(words)

/** Compares two snapshots whole, including record order, ciphertext and deletion history order. */
internal fun sameSnapshot(a: CodeSaves?, b: CodeSaves?): Boolean {
    if (a == null || b == null) return a == null && b == null
    return a.vault == b.vault && a.records == b.records && a.deleted == b.deleted
}

/** Explicit atomic replacement payload. `expected` has no default so JSON `null` is always emitted when absent. */
@Serializable
internal class VaultReplace(val expected: CodeSaves?, val replacement: CodeSaves)

internal class VaultItemsKey private constructor(private val master: ByteArray, val isV2: Boolean) {
    private val idKey: ByteArray = if (isV2) hkdfSha256(master, V2_SALT, V2_INFO_ID) else master
    private val encKey: ByteArray = if (isV2) hkdfSha256(master, V2_SALT, V2_INFO_ENCRYPTION) else master

    val vault: String = if (isV2) {
        idKey.hex()
    } else {
        hmacSha256(master, "life-items-id-v1".toByteArray()).hex()
    }

    val text: String get() = if (isV2) formatV2(master) else base64Url(master)

    private fun aad(id: String): ByteArray = (if (isV2) "life-items-v2/$id" else "life-items-v1/$id").toByteArray()

    fun seal(item: VaultItem): CodeSaves.Record {
        val id = ByteArray(16).also(random::nextBytes).hex()
        val iv = ByteArray(12).also(random::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(encKey, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad(id))
        val clear = json.encodeToString<VaultItem>(item).toByteArray()
        try {
            require(clear.size <= MAX_RECORD_PLAIN)
            return CodeSaves.Record(id, Base64.getEncoder().encodeToString(iv + cipher.doFinal(clear)))
        } finally {
            clear.fill(0)
        }
    }

    /** Authenticates and validates every record including deletion markers; returns live records in snapshot order. */
    fun openRecords(saves: CodeSaves?): List<OpenedRecord> {
        if (saves == null) return emptyList()
        if (saves.vault != vault) {
            throw VaultProblem("That key doesn’t match. Check every character and try again. If it came from Codes and passwords, it opens those, not these.")
        }
        val ids = saves.deleted + saves.records.map { it.id }
        require(ids.all { idPattern.matches(it) } && ids.toSet().size == ids.size)
        val removed = saves.deleted.toSet()
        return buildList {
            for (record in saves.records) {
                val (id, sealed) = record
                require(sealed.length in 40..87384)
                val data = Base64.getDecoder().decode(sealed)
                require(data.size in 28..65536 && Base64.getEncoder().encodeToString(data) == sealed)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(encKey, "AES"), GCMParameterSpec(128, data, 0, 12))
                cipher.updateAAD(aad(id))
                val clear = cipher.doFinal(data, 12, data.size - 12)
                val item = try {
                    json.decodeFromString<VaultItem>(clear.decodeToString(throwOnInvalidSequence = true))
                } finally {
                    clear.fill(0)
                }
                if (item is VaultItem.Deleted) require(item.previous in removed) else add(OpenedRecord(record, item))
            }
        }
    }

    fun open(saves: CodeSaves?): Map<String, VaultItem> = openRecords(saves).associate { it.record.id to it.item }

    companion object {
        private val json = Json { classDiscriminator = "kind" }
        private val random = SecureRandom()
        private val idPattern = Regex("[0-9a-f]{32}")
        private val v2Pattern = Regex("^LV2\\.([A-Za-z0-9_-]{8}\\.){5}[A-Za-z0-9_-]{8}$")
        private val v2SeparatedPattern = Regex("^LV2\\.\\s*([A-Za-z0-9_-]{8})(?:(?:\\s+|\\s*\\.\\s*)([A-Za-z0-9_-]{8})){5}$")
        private val v2GroupPattern = Regex("[A-Za-z0-9_-]{8}")
        private val V2_SALT = "life-items-v2".toByteArray()
        private val V2_INFO_ID = "id".toByteArray()
        private val V2_INFO_ENCRYPTION = "encryption".toByteArray()
        private const val MAX_RECORD_PLAIN = 65536 - 28

        private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
        private fun base64Url(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

        private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            doFinal(data)
        }

        private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
            val prk = hmacSha256(salt, ikm)
            return hmacSha256(prk, info + byteArrayOf(1))
        }

        private fun checksum(key: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(key).copyOf(4)

        internal fun formatV2(key: ByteArray): String {
            require(key.size == 32)
            val encoded = base64Url(key + checksum(key))
            require(encoded.length == 48)
            return "LV2." + encoded.chunked(8).joinToString(".")
        }

        /** New enrollment and rotation always generate versioned, checksummed v2 recovery text. */
        fun generate(): String = formatV2(ByteArray(32).also(random::nextBytes))

        fun fromRawV2(bytes: ByteArray): VaultItemsKey {
            require(bytes.size == 32)
            return VaultItemsKey(bytes.copyOf(), isV2 = true)
        }

        /** Trims surrounding whitespace; for `LV2.` keys, also normalizes whitespace/line-break-separated six 8-char
         * groups into canonical dot-separated `LV2.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX`.
         * Dot-separated input is unchanged; v1 keys trim surrounding whitespace only. */
        fun normalize(words: String): String {
            val trimmed = words.trim()
            if (!trimmed.startsWith("LV2.")) return trimmed
            if (v2Pattern.matches(trimmed)) return trimmed
            if (!v2SeparatedPattern.matches(trimmed)) return trimmed
            val groups = v2GroupPattern.findAll(trimmed.removePrefix("LV2.")).map { it.value }.toList()
            return if (groups.size == 6) "LV2." + groups.joinToString(".") else trimmed
        }

        fun parse(words: String): VaultItemsKey {
            val trimmed = normalize(words)
            if (trimmed.startsWith("LV2.")) {
                if (!v2Pattern.matches(trimmed)) throw VaultProblem("That key doesn’t match. Check every character and try again.")
                val joined = trimmed.removePrefix("LV2.").replace(".", "")
                val decoded = runCatching { Base64.getUrlDecoder().decode(joined) }.getOrNull()
                if (decoded == null || decoded.size != 36 || base64Url(decoded) != joined) {
                    throw VaultProblem("That key doesn’t match. Check every character and try again.")
                }
                val key = decoded.copyOf(32)
                val check = decoded.copyOfRange(32, 36)
                if (!checksum(key).contentEquals(check)) throw VaultProblem("That key doesn’t match. Check every character and try again.")
                return VaultItemsKey(key, isV2 = true)
            }
            val bytes = if (trimmed.length == 43) runCatching { Base64.getUrlDecoder().decode(trimmed) }.getOrNull() else null
            if (bytes == null || bytes.size != 32 || base64Url(bytes) != trimmed) {
                throw VaultProblem("That key doesn’t match. Check every character and try again.")
            }
            return VaultItemsKey(bytes, isV2 = false)
        }
    }
}

internal const val VAULT_FULL_MESSAGE = "Your computer’s Vault is full. Delete a computer copy before adding more."
internal const val VAULT_ITEMS_MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024L
internal const val VAULT_ITEMS_MAX_REPLACE_BYTES = 2 * VAULT_ITEMS_MAX_SNAPSHOT_BYTES + 4096L
private const val READ_PATH = "/vault/items"
private const val REPLACE_PATH = "/vault/items/replace"

@OptIn(ExperimentalSerializationApi::class)
private val replaceJson = Json {
    explicitNulls = true
    encodeDefaults = true
}

internal fun encodeVaultReplace(expected: CodeSaves?, replacement: CodeSaves): ByteArray {
    require(replacement.deleted.isEmpty()) { "Replacement snapshot must not include deleted ids." }
    val bytes = replaceJson.encodeToString(VaultReplace(expected, replacement)).toByteArray()
    if (bytes.size > VAULT_ITEMS_MAX_REPLACE_BYTES) {
        throw VaultProblem(VAULT_FULL_MESSAGE)
    }
    return bytes
}

internal suspend fun LifeAPI.readVaultItems(): CodeSaves? = exchange(READ_PATH, { get() }, cancelCallOnCancel = true) {
    val source = it.body.source()
    require(!source.request(VAULT_ITEMS_MAX_SNAPSHOT_BYTES + 1))
    Json.decodeFromString<CodeSaves?>(source.readUtf8())
}

@Serializable private class Saved(val ok: Boolean)

internal suspend fun LifeAPI.replaceVaultItems(expected: CodeSaves?, replacement: CodeSaves) {
    val body = encodeVaultReplace(expected, replacement).toRequestBody("application/json".toMediaType())
    exchange(REPLACE_PATH, { post(body) }, cancelCallOnCancel = true) {
        require(!it.body.source().request(1025))
        require(Json.decodeFromString<Saved>(it.body.string()).ok)
    }
}
