package com.ericedouard.life.signin

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** One validated website login ready to be written into [SavedLogins]. [toString] never exposes [password]. */
class ImportCandidate(
    val site: String,
    val account: String,
    val password: String,
) {
    val id: String get() = "$site|$account"
    override fun toString(): String = "ImportCandidate($site, $account)"
}

/** How [SavedLogins.importBatch] handles an entry whose `(site, account)` already exists on this phone. */
enum class ImportConflictPolicy {
    KeepExisting,
    ReplaceExisting,
}

/** Outcome of parsing a password export before saving. */
data class ImportParseResult(
    val candidates: List<ImportCandidate>,
    val rejected: Int,
    val duplicates: Int,
    val truncated: Boolean,
)

/** Exact per-item counts returned by [SavedLogins.importBatch]. */
data class ImportBatchResult(
    val saved: Int,
    val updated: Int,
    val skipped: Int,
    val failed: Int,
)

/** Bounded local parser for Google Password Manager / Chrome CSV exports (`name,url,username,password,...`). */
object LoginImport {
    const val MAX_BYTES = 2 * 1024 * 1024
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

        val candidates = mutableListOf<ImportCandidate>()
        val seen = mutableSetOf<String>()
        var rejected = if (unterminated) 1 else 0
        var duplicates = 0

        for (row in bounded) {
            if (row.all { it.trim().isEmpty() }) continue
            if (urlIndex >= row.size || userIndex >= row.size || passIndex >= row.size) {
                rejected += 1
                continue
            }
            val rawUrl = row[urlIndex].trim()
            val account = row[userIndex].trim()
            val password = row[passIndex]
            val parsedUrl = rawUrl.toHttpUrlOrNull()
            val site = siteOf(rawUrl)
            if (
                rawUrl.isEmpty() || rawUrl.length > MAX_FIELD_CHARS ||
                account.isEmpty() || account.length > MAX_FIELD_CHARS ||
                password.isEmpty() || password.length > MAX_FIELD_CHARS ||
                parsedUrl == null || parsedUrl.username.isNotEmpty() || parsedUrl.password.isNotEmpty() ||
                site == null
            ) {
                rejected += 1
                continue
            }
            val candidate = ImportCandidate(site, account, password)
            if (seen.add(candidate.id)) {
                candidates += candidate
            } else {
                duplicates += 1
            }
        }
        return ImportParseResult(candidates, rejected, duplicates, truncated)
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
