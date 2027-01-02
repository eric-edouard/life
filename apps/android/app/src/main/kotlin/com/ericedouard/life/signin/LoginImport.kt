package com.ericedouard.life.signin

import java.time.Instant
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** One validated website login ready to be written into [SavedLogins]. [toString] never exposes [password]. */
class ImportCandidate(
    val site: String,
    val account: String,
    val password: String,
    /** When its password app last changed it, in seconds since 1970, if it says. */
    val changedAt: Long? = null,
) {
    /** Whether it takes the place of a login for the same site and account: only when both dates are known and its own is
     * later. With a date missing, the one already held stays. */
    fun isNewerThan(heldChangedAt: Long?) = changedAt != null && heldChangedAt != null && changedAt > heldChangedAt

    val id: String get() = "$site|$account"
    override fun toString(): String = "ImportCandidate($site, $account)"
}

/** Outcome of parsing a password export before saving. */
data class ImportParseResult(
    val candidates: List<ImportCandidate>,
    val rejected: Int,
    val duplicates: Int,
    val truncated: Boolean,
    val cards: List<PaymentCard> = emptyList(),
)

/** Why this phone's Vault opened or kept nothing, when Android itself says. Any other failure proves no cause. */
enum class VaultRefusal { Cancelled, NoScreenLock, TooManyTries }

/** Exact per-item counts returned by [SavedLogins.importBatch]. */
data class ImportBatchResult(
    val saved: Int,
    val updated: Int,
    val skipped: Int,
    val failed: Int,
    /** The same counts for the payment cards brought with them; null when none were. */
    val cards: ImportBatchResult? = null,
    /** What stopped it, if known. */
    val refusal: VaultRefusal? = null,
)

/** Reads website logins out of a password app's transfer (Android's Credential Transfer, FIDO's Credential Exchange
 * Format) or its CSV file (`url`, `username` and `password` columns). Both pass the same [login] and [Collector]. */
object LoginImport {
    const val MAX_BYTES = 2 * 1024 * 1024
    const val MAX_TRANSFER_CHARS = 16 * 1024 * 1024
    const val MAX_ROWS = 2_000
    const val MAX_FIELD_CHARS = 1_024

    fun parseGooglePasswordCsv(bytes: ByteArray): ImportParseResult {
        if (bytes.isEmpty()) return ImportParseResult(emptyList(), rejected = 0, duplicates = 0, truncated = false)
        if (bytes.size > MAX_BYTES) return ImportParseResult(emptyList(), rejected = 1, duplicates = 0, truncated = true)
        var text = try {
            bytes.decodeToString(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            return ImportParseResult(emptyList(), rejected = 1, duplicates = 0, truncated = false)
        }
        if (text.startsWith("\uFEFF")) text = text.substring(1)

        val (rows, unterminated) = parseCsvRows(text, maxRows = MAX_ROWS + 1)
        val header = rows.firstOrNull()
            ?: return ImportParseResult(emptyList(), rejected = if (unterminated) 1 else 0, duplicates = 0, truncated = false)
        val normalized = header.map { it.trim().lowercase() }
        val urlIndex = normalized.indexOf("url")
        val userIndex = normalized.indexOf("username")
        val passIndex = normalized.indexOf("password")
        if (urlIndex < 0 || userIndex < 0 || passIndex < 0) {
            return ImportParseResult(
                emptyList(),
                rejected = (rows.size - 1).coerceAtLeast(0) + if (unterminated) 1 else 0,
                duplicates = 0,
                truncated = false,
            )
        }

        val dataRows = rows.drop(1)
        val truncated = dataRows.size > MAX_ROWS
        val bounded = dataRows.take(MAX_ROWS)

        val kept = Collector()
        kept.rejected = if (unterminated) 1 else 0
        for (row in bounded) {
            if (row.all { it.trim().isEmpty() }) continue
            val found = if (urlIndex >= row.size || userIndex >= row.size || passIndex >= row.size) null
            else login(row[urlIndex], row[userIndex], row[passIndex])
            if (found == null) kept.rejected += 1 else kept.add(found)
        }
        return kept.result(truncated)
    }

    /** What another password app sent: a login for each https site of an item, and its payment cards. Passkeys, codes, PINs
     * and notes are never kept; an item that gives neither counts once as left behind. Null for a transfer that can't be read or is too big. */
    fun parseTransfer(json: String, now: Instant = Instant.now()): ImportParseResult? {
        if (json.length > MAX_TRANSFER_CHARS) return null
        val accounts = try {
            Json.parseToJsonElement(json)["accounts"] as? JsonArray
        } catch (_: SerializationException) {
            null
        } ?: return null
        val kept = Collector()
        for (item in accounts.flatMap { it["items"].list }) {
            val urls = item["scope"]["urls"].list.mapNotNull { it.text }
            val found = item["credentials"].list.filter { it["type"].text == "basic-auth" }.flatMap { basic ->
                urls.mapNotNull { login(it, basic["username"]["value"].text.orEmpty(), basic["password"]["value"].text.orEmpty()) }
            }.distinctBy { it.id } // Two pages of one site are one login, not a duplicate.
            val cards = item["credentials"].list.filter { it["type"].text == "credit-card" }.mapNotNull { sent ->
                fun field(name: String) = sent[name]["value"].text
                PaymentCard.of(field("number").orEmpty(), field("fullName").orEmpty(), field("expiryDate").orEmpty(), field("verificationNumber"), now)
            }
            if (found.isEmpty() && cards.isEmpty()) kept.rejected += 1
            for (card in cards) {
                if (kept.size >= MAX_ROWS) return kept.result(truncated = true)
                kept.add(card)
            }
            for (login in found) {
                if (kept.size >= MAX_ROWS) return kept.result(truncated = true)
                kept.add(login)
            }
        }
        return kept.result(truncated = false)
    }

    private operator fun JsonElement?.get(key: String): JsonElement? = (this as? JsonObject)?.get(key)
    private val JsonElement?.list: List<JsonElement> get() = (this as? JsonArray).orEmpty()
    private val JsonElement?.text: String? get() = (this as? JsonPrimitive)?.contentOrNull

    /** One login Life may keep: an https site, an account and a password, each within bounds. An address without a scheme is
     * https. The password is kept exactly as sent. Shared by imports and manual "Add a login". */
    fun login(address: String, account: String, password: String, changedAt: Long? = null): ImportCandidate? {
        val name = account.trim()
        val url = address.trim().let { if ("://" !in it && '.' in it && it.none(Char::isWhitespace)) "https://$it" else it }
        if (url.length > MAX_FIELD_CHARS || name.isEmpty() || name.length > MAX_FIELD_CHARS) return null
        if (password.isEmpty() || password.length > MAX_FIELD_CHARS) return null
        val parsed = url.toHttpUrlOrNull() ?: return null
        if (parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) return null
        return ImportCandidate(siteOf(url) ?: return null, name, password, changedAt)
    }

    private class Collector {
        private val held = LinkedHashMap<String, ImportCandidate>()
        private val cards = LinkedHashMap<Pair<String, java.time.YearMonth>, PaymentCard>()
        private var duplicates = 0
        var rejected = 0
        val size get() = held.size + cards.size

        fun add(card: PaymentCard) {
            if (cards.putIfAbsent(card.number to card.expiry, card) != null) duplicates += 1
        }

        fun add(login: ImportCandidate) {
            val before = held[login.id]
            if (before != null) duplicates += 1
            if (before == null || login.isNewerThan(before.changedAt)) held[login.id] = login
        }

        fun result(truncated: Boolean) = ImportParseResult(held.values.toList(), rejected, duplicates, truncated, cards.values.toList())
    }

    private fun parseCsvRows(text: String, maxRows: Int): Pair<List<List<String>>, Boolean> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val field = StringBuilder()
        var inQuotes = false
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (inQuotes) {
                if (ch == '"') {
                    if (i + 1 < text.length && text[i + 1] == '"') {
                        field.append('"')
                        i += 2
                        continue
                    }
                    inQuotes = false
                } else {
                    field.append(ch)
                }
            } else {
                when (ch) {
                    '"' -> if (field.isEmpty()) inQuotes = true else field.append(ch)
                    ',' -> {
                        row += field.toString()
                        field.setLength(0)
                    }
                    '\r' -> {
                        if (i + 1 < text.length && text[i + 1] == '\n') i += 1
                        row += field.toString()
                        field.setLength(0)
                        rows += row
                        row = mutableListOf()
                        if (rows.size > maxRows) return rows to false
                    }
                    '\n' -> {
                        row += field.toString()
                        field.setLength(0)
                        rows += row
                        row = mutableListOf()
                        if (rows.size > maxRows) return rows to false
                    }
                    else -> field.append(ch)
                }
            }
            i += 1
        }
        if (inQuotes) return rows to true
        if (field.isNotEmpty() || row.isNotEmpty()) {
            row += field.toString()
            rows += row
        }
        return rows to false
    }
}
