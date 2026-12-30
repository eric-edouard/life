package com.ericedouard.life.messaging

import com.ericedouard.life.answers.WireInstant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
internal class VaultMessage(
    val id: String,
    val chat: String,
    val at: WireInstant,
    val edit: WireInstant?,
    val versions: Int?,
    val kind: Kind,
    val value: String?,
) {
    @Serializable enum class Kind {
        @SerialName("password") Password,
        @SerialName("wifi") Wifi,
        @SerialName("token") Token,
        @SerialName("door") Door,
        @SerialName("gate") Gate,
        @SerialName("phrase_reference") PhraseReference,
        @SerialName("key_reference") KeyReference,
        @SerialName("phrase_copy") PhraseCopy,
        @SerialName("key_copy") KeyCopy;
        val isCopy get() = this == PhraseCopy || this == KeyCopy
    }

    fun matches(other: VaultMessage): Boolean =
        id == other.id && chat == other.chat && at == other.at && edit == other.edit &&
            versions == other.versions && kind == other.kind && value == other.value

    companion object {
        private val phrase = Regex("[a-z]+(?: [a-z]+){11,23}")
        private val privateKey = Regex("[a-zA-Z0-9+/=._-]{32,8192}")
        private val code = Regex("[0-9]{4,8}")
        private val ordinary = Regex("""[^\s:;=]{4,512}""")
        private val number = Regex("[0-9-]+")

        fun read(message: ChatMessage, page: ChatPageRead, explicit: Boolean = false): VaultMessage? {
            if (page.chat.marks.hiddenInLife || page.chat.personNotify?.hiddenInLife == true ||
                message.chat !in page.chat.chats || !message.chat.startsWith("chat:") ||
                !message.id.startsWith("msg:" + message.chat.removePrefix("chat:").substringBefore('|') + "|") ||
                message.cut != false || message.kind != "text" || message.hidden || message.deleted != null ||
                message.unavailable != null || message.files.isNotEmpty()
            ) return null
            val (kind, value) = assignment(message.text, explicit) ?: return null
            return VaultMessage(message.id, message.chat, message.at, message.edited?.at, message.edited?.versions, kind, value)
        }

        fun assignment(text: String, explicit: Boolean = false): Pair<Kind, String?>? {
            if (text.length > 8192 || text.toByteArray().size > 8192 || text.any { it.isISOControl() || it.category == CharCategory.FORMAT }) return null
            val separator = text.indexOfAny(charArrayOf(':', '='))
            if (separator <= 0) return null
            val label = text.take(separator).trim().lowercase()
            val value = text.substring(separator + 1).trim()
            return when (label) {
                "recovery phrase", "seed phrase" -> if (!phrase.matches(value)) null else
                    if (explicit) Kind.PhraseCopy to value else Kind.PhraseReference to null
                "private key" -> if (!privateKey.matches(value)) null else
                    if (explicit) Kind.KeyCopy to value else Kind.KeyReference to null
                "door code", "gate code" -> if (!code.matches(value)) null else
                    (if (label == "door code") Kind.Door else Kind.Gate) to value
                else -> {
                    if (value.any { it.isWhitespace() } || !ordinary.matches(value) || number.matches(value)) return null
                    when (label) {
                        "password", "mot de passe" -> Kind.Password
                        "wifi password", "wi-fi password" -> Kind.Wifi
                        "api key", "api_key", "access token", "api token" -> Kind.Token
                        else -> return null
                    } to value
                }
            }
        }
    }
}
