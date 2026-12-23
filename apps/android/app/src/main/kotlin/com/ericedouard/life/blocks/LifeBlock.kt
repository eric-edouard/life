package com.ericedouard.life.blocks

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.ui.Markdown
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** One of Life's components in an answer: a fenced block, ```` ```life:<kind> ````, around its JSON (the iPhone's `LifeBlock`,
 * the server's `wire/answer-blocks.ts`). An unknown kind or a body that does not read whole is dropped. */
sealed interface LifeBlock {
    data class Phrase(val lang: String, val mine: String, val text: String, val to: String?) : LifeBlock
    data class Place(val name: String, val address: String) : LifeBlock
    data class Question(val answers: List<String>, val recommended: String?) : LifeBlock

    /** Several people a name could be. */
    data class WhichPerson(val people: List<Person>) : LifeBlock {
        data class Person(val name: String, val line: String) {
            /** What a tap on it sends as his words. */
            val words get() = "$name ($line)"
        }
    }

    /** Life's own things, by ref. */
    data class Items(val refs: List<String>) : LifeBlock
    data class Pictures(val refs: List<String>) : LifeBlock
    data object Settings : LifeBlock

    /** A page of its own; `fallback` says it in words. */
    data class Visual(val html: String, val fallback: String, val title: String?, val refs: List<String>) : LifeBlock

    companion object {
        private const val MAX_HTML_BYTES = 64_000
        private const val MAX_FALLBACK_BYTES = 1_000
        private const val MAX_TITLE = 120
        private const val MAX_REFS = 20

        fun of(kind: String, json: String): LifeBlock? {
            val body = try { wireJson.parseToJsonElement(json) } catch (_: SerializationException) { return null }
            val o = body as? JsonObject ?: JsonObject(emptyMap())
            fun string(key: String) = o[key].words()?.ifEmpty { null }
            return when (kind) {
                "items" -> refs(body)?.ifEmpty { null }?.let(::Items)
                "pictures" -> refs(body)?.ifEmpty { null }?.let(::Pictures)
                "settings" -> Settings
                "place" -> Place(string("name") ?: return null, string("address") ?: return null)
                "phrase" -> Phrase(string("lang") ?: return null, string("mine") ?: return null, string("text") ?: return null, string("to"))
                "question" -> strings(o["answers"])?.takeIf { it.size >= 2 }?.let { Question(it, string("recommended")) }
                "which_person" -> people(o["people"])?.let(::WhichPerson)
                "visual" -> {
                    val refs = if ("refs" in o) refs(o["refs"])?.takeIf { it.size <= MAX_REFS } ?: return null else emptyList()
                    val title = string("title")?.trim()?.also { if (it.length > MAX_TITLE) return null }
                    Visual(string("html").within(MAX_HTML_BYTES) ?: return null, string("fallback").within(MAX_FALLBACK_BYTES) ?: return null, title, refs)
                }
                else -> null
            }
        }

        private fun JsonElement?.words(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun String?.within(bytes: Int) = this?.trim()?.takeIf { it.isNotEmpty() && it.encodeToByteArray().size <= bytes }
        private fun strings(value: JsonElement?): List<String>? = (value as? JsonArray)?.mapNotNull { it.words() }

        /** `life:<ref>` and the bare ref are the same thing: held bare. */
        private fun refs(value: JsonElement?) = strings(value)?.map { it.removePrefix("life:") }?.filter { it.isNotEmpty() }

        private fun people(value: JsonElement?): List<WhichPerson.Person>? {
            val tiles = value as? JsonArray ?: return null
            val people = tiles.mapNotNull { tile ->
                fun field(key: String) = (tile as? JsonObject)?.get(key).words()?.ifEmpty { null }
                WhichPerson.Person(field("name") ?: return@mapNotNull null, field("line") ?: return@mapNotNull null)
            }
            return people.takeIf { it.size == tiles.size && it.size >= 2 }
        }
    }
}

/** A stretch of an answer: Markdown, or one of Life's blocks. */
sealed interface AnswerPart {
    data class Words(val markdown: String) : AnswerPart
    data class Block(val block: LifeBlock) : AnswerPart

    companion object {
        /** An answer's parts in order. A fence of any indent, quoted or not, whose first word is `life:<kind>`, is a block,
         * never Markdown: drawn when it reads, dropped when it does not. */
        fun of(text: String): List<AnswerPart> = buildList {
            val prose = mutableListOf<String>()
            fun flush() {
                prose.joinToString("\n").trim().takeIf { it.isNotEmpty() }?.let { add(Words(it)) }
                prose.clear()
            }
            val lines = text.split("\n")
            var at = 0
            while (at < lines.size) {
                val line = lines[at++]
                val opening = unquoted(line).trimStart(' ', '\t')
                val mark = opening.firstOrNull()
                val ticks = opening.takeWhile { it == mark }.length
                val info = opening.drop(ticks).trim()
                if ((mark != '`' && mark != '~') || ticks < 3 || !info.startsWith("life:")) {
                    prose += line
                    continue
                }
                val body = mutableListOf<String>()
                var isClosed = false
                while (at < lines.size && !isClosed) {
                    val next = unquoted(lines[at++])
                    val end = next.trim()
                    isClosed = end.length >= ticks && end.all { it == mark }
                    if (!isClosed) body += next
                }
                flush()
                val kind = info.removePrefix("life:").takeWhile { !it.isWhitespace() }
                // A visual cut short never runs.
                if (kind != "visual" || isClosed) LifeBlock.of(kind, body.joinToString("\n"))?.let { add(Block(it)) }
            }
            flush()
        }

        /** Its words as he reads them, a visual's in place of it: what Copy takes and a notification says. */
        fun plainText(parts: List<AnswerPart>): String = parts.mapNotNull { part ->
            when (part) {
                is Words -> Markdown.plainText(part.markdown)
                is Block -> (part.block as? LifeBlock.Visual)?.let { Markdown.plainText(it.fallback) }
            }
        }.filter { it.isNotEmpty() }.joinToString("\n\n")

        private val quoteMarks = Regex("^( *>)+ *")
        private fun unquoted(line: String) = line.replace(quoteMarks, "")
    }
}
