package com.ericedouard.life.blocks

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.blocks.AnswerPart.Block
import com.ericedouard.life.blocks.AnswerPart.Words
import com.ericedouard.life.blocks.LifeBlock.WhichPerson.Person
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.util.Locale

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
            listOf(Words("You owe two."), Block(LifeBlock.Items(listOf("card/a", "card/b"))), Block(LifeBlock.Question(listOf("Tomas", "Nora"), "Nora")), Words("Done.")),
            AnswerPart.of(text),
        )
    }

    @Test fun otherFencesAndLinksStayMarkdown() {
        for (text in listOf("```\nlife:place\n```", "Draft ready: [Kyoto Guide](life:artifact:art_1/rev_1).", "``life:place``")) assertEquals(listOf(Words(text)), AnswerPart.of(text))
    }

    /** Read under the words that link to it: a record. Cards, people and matters have a page, and a web link is the phone's. */
    @Test fun onlyARecordOpensInPlace() {
        for (ref in listOf("obs_0123456789ab", "msg:whatsapp|1", "ep_0123456789ab", "matter_0123456789ab/thread")) assertEquals(ref, recordOf("life:$ref"))
        assertEquals("msg:whatsapp|1", recordOf("life:msg:whatsapp%7C1"))
        for (link in listOf(
            "life:dec_0123456789ab", "life:person:ana", "life:matter_0123456789ab", "life://open?screen=thread", "life://pair?code=1", "https://a.test/obs_0123456789ab",
        )) assertNull(link, recordOf(link))
    }

    @Test fun aFenceInAQuoteIsABlockToo() =
        assertEquals(listOf(Block(LifeBlock.Place("Clinic", "1 Made Up Road"))), AnswerPart.of("> ```life:place\n> {\"name\":\"Clinic\",\"address\":\"1 Made Up Road\"}\n> ```"))

    @Test fun aWhichPersonBlockHoldsItsPeopleOrIsDropped() {
        val ana = Person("Ana Rivera", "Google")
        assertEquals("Ana Rivera (Google)", ana.words)
        assertEquals(
            listOf(Block(LifeBlock.WhichPerson(listOf(ana, Person("Ana Costa", "Phone"))))),
            AnswerPart.of(block("which_person", """{"people":[{"name":"Ana Rivera","line":"Google"},{"name":"Ana Costa","line":"Phone"}]}""")),
        )
        for (body in listOf(
            """{"people":[{"name":"Ana Rivera","line":"Google"}]}""", """{"people":[{"name":"Ana Rivera","line":"Google"},{"name":"Ana Costa"}]}""",
            """{"people":[]}""", """{"people":["Ana Rivera"]}""",
        )) assertEquals(body, emptyList<Any>(), AnswerPart.of(block("which_person", body)))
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

    /** A voice over the network would send his words to its maker. */
    @Test fun aPhraseIsSaidByAVoiceOnThePhoneOnly() {
        fun voice(name: String, locale: Locale, isAway: Boolean = false, quality: Int = 300) = VoiceChoice(name, locale, isAway, quality)
        val uk = voice("uk", Locale.UK)
        val us = voice("us", Locale.US, quality = 500)
        val voices = listOf(voice("th-network", Locale.forLanguageTag("th-TH"), isAway = true), uk, us)
        assertNull(voiceFor("th", voices))
        assertEquals(uk, voiceFor("en-GB", voices))
        assertEquals(us, voiceFor("en", voices))
    }
}
