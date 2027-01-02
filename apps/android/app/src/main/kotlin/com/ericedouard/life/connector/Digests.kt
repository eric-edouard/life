package com.ericedouard.life.connector

import java.security.MessageDigest

/** Lowercase hex SHA-256 digest of `bytes`. */
fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/** Lowercase hex SHA-256 digest of UTF-8 `text`. */
fun sha256Hex(text: String): String = sha256Hex(text.toByteArray(Charsets.UTF_8))
