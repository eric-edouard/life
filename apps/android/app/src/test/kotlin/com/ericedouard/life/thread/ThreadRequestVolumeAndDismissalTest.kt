package com.ericedouard.life.thread

import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.Need
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.wireJson
import java.nio.file.Files
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for A-T0a: inline decisions, volume-aware grouping, and pairing-scoped quiet dismissal. */
class ThreadRequestVolumeAndDismissalTest {
    private fun choiceCard(
        ref: String = "ask:birch-1",
        version: String = "v1",
        title: String = "Confirm Oakridge booking",
        question: String = "Should we keep Friday at 10:00?",
        context: String? = "Birch asked whether the room still works.",
        matter: RequestForOwner.MatterRef? = null,
        agent: String? = null,
        deadline: Instant? = null,
        options: List<Option> = listOf(
            Option(id = "yes", label = "Keep Friday"),
            Option(id = "no", label = "Move it"),
        ),
        reviewFiles: List<RequestForOwner.ReviewFile> = emptyList(),
        needs: List<Need> = emptyList(),
        lifeLinks: List<RequestForOwner.LifeLink> = emptyList(),
        group: RequestForOwnerGroup = RequestForOwnerGroup.AGENT_QUESTION,
        replacedBy: String? = null,
        edits: List<String> = emptyList(),
        recommended: String? = null,
        pushId: String? = null,
    ) = RequestForOwner(
        ref = ref,
        cardVersion = version,
        pushId = pushId,
        group = group,
        title = title,
        question = question,
        asker = "life",
        agent = agent,
        deadline = deadline,
        context = context,
        matter = matter,
        options = options,
        clips = emptyList(),
        likelyPeople = emptyList(),
        links = emptyList(),
        reviewFiles = reviewFiles,
        needs = needs,
        lifeLinks = lifeLinks,
        replacedBy = replacedBy,
        edits = edits,
        recommended = recommended,
    )

    private fun draftCard(
        ref: String = "ask:draft-cedar",
        version: String = "v1",
        to: String = "Cedar",
        text: String = "Sounds good, see you Friday at 10:00.",
        sendBlocked: String? = null,
        confirm: List<RequestForOwner> = emptyList(),
        options: List<Option> = listOf(
            Option(id = "send", label = "Send", outgoing = true, role = Option.Role.SEND),
            Option(id = "discard", label = "Discard", discards = true, role = Option.Role.DISCARD),
        ),
    ) = RequestForOwner(
        ref = ref,
        cardVersion = version,
        group = RequestForOwnerGroup.YOUR_MOVE,
        title = "Reply to Cedar",
        question = "Send this message?",
        asker = "life",
        head = RequestForOwner.Head(network = "WhatsApp", name = to),
        draft = Draft(to = to, channel = "whatsapp", text = text, sendBlocked = sendBlocked),
        confirm = confirm,
        options = options,
        clips = emptyList(),
        likelyPeople = emptyList(),
        links = emptyList(),
    )

    private fun askItem(
        card: RequestForOwner,
        state: RequestThreadItem.State = RequestThreadItem.State.NEEDS_YOU,
        isOpen: Boolean = true,
        at: Instant = Instant.parse("2026-12-25T09:00:00Z"),
    ) = RequestThreadItem(ref = card.ref, at = at, state = state, isOpen = isOpen, card = card.takeIf { isOpen })

    @Test fun inlineEligibilityKeepsProofSignInClosedAndVoiceAsRow() {
        val safeChoice = askItem(choiceCard())
        val choicePres = ThreadRequestPresentation.evaluate(safeChoice, safeChoice.ref)
        assertTrue(choicePres is ThreadRequestPresentation.InlineAction)
        assertEquals(ThreadRequestPresentation.Verb.CHOOSE, ThreadRequestPresentation.verb(safeChoice, choicePres))

        val safeDraft = askItem(draftCard())
        val draftPres = ThreadRequestPresentation.evaluate(safeDraft, safeDraft.ref)
        assertTrue(draftPres is ThreadRequestPresentation.InlineDraft)
        assertEquals(ThreadRequestPresentation.Verb.REVIEW, ThreadRequestPresentation.verb(safeDraft, draftPres))

        // Draft with an extra non-outgoing option stays inline (quiet word beside Later instead of demoting to a bare link).
        val draftWithExtra = askItem(
            draftCard().copy(
                options = listOf(
                    Option(id = "send", label = "Send", outgoing = true),
                    Option(id = "alt", label = "Offer Sunday instead"),
                    Option(id = "discard", label = "Discard", role = Option.Role.DISCARD),
                ),
            ),
        )
        assertTrue(ThreadRequestPresentation.evaluate(draftWithExtra, draftWithExtra.ref) is ThreadRequestPresentation.InlineDraft)

        // Solo open request marks isSoloOpen = true for primary cream verb pill.
        val soloPlan = ThreadRequestVolume.plan(listOf(ThreadRequestVolume.Item(safeDraft, draftPres)))
        assertTrue(soloPlan.single().isSoloOpen)

        val longDraft = askItem(draftCard(text = "a".repeat(ThreadRequestPresentation.MAX_IMMEDIATE_CHARACTERS + 20)))
        val longPres = ThreadRequestPresentation.evaluate(longDraft, longDraft.ref) as ThreadRequestPresentation.InlineDraft
        assertTrue(longPres.needsExpansionBeforeApproval)

        // The collapsed preview is a few plain lines: Markdown's marks never show in it.
        val marked = askItem(choiceCard(context = "**Changed:** see [the *new* plan](life:matter_1).\n\n*Mail, 7 Dec*\n\n" + "Birch note. ".repeat(40)))
        val markedPres = ThreadRequestPresentation.evaluate(marked, marked.ref) as ThreadRequestPresentation.InlineAction
        assertTrue(markedPres.collapsedPreview.startsWith("Changed: see the new plan. Mail, 7 Dec Birch note."))

        // Proof-bound review file stays on row.
        val proofCard = askItem(choiceCard(reviewFiles = listOf(RequestForOwner.ReviewFile(index = 0, id = "rf1", name = "invoice.pdf", mime = "application/pdf"))))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(proofCard, proofCard.ref))

        // Sign-in stays on row.
        val signInCard = askItem(choiceCard(needs = listOf(Need(kind = Need.Kind.SIGNIN, line = "Sign in", url = "https://example.com"))))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(signInCard, signInCard.ref))

        // Voice/people naming stays on row.
        val voiceCard = askItem(choiceCard(group = RequestForOwnerGroup.VOICE))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(voiceCard, voiceCard.ref))

        // Peer Link outgoing approval card (no draft) stays on row and uses Review verb instead of Check.
        val peerLinkCard = askItem(
            choiceCard(
                ref = "ask:peer-link",
                options = listOf(
                    Option(id = "send", label = "Send answer", outgoing = true),
                    Option(id = "decline", label = "Don’t share", role = Option.Role.DECLINE),
                ),
            ),
        )
        val peerLinkPres = ThreadRequestPresentation.evaluate(peerLinkCard, peerLinkCard.ref)
        assertEquals(ThreadRequestPresentation.Row, peerLinkPres)
        assertEquals(ThreadRequestPresentation.Verb.REVIEW, ThreadRequestPresentation.verb(peerLinkCard, peerLinkPres))

        // Closed/queued/discarded/sendBlocked/guessed-recipient stay on row.
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(askItem(choiceCard(), isOpen = false, state = RequestThreadItem.State.SETTLED), "ask:birch-1"))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(safeChoice, safeChoice.ref, isQueued = true))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(safeChoice, safeChoice.ref, isDiscarded = true))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(askItem(draftCard(sendBlocked = "Needs review")), "ask:draft-cedar"))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(askItem(draftCard(confirm = listOf(choiceCard(ref = "confirm:1")))), "ask:draft-cedar"))
    }

    @Test fun volumePlannerPrioritizesUrgencyRespectsBudgetAndHidesAgentIds() {
        val matter = RequestForOwner.MatterRef(id = "mat:oakridge", name = "Oakridge Trip", important = true)
        val plain = askItem(choiceCard(ref = "ask:1", title = "Plain question"))
        val important = askItem(choiceCard(ref = "ask:2", title = "Important matter", matter = matter))
        val deadline = askItem(choiceCard(ref = "ask:3", title = "Urgent deadline", deadline = Instant.parse("2026-12-25T10:00:00Z")))
        val items = listOf(plain, important, deadline).map {
            ThreadRequestVolume.Item(it, ThreadRequestPresentation.evaluate(it, it.ref))
        }

        // Tight viewport opens only the highest-urgency request (deadline) and folds the rest while preserving order.
        val tight = ThreadRequestVolume.plan(
            items = items,
            isIndependentRun = true,
            space = ThreadRequestSpace(availableHeight = 320.0, columnWidth = 340.0),
        )
        assertEquals(listOf("ask:1", "ask:2", "ask:3"), tight.map { it.ref })
        assertEquals(ThreadRequestVolume.Mode.Compact, tight[0].mode)
        assertEquals(ThreadRequestVolume.Mode.Compact, tight[1].mode)
        assertTrue(tight[2].mode is ThreadRequestVolume.Mode.Expanded)
        assertTrue(tight[0].header is ThreadRequestVolume.Header.SharedLead)
        assertEquals(ThreadRequestVolume.Header.Omitted, tight[1].header)
        assertEquals(ThreadRequestVolume.Header.Omitted, tight[2].header)

        // Shared Matter label surfaces; shared internal agent ID never surfaces.
        val matterA = askItem(choiceCard(ref = "ask:m1", matter = matter))
        val matterB = askItem(choiceCard(ref = "ask:m2", matter = matter))
        assertEquals("Oakridge Trip", ThreadRequestVolume.sharedRelationshipLabel(listOf(matterA, matterB)))

        val agentA = askItem(choiceCard(ref = "ask:a1", agent = "internal-worker-42"))
        val agentB = askItem(choiceCard(ref = "ask:a2", agent = "internal-worker-42"))
        assertNull(ThreadRequestVolume.sharedRelationshipLabel(listOf(agentA, agentB)))
    }

    @Test fun rowStatePinsOpenWhenBusyOrLocalStateAndClearsCollapseOnNewVersion() {
        var state = ThreadRequestRowState()
        val compact = ThreadRequestVolume.Mode.Compact
        assertFalse(state.isExpanded(compact, isBusy = false, hasLocalState = false))
        assertTrue(state.isExpanded(compact, isBusy = true, hasLocalState = false))
        assertTrue(state.isExpanded(compact, isBusy = false, hasLocalState = true))

        // Pin survives after local work settles until explicitly collapsed.
        state = state.syncLocalPin(compact, isBusy = false, hasLocalState = true)
        assertTrue(state.isPinnedOpen)
        assertTrue(state.isExpanded(compact, isBusy = false, hasLocalState = false))

        // Busy request ignores collapse attempts.
        assertEquals(state, state.toggleCompact(compact, isBusy = true, hasLocalState = false))

        // Manual collapse is cleared by a newer cardVersion.
        val collapsed = state.toggleCompact(compact, isBusy = false, hasLocalState = false)
        assertEquals(ThreadRequestRowState.ManualOverride.COLLAPSED, collapsed.manualOverride)
        assertNull(collapsed.onCardVersionChanged().manualOverride)
    }

    @Test fun quietDismissalUsesOpaqueDigestsResurfacesOnChangeAndIsolatesPairings() {
        val scopeA = DismissedThreadAppearances.pairingScope("https://alpha.example", "client-a")
        val scopeB = DismissedThreadAppearances.pairingScope("https://beta.example", "client-b")
        assertNotEquals(scopeA, scopeB)

        val cardV1 = choiceCard(ref = "ask:birch-secret", version = "v1", context = "Maple contract detail", pushId = "p1", recommended = "yes")
        val askV1 = askItem(cardV1)
        // Incidental metadata changes keep the same signature.
        val askIncidental = askItem(cardV1.copy(pushId = "p2", recommended = "no", edits = listOf("shorter")), at = Instant.parse("2026-12-26T00:00:00Z"))
        // Actionable version or evidence change invalidates dismissal and resurfaces the card.
        val askV2 = askItem(cardV1.copy(cardVersion = "v2"))
        val askNewEvidence = askItem(cardV1.copy(context = "Updated Maple contract detail"))

        val dismissed = DismissedThreadAppearances(scope = scopeA).dismiss(askV1)
        assertTrue(dismissed.isDismissed(askV1))
        assertTrue(dismissed.isDismissed(askIncidental))
        assertFalse(dismissed.isDismissed(askV2))
        assertFalse(dismissed.isDismissed(askNewEvidence))

        // Stored digest contains no raw ref, prose, or origin.
        val entry = dismissed.entries.single()
        assertEquals(64, entry.k.length)
        assertEquals(64, entry.s.length)
        assertFalse(entry.k.contains("birch"))
        assertFalse(entry.s.contains("Maple"))
        assertFalse(scopeA!!.contains("alpha.example"))

        // Undo removes dismissal.
        assertFalse(dismissed.undo(askV1.ref).isDismissed(askV1))

        // Prune drops closed/changed entries.
        assertTrue(dismissed.prune(listOf(askV2)).entries.isEmpty())
        assertEquals(1, dismissed.prune(listOf(askV1)).entries.size)

        // Mismatched pairing scope never merges across pairings.
        val otherPairing = DismissedThreadAppearances(scope = scopeB).mergeMatching(dismissed)
        assertTrue(otherPairing.entries.isEmpty())

        // Bounded cap evicts oldest entries deterministically.
        var many = DismissedThreadAppearances(scope = scopeA)
        repeat(DismissedThreadAppearances.MAX_ENTRIES + 12) { idx ->
            many = many.dismiss(askItem(choiceCard(ref = "ask:item-$idx")))
        }
        assertEquals(DismissedThreadAppearances.MAX_ENTRIES, many.entries.size)
        assertFalse(many.isDismissed(askItem(choiceCard(ref = "ask:item-0"))))
        assertTrue(many.isDismissed(askItem(choiceCard(ref = "ask:item-${DismissedThreadAppearances.MAX_ENTRIES + 11}"))))

        // Disk store keeps files per opaque scope and clears cleanly on unpair.
        val tmpDir = Files.createTempDirectory("dismissed-test").toFile()
        try {
            var activeScope: String? = scopeA
            val store = DismissedAppearancesStore(tmpDir) { activeScope }
            store.save(dismissed)
            assertEquals(1, store.load(scopeA).entries.size)
            val fileNames = tmpDir.listFiles()?.map { it.name }.orEmpty()
            assertTrue(fileNames.all { it == "$scopeA.json" })
            activeScope = scopeB
            assertTrue(store.load(scopeB).entries.isEmpty())
            store.clear()
            assertTrue(tmpDir.listFiles().isNullOrEmpty())
        } finally {
            tmpDir.deleteRecursively()
        }
    }

    @Test fun guessedNetworkIdentityPartyNeverRendersInline() {
        val guessedIdentity = wireJson.decodeFromString<RequestForOwner.NetworkIdentity>(
            """{"network":"whatsapp","shownName":"Cedar","isPartyGuessed":true}""",
        )
        assertEquals(true, guessedIdentity.isPartyGuessed)

        // Malformed `isPartyGuessed` fails closed to `true` (matching iOS RequestForOwner.NetworkIdentity).
        val malformedIdentity = wireJson.decodeFromString<RequestForOwner.NetworkIdentity>(
            """{"network":"whatsapp","shownName":"Cedar","isPartyGuessed":"yes"}""",
        )
        assertEquals(true, malformedIdentity.isPartyGuessed)

        val guessedDraft = askItem(draftCard().copy(networkIdentity = guessedIdentity))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(guessedDraft, guessedDraft.ref))

        val guessedAction = askItem(choiceCard().copy(networkIdentity = guessedIdentity))
        assertEquals(ThreadRequestPresentation.Row, ThreadRequestPresentation.evaluate(guessedAction, guessedAction.ref))

        val confirmedIdentity = wireJson.decodeFromString<RequestForOwner.NetworkIdentity>(
            """{"network":"whatsapp","shownName":"Cedar","isPartyGuessed":false}""",
        )
        val confirmedDraft = askItem(draftCard().copy(networkIdentity = confirmedIdentity))
        assertTrue(ThreadRequestPresentation.evaluate(confirmedDraft, confirmedDraft.ref) is ThreadRequestPresentation.InlineDraft)
    }

    @Test fun planForMatterExpandsFirstInlineOnlyKeepsNonInlineAsRowAndPreservesExpandGate() {
        val proofCard = askItem(
            choiceCard(
                ref = "ask:proof",
                reviewFiles = listOf(RequestForOwner.ReviewFile(index = 0, id = "rf1", name = "invoice.pdf", mime = "application/pdf")),
            ),
        )
        val computerCard = askItem(
            choiceCard(
                ref = "ask:computer",
                options = listOf(Option(id = "show", label = "Open screen", showsComputer = true)),
            ),
        )
        val longFirstInline = askItem(
            draftCard(ref = "ask:draft-long", text = "a".repeat(ThreadRequestPresentation.MAX_IMMEDIATE_CHARACTERS + 25)),
        )
        val secondInline = askItem(choiceCard(ref = "ask:choice-second"))

        val items = listOf(proofCard, computerCard, longFirstInline, secondInline).map {
            ThreadRequestVolume.Item(it, ThreadRequestPresentation.evaluate(it, it.ref))
        }
        val planned = ThreadRequestVolume.planForMatter(items)

        assertEquals(listOf("ask:proof", "ask:computer", "ask:draft-long", "ask:choice-second"), planned.map { it.ref })
        assertEquals(ThreadRequestVolume.Mode.Row, planned[0].mode)
        assertEquals(ThreadRequestVolume.Mode.Row, planned[1].mode)
        assertEquals(ThreadRequestVolume.Mode.Expanded(requiresExpandGate = true), planned[2].mode)
        assertEquals(ThreadRequestVolume.Mode.Compact, planned[3].mode)
        assertTrue(planned.all { it.header == ThreadRequestVolume.Header.Omitted })

        // Initially expanded first inline request hides the compact collapsible header; compact sibling shows it.
        val firstState = ThreadRequestRowState()
        assertTrue(firstState.isExpanded(planned[2].mode, isBusy = false, hasLocalState = false))
        assertFalse(firstState.showsCompactHeader(planned[2].mode, isBusy = false, hasLocalState = false))
        assertTrue(firstState.requiresExpandGate(planned[2].mode, defaultGate = true))
        assertFalse(firstState.expandFullContent().requiresExpandGate(planned[2].mode, defaultGate = true))

        val secondState = ThreadRequestRowState()
        assertFalse(secondState.isExpanded(planned[3].mode, isBusy = false, hasLocalState = false))
        assertTrue(secondState.showsCompactHeader(planned[3].mode, isBusy = false, hasLocalState = false))
    }
}
