package com.ericedouard.life.cards

import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.boundReviewFiles
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.isProofBlocked
import com.ericedouard.life.answers.requiresProofReview
import com.ericedouard.life.answers.unavailableProofReason
import com.ericedouard.life.answers.whyNotSend
import com.ericedouard.life.messaging.ChatPageDraft
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.messaging.ListedNetwork
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.files.readDraftFileBytes
import com.ericedouard.life.files.readFileBytes
import com.ericedouard.life.files.readReviewFileBytes
import com.ericedouard.life.files.sha256Matches
import com.ericedouard.life.messaging.whyNotSend
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Pure JVM tests for Amendment Order A-K3 (#5466, #5410, #5462, #5431):
 * RequestMediaGallery layout/dedup/overflow, unavailableProofReason, requiresProofReview gating & unblocking,
 * failed file load blocking + retry, ChatPageDraft.whyNotSend without stub, FilesAPI SHA-256 integrity,
 * and DraftBlock file chip deduplication.
 */
class RequestReviewFilesAndGalleryTest {
    private val sha1 = "1".repeat(64)
    private val sha2 = "2".repeat(64)
    private val sha3 = "3".repeat(64)
    private val waOk = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready"))

    private fun draftFile(name: String, mime: String? = "image/jpeg", size: Long = 1024L): Draft.File =
        Draft.File(name = name, size = size, mime = mime)

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    // --- 1. RequestMediaGallery: draftPhotos ---

    @Test fun draftPhotosHandleZeroOneTwoTwelveAndThirteenWithOriginalIndices() {
        val card = "dec_000000000001"

        val zero = RequestMediaGallery.draftPhotos(
            card = card,
            files = listOf(draftFile("invoice.pdf", "application/pdf"), draftFile("clip.mp4", "video/mp4")),
        )
        assertTrue(zero.isEmpty)
        assertEquals(RequestMediaGallery.Presentation.Empty, zero.presentation)
        assertNull(zero.pagerSelection(0))

        val one = RequestMediaGallery.draftPhotos(
            card = card,
            files = listOf(draftFile("doc.pdf", "application/pdf"), draftFile("hero.jpg")),
        )
        assertEquals(1, one.items.size)
        assertEquals("$card/1", one.items[0].source.thumbnailCacheKey)
        assertEquals(RequestMediaItem.Source.DraftFile(card, 1), one.items[0].source)
        assertEquals(RequestMediaGallery.Presentation.Cover(one.items[0]), one.presentation)

        val two = RequestMediaGallery.draftPhotos(
            card = card,
            files = listOf(
                draftFile("spec.pdf", "application/pdf"),
                draftFile("first.png", "image/png"),
                draftFile("clip.mov", "video/quicktime"),
                draftFile("second.heic", "image/heic"),
            ),
        )
        assertEquals(
            listOf(RequestMediaItem.Source.DraftFile(card, 1), RequestMediaItem.Source.DraftFile(card, 3)),
            two.items.map { it.source },
        )
        val twoGrid = two.presentation as RequestMediaGallery.Presentation.Grid
        assertEquals(2, twoGrid.visible.size)
        assertEquals(0, twoGrid.overflowCount)
        assertNull(RequestMediaGallery.overflowBadge(twoGrid.overflowCount))

        val twelve = RequestMediaGallery.draftPhotos(card, (0 until 12).map { draftFile("photo-$it.jpg") })
        val twelveGrid = twelve.presentation as RequestMediaGallery.Presentation.Grid
        assertEquals(12, twelveGrid.visible.size)
        assertEquals(0, twelveGrid.overflowCount)
        assertNull(RequestMediaGallery.overflowBadge(twelveGrid.overflowCount))

        val thirteenFiles = listOf(draftFile("cover.pdf", "application/pdf")) + (0 until 13).map { draftFile("shot-$it.jpg") }
        val thirteen = RequestMediaGallery.draftPhotos(card, thirteenFiles)
        assertEquals(13, thirteen.items.size)
        val thirteenGrid = thirteen.presentation as RequestMediaGallery.Presentation.Grid
        assertEquals(12, thirteenGrid.visible.size)
        assertEquals(1, thirteenGrid.overflowCount)
        assertEquals("+1", RequestMediaGallery.overflowBadge(thirteenGrid.overflowCount))

        val selection = thirteen.pagerSelection(11)!!
        assertEquals(13, selection.first.size)
        assertEquals(11, selection.second)
        assertEquals(RequestMediaItem.Source.DraftFile(card, 12), selection.first[11].source)
        assertEquals(RequestMediaItem.Source.DraftFile(card, 13), selection.first[12].source)
    }

    // --- 2. RequestMediaGallery: contextPictures dedup ---

    @Test fun contextPicturesDeduplicateAndIgnoreNonMadePictures() {
        val card = "dec_000000000002"
        val id1 = "file_" + "a".repeat(64)
        val id2 = "file_" + "b".repeat(64)
        val links = listOf(
            RequestForOwner.LifeLink("person:ana", RequestForOwner.LifeLink.Kind.PERSON),
            RequestForOwner.LifeLink("file:whatsapp:123@g.us/M1", RequestForOwner.LifeLink.Kind.FILE),
            RequestForOwner.LifeLink("file:$id1#800x600", RequestForOwner.LifeLink.Kind.FILE),
            RequestForOwner.LifeLink("file:$id1", RequestForOwner.LifeLink.Kind.FILE),
            RequestForOwner.LifeLink("life:file:$id2", RequestForOwner.LifeLink.Kind.FILE),
        )
        val gallery = RequestMediaGallery.contextPictures(card, links)
        assertEquals(
            listOf(RequestMediaItem.Source.RequestFile(card, id1), RequestMediaItem.Source.RequestFile(card, id2)),
            gallery.items.map { it.source },
        )
        assertTrue(gallery.items.all { it.source.thumbnailCacheKey == null })
        assertEquals(800 to 600, ThreadFile.pictureSize("file:$id1#800x600"))
        assertNull(ThreadFile.madePicture("file:whatsapp:123@g.us/M1"))
    }

    // --- 3. Accessibility labels ---

    @Test fun accessibilityLabelsDistinguishLoadingLoadedFailedAndOverflow() {
        val item = RequestMediaItem(
            id = "card:dec_3/11",
            name = "Menu.jpg",
            source = RequestMediaItem.Source.DraftFile("dec_3", 11),
        )
        assertEquals("Menu.jpg, loading", RequestMediaGallery.tileAccessibilityLabel(item, 0, 1, 0, false, RequestMediaLoadState.LOADING))
        assertEquals("Couldn’t load Menu.jpg", RequestMediaGallery.tileAccessibilityLabel(item, 0, 1, 0, false, RequestMediaLoadState.FAILED))
        assertEquals("Menu.jpg, photo 12 of 13, plus 1 more", RequestMediaGallery.tileAccessibilityLabel(item, 11, 13, 1, true, RequestMediaLoadState.LOADED))
        assertEquals("Couldn’t load Menu.jpg, photo 12 of 13, plus 1 more", RequestMediaGallery.tileAccessibilityLabel(item, 11, 13, 1, true, RequestMediaLoadState.FAILED))
    }

    // --- 4. Review files order, PDF/photo split, unavailableProofReason ---

    @Test fun reviewFilesLeadWithChangedPreserveIndicesAndEnforceUnavailableProofReason() {
        val cardId = "dec_000000000009"
        val json = """
            {
              "ref": "$cardId",
              "cardVersion": "0123456789abcdef",
              "group": "agent question",
              "title": "Revised flyer and terms",
              "question": "Approve print?",
              "asker": "agent_service",
              "options": [
                {"id": "opt_a", "label": "Terracotta", "requiresProofReview": true},
                {"id": "opt_b", "label": "Deep navy", "takes": "note", "requiresProofReview": true},
                {"id": "drop", "label": "Drop", "icon": "drop", "plainNo": true, "requiresProofReview": false}
              ],
              "reviewFiles": [
                {"index": 0, "id": "file_$sha1", "name": "front-v1.png", "mime": "image/png", "size": 100, "sha256": "$sha1", "label": "Front unchanged", "changed": false, "available": true},
                {"index": 1, "id": "file_$sha2", "name": "back-v2.png", "mime": "image/png", "size": 200, "sha256": "$sha2", "label": "Back v2", "changed": true, "optionId": "opt_a", "available": false},
                {"index": 2, "id": "file_$sha3", "name": "terms-v2.pdf", "mime": "application/pdf", "size": 300, "sha256": "$sha3", "label": "Page 3 revised", "changed": true, "optionId": "opt_b", "available": true}
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
        """.trimIndent()
        val card = LifeAPI.json.decodeFromString<RequestForOwner>(json)
        val all = RequestMediaGallery.reviewFiles(card.ref, card.reviewFiles)
        assertEquals(listOf("back-v2.png", "terms-v2.pdf", "front-v1.png"), all.items.map { it.name })
        assertEquals(
            listOf(
                RequestMediaItem.Source.ReviewFile(cardId, 1, sha2, "image/png"),
                RequestMediaItem.Source.ReviewFile(cardId, 2, sha3, "application/pdf"),
                RequestMediaItem.Source.ReviewFile(cardId, 0, sha1, "image/png"),
            ),
            all.items.map { it.source },
        )
        assertTrue(all.items.all { it.source.thumbnailCacheKey == null })
        assertEquals(listOf("back-v2.png", "front-v1.png"), RequestMediaGallery.reviewPhotos(card.ref, card.reviewFiles).items.map { it.name })
        assertEquals(listOf("terms-v2.pdf"), RequestMediaGallery.reviewDocuments(card.ref, card.reviewFiles).map { it.name })

        // Proof guards
        assertEquals("Proof unavailable: back-v2.png. Retry loading it or ask for a revised file.", card.unavailableProofReason("opt_a"))
        assertNull(card.unavailableProofReason("opt_b"))
        assertNull(card.unavailableProofReason("drop"))
        assertNotNull(card.unavailableProofReason("opt_b", failedFileIDs = setOf("file_$sha1")))
        assertNull(card.unavailableProofReason("drop", failedFileIDs = setOf("file_$sha1")))
        assertNotNull(card.unavailableProofReason(listOf("opt_b", "opt_a")))
        assertNull(card.unavailableProofReason(listOf("opt_b")))
        assertNotNull(card.unavailableProofReason(listOf("opt_b"), failedFileIDs = setOf("file_$sha1")))
        assertNull(card.unavailableProofReason(listOf("drop"), failedFileIDs = setOf("file_$sha1")))
    }

    // --- 5. Proof-review gating, failure blocking, retry & unblocking ---

    @Test fun requiresProofReviewGatesUntilLoadedAndUnblocksAfterRetry() {
        val card = LifeAPI.json.decodeFromString<RequestForOwner>(
            """
            {
              "ref": "dec_proof_1",
              "cardVersion": "v1",
              "group": "your move",
              "title": "Send flyer",
              "question": "Send?",
              "asker": "agent",
              "draft": {"channel":"whatsapp","to":"Sam","text":"Here is the flyer"},
              "options": [
                {"id": "send", "label": "Send", "outgoing": true, "requiresProofReview": true},
                {"id": "later", "label": "Later", "icon": "later", "role": "later", "requiresProofReview": false},
                {"id": "decline", "label": "Decline", "icon": "drop", "plainNo": true, "role": "decline", "requiresProofReview": false},
                {"id": "discard", "label": "Discard", "role": "discard", "requiresProofReview": false},
                {"id": "pc", "label": "Show", "showsComputer": true, "requiresProofReview": false}
              ],
              "reviewFiles": [
                {"index": 0, "id": "file_$sha1", "name": "front.png", "mime": "image/png", "size": 100, "sha256": "$sha1", "available": true},
                {"index": 1, "id": "file_$sha2", "name": "terms.pdf", "mime": "application/pdf", "size": 200, "sha256": "$sha2", "available": true}
              ],
              "clips": [],
              "likelyPeople": [],
              "links": []
            }
            """.trimIndent(),
        )
        val sendOpt = card.options.first { it.id == "send" }
        assertEquals(2, card.boundReviewFiles(sendOpt).size)
        assertTrue(card.requiresProofReview(sendOpt))
        assertFalse(card.requiresProofReview("later"))
        assertFalse(card.requiresProofReview("decline"))
        assertFalse(card.requiresProofReview("discard"))
        assertFalse(card.requiresProofReview("pc"))

        // Unverified (null) fails closed.
        assertTrue(card.isProofBlocked(sendOpt, failedReviewFileIDs = emptySet(), loadedReviewFileIDs = null))
        assertFalse(card.canSend(DRAWN_DRAFT_FIELDS))
        assertEquals("Loading attached files…", card.whyNotSend(DRAWN_DRAFT_FIELDS))

        // Partial load stays blocked.
        assertTrue(card.isProofBlocked(sendOpt, failedReviewFileIDs = emptySet(), loadedReviewFileIDs = setOf("file_$sha1")))
        assertEquals("Loading attached files…", card.whyNotSend(DRAWN_DRAFT_FIELDS, emptySet(), setOf("file_$sha1")))

        // Failed file load stays blocked with exact proof-unavailable message.
        val failed = setOf("file_$sha2")
        assertTrue(card.isProofBlocked(sendOpt, failedReviewFileIDs = failed, loadedReviewFileIDs = setOf("file_$sha1")))
        assertEquals(
            "Proof unavailable: terms.pdf. Retry loading it or ask for a revised file.",
            card.whyNotSend(DRAWN_DRAFT_FIELDS, failed, setOf("file_$sha1")),
        )

        // After retry loads both intact, send unblocks completely.
        val loadedAll = setOf("file_$sha1", "file_$sha2")
        assertFalse(card.isProofBlocked(sendOpt, failedReviewFileIDs = emptySet(), loadedReviewFileIDs = loadedAll))
        assertTrue(card.canSend(DRAWN_DRAFT_FIELDS, emptySet(), loadedAll))
        assertNull(card.whyNotSend(DRAWN_DRAFT_FIELDS, emptySet(), loadedAll))
        assertEquals(listOf("send", "later", "decline", "discard"), card.oneTapOptions(emptySet(), loadedAll).map { it.id })

        // Missing mark on a card with reviewFiles (older computer) fails closed and counts as needing proof.
        val unmarked = card.copy(options = card.options.map { it.copy(requiresProofReview = null) })
        assertTrue(unmarked.requiresProofReview("send"))
        assertTrue(unmarked.requiresProofReview("later"))
        assertTrue(unmarked.requiresProofReview("decline"))
        assertTrue(unmarked.requiresProofReview("discard"))
        assertTrue(unmarked.requiresProofReview("pc"))
    }

    // --- 6. ChatPageDraft.whyNotSend removes hardcoded reviewFiles stub ---

    @Test fun chatPageDraftWhyNotSendUsesProofReasonInsteadOfIphoneStub() {
        val draft = ChatPageDraft(
            requestForOwner = "dec_chat_proof",
            cardVersion = "v1",
            draft = Draft(to = "Sam", channel = "whatsapp", text = "Hi", fields = setOf("to", "channel", "text")),
            options = listOf(RequestForOwner.Option(id = "send", label = "Send", outgoing = true)),
            reviewFiles = listOf(
                RequestForOwner.ReviewFile(index = 0, id = "file_$sha1", name = "proof.png", mime = "image/png", size = 64, sha256 = sha1, available = true),
            ),
        )
        assertEquals("Loading attached files…", draft.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        assertEquals(
            "Proof unavailable: proof.png. Retry loading it or ask for a revised file.",
            draft.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk, failedReviewFileIDs = setOf("file_$sha1"), loadedReviewFileIDs = emptySet()),
        )
        assertNull(
            draft.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk, failedReviewFileIDs = emptySet(), loadedReviewFileIDs = setOf("file_$sha1")),
        )
    }

    // --- 7. FilesAPI validation & SHA-256 verification ---

    @Test fun filesApiValidatesPathsAndVerifiesReviewFileSha256() = runBlocking {
        val goodBytes = "verified-proof-bytes".toByteArray()
        val goodSha = sha256Hex(goodBytes)
        val tamperedBytes = "tampered-proof-bytes".toByteArray()

        assertTrue(ThreadFile.isSafeCardRef("dec_0123456789ab"))
        assertFalse(ThreadFile.isSafeCardRef("../etc"))
        assertFalse(ThreadFile.isSafeCardRef("a/b"))
        assertTrue(ThreadFile.isSha256Hex(goodSha))
        assertFalse(ThreadFile.isSha256Hex("not-a-sha"))
        assertTrue(sha256Matches(goodBytes, goodSha.uppercase()))
        assertFalse(sha256Matches(tamperedBytes, goodSha))

        val life = FakeLife()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val fileId = "file_$goodSha"
        server.createContext("/") { ex ->
            val path = ex.requestURI.path
            val body = when (path) {
                "/files/$fileId" -> goodBytes
                "/files/dec_1/0" -> goodBytes
                "/files/dec_1/review/0" -> goodBytes
                "/files/dec_1/review/1" -> tamperedBytes
                else -> {
                    ex.sendResponseHeaders(404, 0)
                    ex.responseBody.close()
                    return@createContext
                }
            }
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val base = "http://127.0.0.1:${server.address.port}"
            val paired = life.pair()
            val pairing = paired.copy(endpoint = paired.endpoint.copy(origin = base))
            val store = FakeLife.Memory(pairing)
            val api = LifeAPI(MCPClient(store), pairing.pairingId)

            assertArrayEquals(goodBytes, api.readFileBytes(fileId))
            assertArrayEquals(goodBytes, api.readDraftFileBytes("dec_1", 0))
            assertArrayEquals(goodBytes, api.readReviewFileBytes("dec_1", 0, goodSha))

            try {
                api.readReviewFileBytes("dec_1", 1, goodSha)
                fail("expected SHA-256 mismatch failure")
            } catch (_: LifeError.Failed) {
                // expected
            }

            try {
                api.readReviewFileBytes("../bad", 0, goodSha)
                fail("expected unsafe card ref rejection")
            } catch (_: LifeError.Failed) {
                // expected
            }
        } finally {
            server.stop(0)
            life.close()
        }
    }

    // --- 8. DraftBlock file chip dedup (#5431) ---

    @Test fun draftBlockUsesSingleSharedFileChipHelper() {
        val src = File("src/main/kotlin/com/ericedouard/life/cards/DraftBlock.kt").readText()
        assertTrue("expected DraftFileChip helper", src.contains("fun DraftFileChip("))
        assertFalse("old FileLine helper should be removed", src.contains("fun FileLine("))
        assertTrue("expected >= 4 call sites reusing DraftFileChip", src.split("DraftFileChip(").size - 1 >= 5)
    }
}
