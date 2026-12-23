package com.ericedouard.life.pendant

import java.io.ByteArrayOutputStream

// Protobuf's wire format, as much of it as the Limitless Pendant speaks. Ported from the iPhone's
// `apps/ios/Kit/Sources/PendantProtocol/Wire.swift`. Reading never trusts a length, and throws `ProtocolException` on what it can't read.

/** A decoded message: its fields in wire order. A scalar is the last one sent, and one of another wire type is no value. */
class ProtoMessage(bytes: ByteArray) {
    /** A `Long` for a number, a `ByteArray` for the rest. */
    private class Field(val number: Int, val value: Any?)

    private val fields: List<Field> = Reader(bytes).fields()

    fun has(number: Int) = fields.any { it.number == number }

    fun number(number: Int): Long? = fields.lastOrNull { it.number == number && it.value is Long }?.value as Long?

    fun allBytes(number: Int): List<ByteArray> = fields.filter { it.number == number }.mapNotNull { it.value as? ByteArray }

    fun bytes(number: Int): ByteArray? = allBytes(number).lastOrNull()

    fun text(number: Int): String? = bytes(number)?.decodeToString()

    fun message(number: Int): ProtoMessage? = bytes(number)?.let(::ProtoMessage)

    private class Reader(private val bytes: ByteArray) {
        private var at = 0

        fun fields() = buildList {
            while (at < bytes.size) {
                val key = varint()
                val number = key ushr 3
                if (number !in 1..MAX_FIELD) throw ProtocolException("field number $number")
                add(Field(number.toInt(), when (val type = (key and 7).toInt()) {
                    0 -> varint()
                    1 -> null.also { take(8) }
                    2 -> take(varint())
                    5 -> null.also { take(4) }
                    else -> throw ProtocolException("wire type $type")
                }))
            }
        }

        private fun take(count: Long): ByteArray {
            // A length past 2^63 reads as negative.
            if (count < 0 || count > bytes.size - at) throw ProtocolException("truncated")
            return bytes.copyOfRange(at, at + count.toInt()).also { at += count.toInt() }
        }

        private fun varint(): Long {
            var result = 0L
            for (shift in 0..63 step 7) {
                if (at == bytes.size) throw ProtocolException("truncated")
                val byte = bytes[at++].toInt()
                // The tenth byte only carries the top bit.
                if (shift == 63 && byte !in 0..1) break
                result = result or ((byte and 0x7F).toLong() shl shift)
                if (byte >= 0) return result
            }
            throw ProtocolException("a number too long")
        }
    }

    private companion object {
        const val MAX_FIELD = 536_870_911L
    }
}

/** Writes a message; a zero is written too, which the Pendant accepts. */
class ProtoWriter {
    private val out = ByteArrayOutputStream()
    val bytes: ByteArray get() = out.toByteArray()

    fun number(number: Int, value: Long) = apply {
        varint(number.toLong() shl 3)
        varint(value)
    }

    fun bytes(number: Int, value: ByteArray) = apply {
        varint(number.toLong() shl 3 or 2)
        varint(value.size.toLong())
        out.write(value)
    }

    fun message(number: Int, build: ProtoWriter.() -> Unit) = bytes(number, ProtoWriter().apply(build).bytes)

    private fun varint(value: Long) {
        var left = value
        while (left and 0x7FL.inv() != 0L) {
            out.write((left and 0x7F or 0x80).toInt())
            left = left ushr 7
        }
        out.write(left.toInt())
    }
}
