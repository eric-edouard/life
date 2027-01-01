package com.ericedouard.life.signin

import java.time.Instant
import java.time.YearMonth
import java.time.ZoneOffset
import java.time.format.DateTimeParseException

/** One payment card, checked: what a checkout asks for (the iPhone's `PaymentCard`). [toString] never exposes its number,
 * name or code. */
class PaymentCard private constructor(
    val number: String,
    val holder: String,
    val expiry: YearMonth,
    /** Only when his password app sent it or he typed it. */
    val code: String?,
) {
    /** What he may see of a card without his check, and what tells two apart. */
    data class Face(val brand: String, val lastFour: String, val expiry: YearMonth)

    val face: Face get() = Face(brandOf(number), number.takeLast(4), expiry)
    override fun toString(): String = "PaymentCard(${face.brand} ${face.lastFour})"

    companion object {
        /** Null for a number that is no card's, an expiry past or not written `2031-04`, or a code that is no code. */
        fun of(number: String, holder: String, expiry: String, code: String?, now: Instant): PaymentCard? {
            val digits = number.filterNot { it.isWhitespace() || it == '-' }
            val name = holder.trim()
            val check = code.orEmpty().trim()
            val month = try {
                YearMonth.parse(expiry.trim())
            } catch (_: DateTimeParseException) {
                return null
            }
            // Good through the whole of its month, wherever he is: a day of grace past UTC's.
            val ends = month.plusMonths(1).atDay(2).atStartOfDay().toInstant(ZoneOffset.UTC)
            val isGood = digits.length in 12..19 && digits.all { it in '0'..'9' } && passesLuhn(digits) &&
                now < ends && name.length <= LoginImport.MAX_FIELD_CHARS &&
                (check.isEmpty() || check.length in 3..4 && check.all { it in '0'..'9' })
            return if (isGood) PaymentCard(digits, name, month, check.ifEmpty { null }) else null
        }

        /** The check digit every card number ends with: it catches a mistyped one. */
        private fun passesLuhn(digits: String): Boolean {
            val sum = digits.reversed().mapIndexed { place, char ->
                val digit = char - '0'
                if (place % 2 == 0) digit else if (digit > 4) digit * 2 - 9 else digit * 2
            }.sum()
            return sum % 10 == 0 && digits.any { it != '0' }
        }

        private fun brandOf(number: String): String = when {
            number.startsWith("4") -> "Visa"
            number.take(2).toInt() in 51..55 || number.take(4).toInt() in 2221..2720 -> "Mastercard"
            number.take(2) == "34" || number.take(2) == "37" -> "American Express"
            else -> "Card"
        }
    }
}
