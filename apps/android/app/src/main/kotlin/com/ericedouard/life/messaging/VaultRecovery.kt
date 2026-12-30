package com.ericedouard.life.messaging

import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

internal class VaultRecovery private constructor(private val key: SecretKeySpec) {
    class Record(val id: String, val sealed: ByteArray)
    class Restored(val message: VaultMessage, val verified: Instant)

    @Serializable private class Payload(
        val id: String, val chat: String, val at: Long, val kind: VaultMessage.Kind,
        val value: String, val verified: Long, val edit: Long? = null, val versions: Int? = null,
    )

    constructor() : this(SecretKeySpec(ByteArray(32).also { SecureRandom().nextBytes(it) }, "AES"))

    val identity: String get() = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key.encoded, "HmacSHA256"))
        doFinal("life-vault-id-v1".toByteArray()).joinToString("") { "%02x".format(it) }
    }

    val code: String get() = Base64.getUrlEncoder().withoutPadding().encodeToString(key.encoded)

    companion object {
        fun from(code: String): VaultRecovery {
            require(code.matches(Regex("[A-Za-z0-9_-]{43}")))
            val bytes = Base64.getUrlDecoder().decode(code)
            require(bytes.size == 32)
            return VaultRecovery(SecretKeySpec(bytes, "AES")).also { require(it.code == code) }
        }
    }

    private fun context(id: String): ByteArray {
        require(id.matches(Regex("[0-9a-f]{32}")))
        return "life-vault-v1/$id".toByteArray()
    }

    fun seal(message: VaultMessage, verified: Instant): Record {
        require(!message.value.isNullOrEmpty() && message.kind != VaultMessage.Kind.KeyReference &&
            message.kind != VaultMessage.Kind.PhraseReference)
        val payload = Payload(message.id, message.chat, message.at.toEpochMilli(), message.kind,
            message.value, verified.toEpochMilli(), message.edit?.toEpochMilli(), message.versions)
        val plain = Json.encodeToString(payload).toByteArray()
        require(plain.size <= 65536 - 28)
        val id = UUID.randomUUID().toString().replace("-", "")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        check(cipher.iv.size == 12)
        cipher.updateAAD(context(id))
        return Record(id, cipher.iv + cipher.doFinal(plain))
    }

    fun restore(record: Record): Restored = try {
        require(record.sealed.size in 28..65536)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, record.sealed, 0, 12))
        cipher.updateAAD(context(record.id))
        val data = cipher.doFinal(record.sealed, 12, record.sealed.size - 12)
        val p = Json.decodeFromString<Payload>(data.decodeToString(throwOnInvalidSequence = true))
        val source = p.chat.removePrefix("chat:").substringBefore('|')
        require(source.isNotEmpty() && p.chat.startsWith("chat:$source|") && p.chat.length > source.length + 6 &&
            p.id.startsWith("msg:$source|") && p.id.length > source.length + 5 && p.value.isNotEmpty() &&
            p.kind != VaultMessage.Kind.PhraseReference && p.kind != VaultMessage.Kind.KeyReference)
        Restored(VaultMessage(p.id, p.chat, Instant.ofEpochMilli(p.at), p.edit?.let(Instant::ofEpochMilli),
            p.versions, p.kind, p.value), Instant.ofEpochMilli(p.verified))
    } catch (_: Exception) {
        error("Vault recovery unavailable")
    }
}
