package com.ericedouard.life.sealedpage

import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.EvidenceItem
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.connector.ThreadFile
import com.ericedouard.life.connector.evidenceItem
import com.ericedouard.life.evidence.EvidenceReads
import com.ericedouard.life.keptFileIds
import com.ericedouard.life.matters.activeVisual
import com.ericedouard.life.matters.featuredSources
import com.ericedouard.life.matters.remainingSources
import com.ericedouard.life.pageOf
import com.ericedouard.life.thread.ThreadEntry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/**
 * Pure JVM tests for T4 wiring across A086 (made pictures), A094 (visual digest + evidence visual unfold),
 * A099 (`pageOf` artifact routing), and A177 (matter visual briefing + Sources + Details).
 */
class SealedWiringTest {
    @Test fun matterDecodesVisualSuppressesWhenClosedAndSplitsFeaturedSources() {
        val openJson = """
            {
              "id": "matter_aaaaaaaaaaaa",
              "name": "Bloom Phase 1",
              "status": "moving",
              "lifecycle": "open",
              "control": "life",
              "steps": [],
              "agents": [],
              "requestsForOwner": [],
              "sources": [
                {"at": "2026-12-20T10:00:00Z", "ref": "msg:wa|old", "channel": "whatsapp", "quote": "Older quote"},
                {"at": "2026-12-22T10:00:00Z", "ref": "msg:wa|noquote", "channel": "whatsapp"},
                {"at": "2026-12-23T10:00:00Z", "ref": "msg:wa|newest", "channel": "whatsapp", "quote": "Newest quote"},
                {"at": "2026-12-21T10:00:00Z", "ref": "msg:wa|mid", "channel": "whatsapp", "quote": "Middle quote"}
              ],
              "visual": {
                "html": "<div class='card'>0 errors</div>",
                "fallback": "0 errors",
                "refs": ["life:msg:whatsapp|ok"]
              }
            }
        """.trimIndent()
        val openMatter = LifeAPI.json.decodeFromString<Matter>(openJson)
        assertEquals("<div class='card'>0 errors</div>", openMatter.activeVisual?.html)
        assertEquals(listOf("msg:whatsapp|ok"), openMatter.activeVisual?.refs)
        // Top 2 quoted sources sorted newest-first; remaining excludes them.
        assertEquals(listOf("msg:wa|newest", "msg:wa|mid"), openMatter.featuredSources.map { it.ref })
        assertEquals(listOf("msg:wa|old", "msg:wa|noquote"), openMatter.remainingSources.map { it.ref })

        // Closed matter suppresses activeVisual and keeps all sources in normal Evidence section.
        val closedMatter = LifeAPI.json.decodeFromString<Matter>(openJson.replace(""""lifecycle": "open"""", """"lifecycle": "closed""""))
        assertEquals("<div class='card'>0 errors</div>", closedMatter.visual?.html)
        assertNull(closedMatter.activeVisual)
        assertTrue(closedMatter.featuredSources.isEmpty())
        assertEquals(4, closedMatter.remainingSources.size)

        // Malformed visual decodes lossily as null without failing the Matter decode.
        val badVisual = LifeAPI.json.decodeFromString<Matter>(
            openJson.replace(Regex(""""visual": \{[\s\S]*\}"""), """"visual": 123"""),
        )
        assertNull(badVisual.visual)
        assertNull(badVisual.activeVisual)
    }

    @Test fun evidenceDecodesVisualRefOnlyForVisualRefsAndSuppressesStaleOnFailure() = FakeLife().use { life ->
        val validJson =
            """{"kind":"visual","visual":{"html":"<div class='card'>€32</div>","fallback":"€32 spent","refs":["life:matter_aaaaaaaaaaaa"]}}"""
        val decoded = evidenceItem(validJson, "visual:42")
        assertTrue(decoded is EvidenceItem.Visual)
        assertEquals("€32 spent", (decoded as EvidenceItem.Visual).visual.fallback)

        // Non-visual ref must never decode as a visual even if JSON carries a visual envelope.
        assertTrue(evidenceItem(validJson, "msg:whatsapp|1") !is EvidenceItem.Visual)
        assertTrue(evidenceItem("(visual not found)", "visual:42") is EvidenceItem.Words)

        val store = FakeLife.Memory(life.pair())
        val client = MCPClient(store)
        val reads = EvidenceReads { store.held?.let { LifeAPI(client, it.pairingId) } }
        runBlocking {
            life.answer = { validJson }
            assertNull(reads.read("visual:42"))
            assertEquals("€32 spent", reads.visuals["visual:42"]?.fallback)

            // Refresh failure must suppress stale cached visual (never linger after deletion/failure).
            life.mcp = { ex, _ -> ex.answer(502) }
            assertTrue(reads.read("visual:42") != null)
            assertNull(reads.visuals["visual:42"])
        }
    }

    @Test fun madePictureParsesFileRefAndDimensionsAndRejectsOthers() {
        val hex64 = "a".repeat(64)
        val withSize = "life:file:file_$hex64#1536x1024"
        val file = ThreadFile.madePicture(withSize)
        assertEquals(ThreadFile("file_$hex64", "picture", "image/*"), file)
        assertEquals(1536 to 1024, ThreadFile.pictureSize(withSize))

        val bare = "file:file_$hex64"
        assertEquals(ThreadFile("file_$hex64", "picture", "image/*"), ThreadFile.madePicture(bare))
        assertNull(ThreadFile.pictureSize(bare))

        for (other in listOf(
            "person:ana",
            "file:file_short",
            "file:file_${"G".repeat(64)}",
            "life:matter_aaaaaaaaaaaa",
        )) {
            assertNull(other, ThreadFile.madePicture(other))
        }
        assertNull(ThreadFile.pictureSize("file:file_$hex64#0x100"))
        assertNull(ThreadFile.pictureSize("file:file_$hex64#100x0"))
    }

    @Test fun visualBlockParsesOptionalServerDigestFailsClosedOnBlankAndPageOfRoutesArtifacts() {
        val digest = SealedDigest.sha256Hex("<p>hi</p>")
        val visual = LifeBlock.of(
            "visual",
            """{"html":"<p>hi</p>","fallback":"hi","digest":"$digest"}""",
        ) as LifeBlock.Visual
        assertEquals(digest, visual.digest)
        assertTrue(SealedDigest.verifyVisual(visual.html, visual.digest))

        // Explicit blank or non-string digest MUST fail closed (never collapse to null).
        for (badDigestJson in listOf("""{"html":"<p>hi</p>","fallback":"hi","digest":""}""", """{"html":"<p>hi</p>","fallback":"hi","digest":"   "}""", """{"html":"<p>hi</p>","fallback":"hi","digest":123}""")) {
            val badBlock = LifeBlock.of("visual", badDigestJson) as LifeBlock.Visual
            assertEquals("", badBlock.digest)
            assertFalse("Explicit bad digest must fail closed: $badDigestJson", SealedDigest.verifyVisual(badBlock.html, badBlock.digest))
        }
        val matterWithBlankDigest = LifeAPI.json.decodeFromString<Matter>(
            """
            {
              "id": "matter_aaaaaaaaaaaa", "name": "M", "status": "moving", "lifecycle": "open", "control": "life",
              "steps": [], "agents": [], "requestsForOwner": [], "sources": [],
              "visual": {"html": "<p>hi</p>", "fallback": "hi", "digest": ""}
            }
            """.trimIndent(),
        )
        assertEquals("", matterWithBlankDigest.visual?.digest)
        assertFalse(SealedDigest.verifyVisual(matterWithBlankDigest.visual!!.html, matterWithBlankDigest.visual!!.digest))

        val page = pageOf("artifact:art_0123456789abcdef/rev_fedcba9876543210")
        assertEquals(
            ArtifactPreviewPage(ArtifactRef("art_0123456789abcdef", "rev_fedcba9876543210")),
            page,
        )
    }

    @Test fun keptFileIdsIncludesBothSentFilesAndMadePicturesFromAnswerBlocks() {
        val hex64 = "b".repeat(64)
        val entry = ThreadEntry(
            id = "e1",
            at = Instant.EPOCH,
            phase = ThreadEntry.Phase.Answered,
            files = listOf(ThreadFile("sent_1", "photo.jpg", "image/jpeg")),
            answer = "Here it is:\n```life:pictures\n[\"life:file:file_$hex64#800x600\",\"person:ana\"]\n```",
        )
        assertEquals(setOf("sent_1", "file_$hex64"), keptFileIds(listOf(entry)))
    }
}
