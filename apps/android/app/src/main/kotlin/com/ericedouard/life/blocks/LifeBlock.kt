package com.ericedouard.life.blocks

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.ui.Markdown
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** One of Life's components in an answer: a fenced block, ```` ```life:<kind> ````, around its JSON (the iPhone's `LifeBlock`,
 * the server's `wire/answer-blocks.ts`). An unknown kind or a body that does not read whole is dropped. */
sealed interface LifeBlock {
    data class Contact(val contacts: List<Entry>) : LifeBlock {
        data class Entry(val name: String, val number: String, val isOrganization: Boolean = false, val ref: String? = null)
    }
    data class Phrase(val lang: String, val mine: String, val text: String, val to: String?) : LifeBlock
    data class Place(val name: String, val address: String) : LifeBlock
    /** What Life asks him: one question, or up to four at once. */
    data class Question(val asked: List<Asked>) : LifeBlock {
        /** One of them. Alone it may have no `question`: the words before the block ask it. */
        data class Asked(
            val answers: List<Answer>, val recommended: String? = null, val name: String? = null, val question: String? = null,
            val isSeveral: Boolean = false,
        ) {
            /** Several ticked answers as his one answer, in the question's own order. */
            fun words(ticked: Set<String>): String =
                answers.map { it.answer }.filter { it in ticked }.joinToString(", ")
        }
        data class Answer(val answer: String, val why: String? = null)

        /** The one question a single tap answers; null when there are several, or several answers can be picked. */
        val tappable get() = asked.singleOrNull()?.takeUnless { it.isSeveral }

        /** Every question with its answers, as words he reads and answers by typing. Null: the words before the block hold it all. */
        val words: String? get() = if (asked.singleOrNull()?.let { it == Asked(it.answers, it.recommended) && it.answers.all { a -> a.why == null } } == true) null
            else asked.joinToString("\n\n") { one ->
                (listOfNotNull(one.question) + one.answers.map { a -> "• " + a.answer + a.why?.let { ": $it" }.orEmpty() }).joinToString("\n")
            }
    }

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
    data class Settings(val keys: List<String>? = null, val offer: Offer? = null) : LifeBlock {
        data class Offer(val key: String, val label: String)
    }

    /** A page of its own; `fallback` says it in words. Optional server SHA-256 `digest` checked before drawing. */
    data class Visual(
        val html: String,
        val fallback: String,
        val title: String?,
        val refs: List<String>,
        val digest: String? = null,
    ) : LifeBlock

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
                "contact" -> contacts(o)?.let(::Contact)
                "items" -> refs(body)?.ifEmpty { null }?.let(::Items)
                "pictures" -> refs(body)?.ifEmpty { null }?.let(::Pictures)
                "settings" -> {
                    val offer = (o["offer"] as? JsonObject)?.let { off ->
                        val key = off["key"].words()?.ifEmpty { null } ?: return@let null
                        val label = off["label"].words()?.ifEmpty { null } ?: return@let null
                        Settings.Offer(key, label)
                    }
                    Settings(keys = strings(o["keys"]), offer = offer)
                }
                "place" -> Place(string("name") ?: return null, string("address") ?: return null)
                "phrase" -> Phrase(string("lang") ?: return null, string("mine") ?: return null, string("text") ?: return null, string("to"))
                "question" -> questions(o)?.let(::Question)
                "which_person" -> people(o["people"])?.let(::WhichPerson)
                "visual" -> {
                    val refs = if ("refs" in o) refs(o["refs"])?.takeIf { it.size <= MAX_REFS } ?: return null else emptyList()
                    val title = string("title")?.trim()?.also { if (it.length > MAX_TITLE) return null }
                    // Explicit blank or non-string digest stays non-null ("") so SealedDigest fails closed to fallback.
                    val digest = o["digest"]?.takeIf { it !is JsonNull }?.let { it.words()?.trim().orEmpty() }
                    Visual(string("html").within(MAX_HTML_BYTES) ?: return null, string("fallback").within(MAX_FALLBACK_BYTES) ?: return null, title, refs, digest)
                }
                else -> null
            }
        }

        private fun JsonElement?.words(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun String?.within(bytes: Int) = this?.trim()?.takeIf { it.isNotEmpty() && it.encodeToByteArray().size <= bytes }
        private fun strings(value: JsonElement?): List<String>? = (value as? JsonArray)?.mapNotNull { it.words() }

        /** `life:<ref>` and the bare ref are the same thing: held bare. */
        private fun refs(value: JsonElement?) = strings(value)?.map { it.removePrefix("life:") }?.filter { it.isNotEmpty() }

        /** `answers` asks one plain question; `questions` up to four, and one that does not read whole drops the block. */
        private fun questions(o: JsonObject): List<Question.Asked>? {
            fun JsonObject.string(key: String) = this[key].words()?.ifEmpty { null }
            fun asked(answers: List<Question.Answer>) = answers.distinctBy { it.answer }.takeIf { it.size >= 2 }
            strings(o["answers"])?.let { plain -> asked(plain.map { Question.Answer(it) })?.let { return listOf(Question.Asked(it, o.string("recommended"))) } }
            val items = (o["questions"] as? JsonArray)?.ifEmpty { null } ?: return null
            val read = items.mapNotNull { item ->
                val q = item as? JsonObject ?: return@mapNotNull null
                val answers = (q["answers"] as? JsonArray).orEmpty().mapNotNull { tile ->
                    val a = tile as? JsonObject
                    a?.string("answer")?.let { Question.Answer(it, a.string("why")) }
                }
                val (name, question) = q.string("name") to q.string("question")
                if (items.size > 1 && (name == null || question == null)) return@mapNotNull null
                Question.Asked(asked(answers) ?: return@mapNotNull null, q.string("recommended"), name, question, (q["several"] as? JsonPrimitive)?.content == "true")
            }
            return read.takeIf { it.size == items.size }
        }

        private fun contacts(o: JsonObject): List<Contact.Entry>? {
            fun entry(item: JsonObject): Contact.Entry? {
                val name = item["name"].words()?.trim()?.ifEmpty { null } ?: return null
                val number = item["number"].words()?.trim()?.ifEmpty { null } ?: return null
                return Contact.Entry(name, number, item["kind"].words() == "organization", item["ref"].words()?.trim()?.ifEmpty { null })
            }
            val list = (o["contacts"] as? JsonArray)?.let { items ->
                items.mapNotNull { (it as? JsonObject)?.let(::entry) }.takeIf { it.size == items.size }
            } ?: listOfNotNull(entry(o))
            return list.takeIf { it.size in 1..8 }
        }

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
         * never Markdown: drawn when it reads, dropped when it does not. Of blocks that ask, the first alone: a reply names
         * the entry, so one entry asks once (`openQuestionsOf` on the server). */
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
                val block = if (kind != "visual" || isClosed) LifeBlock.of(kind, body.joinToString("\n")) else null
                val isAskedAgain = block is LifeBlock.Question && any { (it as? Block)?.block is LifeBlock.Question }
                if (block != null && !isAskedAgain) add(Block(block))
            }
            flush()
        }

        /** Its words as he reads them, a visual's or contact's in place of it: what Copy takes and a notification says. */
        fun plainText(parts: List<AnswerPart>): String = parts.mapNotNull { part ->
            when (part) {
                is Words -> Markdown.plainText(part.markdown)
                is Block -> when (val block = part.block) {
                    is LifeBlock.Visual -> Markdown.plainText(block.fallback)
                    is LifeBlock.Contact -> block.contacts.joinToString("\n") { "${it.name}: ${it.number}" }
                    else -> null
                }
            }
        }.filter { it.isNotEmpty() }.joinToString("\n\n")

        private val quoteMarks = Regex("^( *>)+ *")
        private fun unquoted(line: String) = line.replace(quoteMarks, "")
    }
}
