package com.ericedouard.life.blocks

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.blocks.AnswerPart.Block
import com.ericedouard.life.blocks.AnswerPart.Words
import com.ericedouard.life.ui.confirmChoiceLabel
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/** The iPhone's cases of an answer's blocks (`LifeThreadTests`, `RichVisualWebKitTests`), on the same words. */
class AnswerPartTest {
    private fun block(kind: String, body: String) = "```life:$kind\n$body\n```"

    /** Every kind the server's own fixture holds is read; a kind it adds fails here until this phone knows it. */
    @Test fun everyBlockOfLifesIsRead() {
        val blocks = wireJson.parseToJsonElement(File("../../../fixtures/wire/life/ask_blocks.json").readText()).jsonObject
        for ((name, block) in blocks) {
            val o = block.jsonObject
            assertNotNull(name, LifeBlock.of(o.getValue("kind").jsonPrimitive.content, o.getValue("body").toString()))
        }
    }

    private fun question(vararg answers: String, recommended: String? = null) =
        LifeBlock.Question(listOf(LifeBlock.Question.Asked(answers.map { LifeBlock.Question.Answer(it) }, recommended, isPlain = true)))

    /** A plain question's words stand before it; `questions` carry their own, and every one is shown. */
    @Test fun bothShapesOfAQuestionAreRead() {
        fun read(body: String) = LifeBlock.of("question", body) as LifeBlock.Question?
        val plain = read("""{"answers":["Yes","No","Yes"],"recommended":"Yes"}""")!!
        assertEquals(question("Yes", "No", recommended = "Yes"), plain)
        assertNull(plain.words)
        val two = read(
            """{"questions":[{"name":"Train","question":"Which train?","answers":[{"answer":"08:10","why":"You land early."},{"answer":"10:40"}]},
                {"name":"Seat","question":"Which seats?","answers":[{"answer":"Window"},{"answer":"Aisle"}],"several":true}]}""",
        )!!
        assertNull(two.tappable)
        assertEquals("Which train?\n• 08:10: You land early.\n• 10:40\n\nWhich seats?\n• Window\n• Aisle", two.words)
        val alone = read("""{"questions":[{"answers":[{"answer":"Train","why":"Cheaper."},{"answer":"Plane"}]}]}""")!!
        assertEquals("Cheaper.", alone.tappable?.answers?.first()?.why)
        val several = read("""{"questions":[{"answers":[{"answer":"Guest list"},{"answer":"Cake"},{"answer":"Music"}],"several":true}]}""")!!
        assertNull(several.tappable)
        assertEquals("Guest list, Music", several.asked.single().words(setOf("Music", "Guest list")))
        assertEquals(setOf("Guest list", "Music"), several.asked.single().ticked("Guest list, Music"))
        assertEquals(emptySet<String>(), several.asked.single().ticked("Something else"))
        assertEquals(
            listOf(LifeBlock.SettledQuestion(entry = 4, name = "Day", how = "You told Sam")),
            LifeBlock.settledQuestions(block("question", """{"settles":[{"entry":4,"name":"Day","how":"You told Sam"}]}""")),
        )
        for (body in listOf(
            """{"answers":["Yes"]}""", """{"questions":[]}""", """{"settles":[{"entry":4}]}""",
            """{"questions":[{"answers":[{"answer":"A"},{"answer":"B"}]},{"answers":[{"answer":"C"},{"answer":"D"}]}]}""",
        )) assertNull(body, read(body))
    }

    /** A tap is recorded as the answer to its entry: a second block's would answer the first. */
    @Test fun ofBlocksThatAskTheFirstAloneStands() {
        val dentist = block("question", """{"answers":["Yes","No"]}""")
        val gym = block("question", """{"answers":["Cancel it","Keep it"]}""")
        assertEquals(
            listOf(Words("Move the dentist?"), Block(question("Yes", "No")), Words("Cancel the gym?")),
            AnswerPart.of("Move the dentist?\n$dentist\nCancel the gym?\n$gym"),
        )
        val several = block("question", """{"questions":[{"name":"Train","question":"Which train?","answers":[{"answer":"08:10"},{"answer":"10:40"}]},{"name":"Seat","question":"Which seat?","answers":[{"answer":"Window"},{"answer":"Aisle"}]}]}""")
        assertEquals(listOf(Block(LifeBlock.of("question", several.lines()[1])!!)), AnswerPart.of("$several\n$gym"))
    }

    @Test fun wordsAndBlocksInOrderAndWhatDoesNotReadIsDropped() {
        val text = """
            You owe two.
            ```life:items
            ["life:card/a", "life:card/b"]
            ```
              ~~~life:question extra
              {"answers":["Tomas","Nora"],"recommended":"Nora"}
              ~~~
            ```life:unknown
            {}
            ```
            ```life:place
            {"name":"Clinic"}
            ```
            Done.
        """.trimIndent()
        assertEquals(
            listOf(Words("You owe two."), Block(LifeBlock.Items(listOf("card/a", "card/b"))), Block(question("Tomas", "Nora", recommended = "Nora")), Words("Done.")),
            AnswerPart.of(text),
        )
    }

    @Test fun otherFencesAndLinksStayMarkdown() {
        for (text in listOf("```\nlife:place\n```", "Draft ready: [Kyoto Guide](life:artifact:art_1/rev_1).", "``life:place``")) assertEquals(listOf(Words(text)), AnswerPart.of(text))
    }

    /** Read under the words that link to it: a record. Messages, cards, people and matters have a page, and a web link is the phone's. */
    @Test fun onlyARecordOpensInPlace() {
        for (ref in listOf("obs_0123456789ab", "ep_0123456789ab", "matter_0123456789ab/thread")) assertEquals(ref, recordOf("life:$ref") { com.ericedouard.life.pageOf(it) is com.ericedouard.life.evidence.EvidencePage })
        for (link in listOf(
            "life:msg:whatsapp|1", "life:msg:whatsapp%7C1",
            "life:dec_0123456789ab", "life:person:ana", "life:matter_0123456789ab", "life://open?screen=thread", "life://pair?code=1", "https://a.test/obs_0123456789ab",
        )) assertNull(link, recordOf(link) { com.ericedouard.life.pageOf(it) is com.ericedouard.life.evidence.EvidencePage })
    }

    @Test fun aFenceInAQuoteIsABlockToo() =
        assertEquals(listOf(Block(LifeBlock.Place("Clinic", "1 Made Up Road"))), AnswerPart.of("> ```life:place\n> {\"name\":\"Clinic\",\"address\":\"1 Made Up Road\"}\n> ```"))

    @Test fun retiredPhraseAndWhichPersonBlocksAreDropped() {
        assertEquals(emptyList<Any>(), AnswerPart.of(block("phrase", """{"lang":"th","mine":"Thanks","text":"ขอบคุณ"}""")))
        assertEquals(
            emptyList<Any>(),
            AnswerPart.of(block("which_person", """{"people":[{"name":"Ana Rivera","line":"Google"},{"name":"Ana Costa","line":"Phone"}]}""")),
        )
    }

    @Test fun aFilesBlockReadsWholeOrIsDropped() {
        val id = "file_" + "0a".repeat(32)
        val parts = AnswerPart.of(block("files", """[{"file":"$id","name":"Rent 2026.xlsx","size":8421,"type":"application/test"}]"""))
        assertEquals(listOf(Block(LifeBlock.Files(listOf(com.ericedouard.life.files.ThreadFile(id, "Rent 2026.xlsx", "application/test", 8421))))), parts)
        assertEquals("Rent 2026.xlsx", AnswerPart.plainText(parts))
        for (bad in listOf("""[{"file":"../secret","name":"a"}]""", """[{"file":"$id"}]""", "[]")) {
            assertEquals(bad, emptyList<Any>(), AnswerPart.of(block("files", bad)))
        }
    }

    @Test fun aLinksBlockReadsWebLinksAndDropsUnsafeSchemes() {
        val single = block("links", """{"title":"Release check","keyFact":"PR #42","line":"Summary","url":"https://github.com/example/repo/pull/42"}""")
        val parts = AnswerPart.of(single)
        assertEquals(
            listOf(Block(LifeBlock.Links(listOf(LifeBlock.Links.Entry("https://github.com/example/repo/pull/42", title = "Release check", keyFact = "PR #42", line = "Summary"))))),
            parts,
        )
        assertEquals("Release check · PR #42 · Summary: https://github.com/example/repo/pull/42", AnswerPart.plainText(parts))
        assertEquals("Open in GitHub", LinkHost.openLabel("https://github.com/example/repo/pull/42"))
        assertEquals("Open in T3 Code", LinkHost.openLabel("https://app.t3.codes/thread/demo"))
        assertEquals("Open example.org", LinkHost.openLabel("https://www.example.org/docs"))
        for (bad in listOf("""{"url":"javascript:alert(1)"}""", """{"url":"life:matter_0a1b2c3d4e5f"}""", """{"links":[]}""")) {
            assertEquals(bad, emptyList<Any>(), AnswerPart.of(block("links", bad)))
        }
    }

    @Test fun aVisualIsWholeAndWithinItsSizesOrIsDropped() {
        val good = """{"html":"<div class=\"card\">Hi</div>","fallback":"Hi","title":"Card","refs":["life:matter_aaaaaaaaaaaa"]}"""
        val visual = LifeBlock.Visual("<div class=\"card\">Hi</div>", "Hi", "Card", listOf("matter_aaaaaaaaaaaa"))
        assertEquals(listOf(Words("Intro"), Block(visual), Words("Outro")), AnswerPart.of("Intro\n${block("visual", good)}\nOutro"))
        assertEquals("cut short, it never runs", listOf(Words("Intro")), AnswerPart.of("Intro\n```life:visual\n$good"))
        for (body in listOf(
            """{"html":"${"😀".repeat(16_001)}","fallback":"Too big"}""", """{"html":"<p>ok</p>","fallback":"${"é".repeat(501)}"}""",
            """{"html":"<p>ok</p>"}""", """{"html":"<p>ok</p>","fallback":"Hi","refs":${List(21) { "\"a\"" }}}""", "not json",
        )) assertNull(LifeBlock.of("visual", body))
    }

    /** What Copy takes and a notification says: never a block's JSON. */
    @Test fun plainWordsLeaveTheBlocksOut() {
        val text = "**Two** ways.\n${block("place", """{"name":"Clinic","address":"1 Road"}""")}\n${block("visual", """{"html":"<p>x</p>","fallback":"Coffee *90*"}""")}"
        assertEquals("Two ways.\n\nCoffee 90", AnswerPart.plainText(AnswerPart.of(text)))
        assertEquals("", AnswerPart.plainText(AnswerPart.of(block("question", """{"answers":["Yes","No"]}"""))))
        assertEquals("settling alone draws nothing", emptyList<Any>(), AnswerPart.of(block("question", """{"settles":[{"entry":4,"how":"You told Sam"}]}""")))
    }

    @Test fun confirmChoiceLabelCountsMultiplePicks() {
        assertEquals("Confirm", confirmChoiceLabel(0))
        assertEquals("Confirm", confirmChoiceLabel(1))
        assertEquals("Confirm (2)", confirmChoiceLabel(2))
        assertEquals("Confirm (4)", confirmChoiceLabel(4))
    }
}
