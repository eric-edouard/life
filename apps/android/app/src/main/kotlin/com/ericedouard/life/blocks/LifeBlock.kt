package com.ericedouard.life.blocks

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.files.ThreadFile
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
    /** Files an agent made or found for him, each opened on its own page. */
    data class Files(val files: List<ThreadFile>) : LifeBlock
    data class Links(val links: List<Entry>) : LifeBlock {
        data class Entry(val url: String, val title: String? = null, val keyFact: String? = null, val line: String? = null)
    }
    data class Place(val name: String, val address: String) : LifeBlock
    /** What Life asks him: one question, or up to four at once. */
    data class Question(val asked: List<Asked>) : LifeBlock {
        /** One of them. Alone it may have no `question`: the words before the block ask it. */
        data class Asked(
            val answers: List<Answer>, val recommended: String? = null, val name: String? = null, val question: String? = null,
            val isSeveral: Boolean = false, val isPlain: Boolean = false,
        ) {
            /** Several ticked answers as his one answer, in the question's own order. */
            fun words(ticked: Set<String>): String =
                answers.map { it.answer }.filter { it in ticked }.joinToString(", ")

            /** Which answers `words` ticked, whatever commas they hold; empty when they are his own. */
            fun ticked(words: String): Set<String> {
                if (words.isEmpty() || answers.isEmpty() || answers.size > 20) return emptySet()
                var best: Set<String>? = null
                val limit = 1 shl answers.size
                for (bits in 1 until limit) {
                    val candidate = buildSet {
                        for (i in answers.indices) if ((bits and (1 shl i)) != 0) add(answers[i].answer)
                    }
                    if (this.words(candidate) == words && (best == null || candidate.size < best.size)) {
                        best = candidate
                    }
                }
                return best.orEmpty()
            }
        }
        data class Answer(val answer: String, val why: String? = null)

        /** The one question a single tap answers; null when there are several, or several answers can be picked. */
        val tappable get() = asked.singleOrNull()?.takeUnless { it.isSeveral }

        /** Every question with its answers, as words he reads and answers by typing. Null: the words before the block hold it all. */
        val words: String? get() = if (asked.singleOrNull()?.let { it.name == null && it.question == null && !it.isSeveral && it.answers.all { a -> a.why == null } } == true) null
            else asked.joinToString("\n\n") { one ->
                (listOfNotNull(one.question) + one.answers.map { a -> "• " + a.answer + a.why?.let { ": $it" }.orEmpty() }).joinToString("\n")
            }
    }

    /** An older question Life closed itself: all of `entry`'s, or the one named; `how` Life knows. */
    data class SettledQuestion(val entry: Int, val name: String? = null, val how: String? = null)

    /** Life's own things, by ref. */
    data class Items(val refs: List<String>) : LifeBlock
    data class Pictures(val refs: List<String>) : LifeBlock
    data class Settings(val keys: List<String>? = null) : LifeBlock

    /** A page of its own; `fallback` says it in words. Optional server SHA-256 `digest` checked before drawing. */
    data class Visual(
        val html: String,
        val fallback: String,
        val title: String?,
        val refs: List<String>,
        val digest: String? = null,
    ) : LifeBlock

    companion object {
        /** Highest answer-block catalog version this app can draw (server `server_enums.json` `LifeBlock.catalog`). */
        const val CATALOG = 8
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
                "files" -> files(body)?.let(::Files)
                "items" -> refs(body)?.ifEmpty { null }?.let(::Items)
                "links" -> links(o)?.let(::Links)
                "pictures" -> refs(body)?.ifEmpty { null }?.let(::Pictures)
                "settings" -> Settings(keys = strings(o["keys"]))
                "place" -> Place(string("name") ?: return null, string("address") ?: return null)
                "question" -> questions(o)?.let(::Question)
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
            strings(o["answers"])?.let { plain -> asked(plain.map { Question.Answer(it) })?.let { return listOf(Question.Asked(it, o.string("recommended"), isPlain = true)) } }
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

        /** Older questions `answer`'s `life:question` blocks settle; the blocks themselves draw nothing for it. */
        fun settledQuestions(answer: String): List<SettledQuestion> {
            if ("\"settles\"" !in answer) return emptyList()
            return AnswerPart.rawBodies("question", answer).flatMap { json ->
                val obj = runCatching { wireJson.parseToJsonElement(json) as? JsonObject }.getOrNull() ?: return@flatMap emptyList()
                (obj["settles"] as? JsonArray).orEmpty().mapNotNull { item ->
                    val s = item as? JsonObject ?: return@mapNotNull null
                    val entry = (s["entry"] as? JsonPrimitive)?.content?.toIntOrNull() ?: return@mapNotNull null
                    SettledQuestion(entry = entry, name = s["name"].words()?.ifEmpty { null }, how = s["how"].words()?.ifEmpty { null })
                }
            }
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

        /** Whole or not at all: an id names a file on this phone, so nothing else is taken for one. */
        private fun files(body: JsonElement): List<ThreadFile>? {
            val items = (body as? JsonArray)?.takeIf { it.size in 1..10 } ?: return null
            return items.mapNotNull { item ->
                val o = item as? JsonObject ?: return@mapNotNull null
                val id = o["file"].words()?.takeIf(ThreadFile.ID::matches) ?: return@mapNotNull null
                val name = o["name"].words()?.ifEmpty { null } ?: return@mapNotNull null
                ThreadFile(id, name, o["type"].words() ?: "application/octet-stream", (o["size"] as? JsonPrimitive)?.content?.toLongOrNull())
            }.takeIf { it.size == items.size }
        }

        private fun links(o: JsonObject): List<Links.Entry>? {
            fun entry(item: JsonObject): Links.Entry? {
                val url = item["url"].words()?.trim()?.takeIf { it.isNotEmpty() && it.length <= 2000 } ?: return null
                val uri = runCatching { java.net.URI(url) }.getOrNull() ?: return null
                val scheme = uri.scheme?.lowercase() ?: return null
                if ((scheme != "https" && scheme != "http") || uri.host.isNullOrBlank()) return null
                fun opt(key: String, max: Int) = item[key].words()?.trim()?.takeIf { it.isNotEmpty() && it.length <= max }
                return Links.Entry(url, opt("title", 120), opt("keyFact", 80), opt("line", 200))
            }
            val list = if ("links" in o) {
                (o["links"] as? JsonArray)?.let { items ->
                    items.mapNotNull { (it as? JsonObject)?.let(::entry) }.takeIf { it.size == items.size }
                } ?: return null
            } else {
                listOfNotNull(entry(o))
            }
            return list.takeIf { it.size in 1..8 }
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
                    is LifeBlock.Files -> block.files.joinToString("\n") { it.name }
                    is LifeBlock.Links -> block.links.joinToString("\n") { l ->
                        val summary = listOfNotNull(l.title, l.keyFact, l.line).filter { it.isNotBlank() }.joinToString(" · ")
                        if (summary.isNotEmpty()) "$summary: ${l.url}" else l.url
                    }
                    else -> null
                }
            }
        }.filter { it.isNotEmpty() }.joinToString("\n\n")

        /** Raw JSON bodies of fenced `life:<wanted>` blocks in `text`, in order. */
        internal fun rawBodies(wanted: String, text: String): List<String> = buildList {
            val lines = text.split("\n")
            var at = 0
            while (at < lines.size) {
                val opening = unquoted(lines[at++]).trimStart(' ', '\t')
                val mark = opening.firstOrNull()
                val ticks = opening.takeWhile { it == mark }.length
                val info = opening.drop(ticks).trim()
                if ((mark != '`' && mark != '~') || ticks < 3 || !info.startsWith("life:")) continue
                val body = mutableListOf<String>()
                var isClosed = false
                while (at < lines.size && !isClosed) {
                    val next = unquoted(lines[at++])
                    val end = next.trim()
                    isClosed = end.length >= ticks && end.all { it == mark }
                    if (!isClosed) body += next
                }
                val kind = info.removePrefix("life:").takeWhile { !it.isWhitespace() }
                if (kind == wanted) add(body.joinToString("\n"))
            }
        }

        private val quoteMarks = Regex("^( *>)+ *")
        private fun unquoted(line: String) = line.replace(quoteMarks, "")
    }
}
