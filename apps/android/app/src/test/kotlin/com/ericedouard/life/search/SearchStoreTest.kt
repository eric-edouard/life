package com.ericedouard.life.search

import com.ericedouard.life.answers.Party
import com.ericedouard.life.search.PhoneSearchHit.Kind as Hit
import com.ericedouard.life.search.PhoneSearchReply.Tier
import com.ericedouard.life.connector.ReadCache
import com.ericedouard.life.matters.ProjectInFull
import com.ericedouard.life.matters.visibleMatters
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.connector.LifeAPI
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import com.ericedouard.life.thread.ThreadEntry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant

class SearchStoreTest {
    private fun fixture(name: String) = File("../../../fixtures/wire/life/$name").readText()

    @Test fun matchingFoldsCaseAndDiacriticsAndStripsMarkers() {
        val tokens = GlobalSearch.tokens("  Café Kyoto  ")
        assertEquals(listOf("cafe", "kyoto"), tokens)
        assertTrue(GlobalSearch.matches("Best cafe in KYOTO station", tokens))
        assertFalse(GlobalSearch.matches("Best tea in Osaka", tokens))
        assertFalse(GlobalSearch.matches("Kyoto", emptyList()))

        assertEquals("Meet at Kyoto station", GlobalSearch.plainSnippet("Meet at \u0002Kyoto\u0003 station"))

        val text = "Café in Kyoto, kyoto again"
        val found = GlobalSearch.matchRanges(text, listOf("kyoto", "cafe", "kyo")).map { text.substring(it) }
        assertEquals(listOf("Café", "Kyoto", "kyoto"), found)
        assertTrue(GlobalSearch.matchRanges(text, listOf("osaka")).isEmpty())

        val long = "We talked about the trains, the hotel, the weather and what to pack before Kyoto came up."
        val excerpt = GlobalSearch.excerpt(long, listOf("kyoto"))
        assertTrue(excerpt.startsWith("…") && excerpt.endsWith("before Kyoto came up."))
        assertTrue(excerpt.length < long.length)
        assertEquals("Kyoto is next", GlobalSearch.excerpt("Kyoto\nis next", listOf("kyoto")))
    }

    @Test fun decodesWireFixturesAndUnknownValues() {
        val phone = parsePhoneSearch(fixture("search_phone.json"))
        assertEquals(PhoneSearchReply.Tier.DEEP, phone.tier)
        assertEquals(PhoneSearchHit.Kind.TRANSCRIPT, phone.hits.first().kind)

        val screen = parsePhoneSearch(
            """{"tier":"fast","hits":[{"id":"screen-words:12","kind":"screen","title":"Safari · Kyoto train","snippet":"Kyoto station","at":"2026-12-10T10:00:00Z","appName":"Safari","screenRef":"screen-words:12"}]}""",
        )
        assertEquals(PhoneSearchReply.Tier.FAST, screen.tier)
        assertEquals(PhoneSearchHit.Kind.SCREEN, screen.hits.first().kind)
        assertEquals("Safari", screen.hits.first().appName)
        assertEquals("screen-words:12", screen.hits.first().screenRef)

        val future = parsePhoneSearch(
            """{"tier":"quantum","hits":[{"id":"x","kind":"future_kind","title":"T","snippet":"S","at":""}]}""",
        )
        assertEquals(PhoneSearchReply.Tier.UNKNOWN, future.tier)
        assertEquals(PhoneSearchHit.Kind.UNKNOWN, future.hits.first().kind)

        val chat = parseChatMessageSearch(fixture("search_chat_messages.json"))
        assertTrue(chat.hits.isNotEmpty())
    }

    @Test fun localSearchRanksNamedPeopleFirstAndFindsSettingsAndTurns() {
        val people = listOf(
            Party(ref = "person:sam", name = "Sam", kind = Party.Kind.PERSON, line = "Met in Kyoto"),
            Party(ref = "person:kyoto", name = "Kyoto Clinic", kind = Party.Kind.ORGANIZATION, line = "Dentist"),
            Party(ref = "person:maya", name = "Maya", kind = Party.Kind.PERSON, line = "Lives in Osaka"),
        )
        val entries = listOf(
            ThreadEntry(id = "e1", at = Instant.parse("2026-12-10T10:00:00Z"), phase = ThreadEntry.Phase.Answered, words = "Weather?", entry = 1, answer = "Sunny in Kyoto."),
            ThreadEntry(id = "e2", at = Instant.parse("2026-12-11T10:00:00Z"), phase = ThreadEntry.Phase.Answered, words = "Kyoto train times", entry = 2, answer = "Leaves at 09:00."),
        )

        val none = com.ericedouard.life.pendant.ReportedPendant.Place.None
        val found = GlobalSearch.local("kyoto", people, null, entries, none)
        assertEquals(listOf("person:kyoto", "person:sam", "turn 2", "turn 1"), found.map { it.id })
        assertTrue(GlobalSearch.local("updates", emptyList(), null, emptyList(), none).any { it.kind == Kind.Settings })
        // A whole answer is never laid out for a row's two lines, and is read again only when it changed.
        val long = entries.first().copy(answer = "Kyoto ".repeat(900))
        val turns = mutableMapOf<String, GlobalSearch.HeldTurn>()
        val held = runBlocking { GlobalSearch.held("kyoto", people, null, listOf(long), turns, none) }
        assertEquals(240, held.last().detail.length)
        val kept = turns.getValue("e1")
        runBlocking { GlobalSearch.held("kyo", people, null, listOf(long), turns, none) }
        assertTrue(kept === turns.getValue("e1"))
        runBlocking { GlobalSearch.held("kyo", people, null, entries, turns, none) }
        assertFalse(kept === turns.getValue("e1"))
        runBlocking { GlobalSearch.held("kyo", people, null, entries.map { it.copy(id = "e2") }.take(1), turns, none) }
        assertEquals(setOf("e2"), turns.keys)
    }

    /** A look, a retry's too, gives way to his next letter and to what he hides: what it finds never comes back. */
    @Test fun onlyTheNewestLookIsShown() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val store = SearchStore(scope, { _, _ -> null })
            val hers = Find(Kind.People, "person:ana", "Ana")
            val his = Find(Kind.People, "person:hugo", "Hugo")
            val slow = CompletableDeferred<Unit>()
            store.search("a", true, false, Directory.Here) { _, _ -> listOf(hers) }
            store.search("a", true, true, Directory.Here) { _, _ -> withContext(NonCancellable) { slow.await() }; listOf(hers) }
            store.search("h", true, false, Directory.Here) { _, _ -> listOf(his) }
            slow.complete(Unit)
            assertEquals("h", store.board.words)
            assertEquals(listOf(his), store.board.finds)
            val hidden = CompletableDeferred<Unit>()
            store.search("h", true, true, Directory.Here) { _, _ -> withContext(NonCancellable) { hidden.await() }; listOf(his) }
            store.forget()
            hidden.complete(Unit)
            assertEquals(SearchBoard(), store.board)
        } finally {
            scope.cancel()
        }
    }

    @Test fun wordsStartAtBoundariesExceptForUnspacedScripts() {
        assertFalse(GlobalSearch.matches("please", listOf("lease")))
        assertEquals(listOf(7..9), GlobalSearch.matchRanges("please léase", listOf("lea")))
        assertTrue(GlobalSearch.matches("下星期", listOf("星期")))
        assertTrue(GlobalSearch.matches("ประเทศไทย", GlobalSearch.tokens("ไทย")))
    }

    private val person = Find(Kind.People, "p", "Lease Office")
    private val setting = Find(Kind.Settings, "s", "Lease alerts")
    private fun asked(vararg local: Find) = SearchBoard().ask("lea", local.toList(), false)
    private fun hit(kind: Hit, id: String, title: String = "Lease") = PhoneSearchHit(id, kind, title)
    private fun SearchBoard.answer(tier: Tier, vararg hits: PhoneSearchHit) = receive(tier, PhoneSearchReply(tier, hits.toList()))

    @Test fun aMisspeltWordInksWhatHeMeantAndNeverBlinksWhileHeTypesOn() {
        val rows = PhoneSearchReply(Tier.FAST, listOf(hit(Hit.MATTER, "m", "The lease"), hit(Hit.MATTER, "n", "Lease papers")), spelled = "lease")
        var board = SearchBoard().ask("leese", emptyList(), false).receive(Tier.FAST, rows, listOf(person))
        assertEquals(listOf("leese", "lease"), board.ink)
        assertEquals(listOf("p", "m", "n"), board.finds.map { it.id })
        // One letter more: the rows stay up until Life says what the new words are.
        board = board.ask("leese p", emptyList(), false)
        assertEquals(listOf("p", "m", "n"), board.finds.map { it.id })
        board = board.receive(Tier.MEMORY, PhoneSearchReply(Tier.MEMORY, spelled = "lease p"))
        assertEquals(listOf("n"), board.finds.map { it.id })
        // Other words: nothing of the old ones.
        board = board.ask("dinner", emptyList(), false)
        assertTrue(board.finds.isEmpty())
        assertEquals(listOf("dinner"), board.ink)
    }

    /** People as he meant them; a setting this phone holds as he typed it stays the only kind of its own. */
    @Test fun thePhoneIsLookedThroughForTheWordsHeMeant() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val typed = Find(Kind.Settings, "s2", "Leese")
            val store = SearchStore(scope, { _, tier -> PhoneSearchReply(tier, spelled = "lease") }, pause = {})
            store.search("leese", false, false, Directory.Here) { words, _ -> if (words == "lease") listOf(person, setting) else listOf(typed) }
            assertEquals(setOf("p", "s2"), store.board.finds.map { it.id }.toSet())
        } finally {
            scope.cancel()
        }
    }

    @Test fun whatHeMeantNeverStandsBeforeATurnThatSaysWhatHeTyped() {
        val old = Find(Kind.AskedLife, "9", "The lease", entry = 9)
        val waiting = SearchBoard().ask("leese", emptyList(), false)
            .receive(Tier.MEANING, PhoneSearchReply(Tier.MEANING, spelled = "lease"), listOf(old))
        // The computer may still hold a turn just as he typed it.
        assertTrue(waiting.finds.isEmpty())
        val typed = hit(Hit.LIFE_TURN, "thread:1", "Call Mr Leese").copy(turnId = 1)
        assertEquals(listOf("Call Mr Leese"), waiting.answer(Tier.FAST, typed).finds.map { it.title })
        assertEquals(listOf("The lease"), waiting.answer(Tier.FAST).finds.map { it.title })
        assertEquals(listOf("The lease"), waiting.fail(Tier.FAST).finds.map { it.title })
    }

    @Test fun aRowUpFromTheLastLetterGivesWayOnceItsKindHasOneAsHeTyped() {
        fun turn(id: Int, title: String) = PhoneSearchReply(Tier.FAST,
            listOf(hit(Hit.LIFE_TURN, "thread:$id", title).copy(turnId = id)), spelled = "apartment")
        val carried = SearchBoard().ask("apartmantx", emptyList(), false)
            .receive(Tier.FAST, turn(1, "The apartment")).ask("apartmant", emptyList(), false)
        for (next in listOf(carried, carried.fail(Tier.FAST))) {
            val board = next.receive(Tier.MEMORY, PhoneSearchReply(Tier.MEMORY, spelled = "apartment"))
            assertEquals(listOf("The apartment"), board.finds.map { it.title })
            assertEquals(listOf("Apartmant, spelled so"),
                board.receive(Tier.FAST, turn(2, "Apartmant, spelled so")).finds.map { it.title })
        }
    }

    @Test fun reverseArrivalFreezesTheVisiblePrefixAndGroupsCopies() {
        var board = asked(person, setting)
        assertEquals(listOf(person), board.finds)
        board = board.answer(Tier.DEEP, hit(Hit.TRANSCRIPT, "v").copy(conversationId = "c"))
            .answer(Tier.MEANING, hit(Hit.MAIL, "m").copy(group = "thread"), hit(Hit.NOTE, "n"))
        val before = board.finds
        board = board.answer(Tier.MEMORY, hit(Hit.MAIL, "copy").copy(group = "thread"), hit(Hit.MAIL, "b"), hit(Hit.NOTE, "n2"))
        assertEquals(before, board.sections.flatMap { it.finds.take(it.shown) }.take(before.size))
        assertEquals(1, board.sections[2].shown)
        assertEquals(listOf("m", "b"), board.sections[2].finds.map { it.ref })
        assertEquals(2, board.sections.last().shown)
        assertFalse(board.isSettled)
        board = board.answer(Tier.FAST, hit(Hit.PROJECT, "project:x"), hit(Hit.MATTER, "a"))
        assertEquals(listOf(Kind.People, Kind.SaidAloud, Kind.Mail, Kind.Notes, Kind.Matters, Kind.Projects, Kind.Settings),
            board.sections.map { it.kind })
        assertTrue(board.isWhole)
        assertEquals("x", board.finds.first { it.kind == Kind.Projects }.ref)
    }

    @Test fun lateDirectoryAndFourthResultOnlyAppend() {
        val hits = (1..4).map { hit(Hit.MAIL, it.toString()) }
        val board = asked().answer(Tier.MEMORY, *hits.toTypedArray()).addLocal(listOf(person))
        assertEquals(3, board.sections.first().shown)
        assertEquals(4, board.sections.first().finds.size)
        assertEquals(person, board.finds.last())
        assertEquals(3, board.pending.size)
    }

    @Test fun turnsAndNearbyScreenLooksShowOnceAndUnknownHitsHaveNoRow() {
        val turn = Find(Kind.AskedLife, "local", "Lease", entry = 1)
        val screen = hit(Hit.SCREEN, "one").copy(at = "2026-12-10T10:00:00Z")
        val board = asked(turn).answer(Tier.FAST, hit(Hit.LIFE_TURN, "remote").copy(turnId = 1), screen)
            .answer(Tier.DEEP, screen.copy(id = "two", at = "2026-12-10T10:05:00Z"),
                screen.copy(id = "three", at = "2026-12-10T11:05:00Z"), hit(Hit.UNKNOWN, "u"), hit(Hit.TRANSCRIPT, "t"))
        assertEquals(listOf("turn 1", "one", "three"), board.finds.map { it.id })
    }

    @Test fun typingReranksMatchesAndOfflineDropsRemoteRows() {
        val board = asked().answer(Tier.MEMORY, hit(Hit.MAIL, "1"), hit(Hit.MAIL, "2", "Leather"))
            .answer(Tier.FAST, hit(Hit.MATTER, "a")).ask("lease", listOf(person), false)
        assertEquals(listOf("p", "a", "1"), board.finds.map { it.id })
        val offline = SearchBoard.tiers.fold(board) { b, t -> b.fail(t) }
        assertTrue(offline.isPhoneOnly)
        assertEquals(listOf(person), offline.finds)
        assertEquals(listOf(setting), board.ask("lea", listOf(setting), true).finds)
        assertTrue(board.ask("", emptyList(), false).finds.isEmpty())
    }

    @Test fun noEmptyVerdictUntilTheLastAnswerAndANoticeIsNotSuccess() {
        val board = asked().answer(Tier.MEMORY).answer(Tier.FAST).answer(Tier.MEANING)
        assertFalse(board.isSettled)
        val late = board.fail(Tier.DEEP)
        assertTrue(late.isSettled && !late.isWhole && !late.isPhoneOnly)
        assertTrue(late.answer(Tier.DEEP).isWhole)
        assertFalse(board.receive(Tier.DEEP, PhoneSearchReply(notices = listOf("No recordings."))).isWhole)
    }

    @Test fun anEarlierAskingOfTheSameWordsCannotLandOrFailAndASilentReadTimesOut() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val old = CompletableDeferred<Unit>()
        val timeout = CompletableDeferred<Unit>()
        val pending = CompletableDeferred<Unit>()
        var first = true
        val calls = mutableListOf<Tier>()
        val store = SearchStore(scope, { _, tier ->
            calls += tier
            if (first) {
                withContext(NonCancellable) { old.await() }
                PhoneSearchReply(tier, listOf(hit(Hit.MAIL, "old")))
            } else {
                if (tier == Tier.DEEP) pending.await()
                PhoneSearchReply(tier)
            }
        }, pause = { if (it == 20_000L) timeout.await() })
        try {
            store.search("a", emptyList(), false)
            assertEquals(SearchBoard.tiers, calls.toSet())
            store.search("b", emptyList(), false)
            first = false
            store.search("a", emptyList(), false)
            old.complete(Unit)
            assertTrue(store.board.finds.isEmpty() && store.board.failed.isEmpty())
            assertEquals(setOf(Tier.DEEP), store.board.pending)
            timeout.complete(Unit)
            assertEquals(setOf(Tier.DEEP), store.board.failed)
            pending.complete(Unit)
            assertTrue(store.board.isWhole)
            store.forget()
            assertEquals(SearchBoard(), store.board)
        } finally { scope.cancel() }
    }

    @Test fun aProjectDecodesItsGoalSituationAndMatterLinks() {
        val read = LifeAPI.json.decodeFromString<ProjectInFull>(fixture("read_matters_project.json"))
        assertTrue(read.project.goal.orEmpty().isNotBlank())
        assertTrue(read.project.situation.orEmpty().first().markdown.isNotBlank())
        assertTrue(read.matters.first().id.isNotBlank())
    }

    @Test fun historyIsPrivateToThePairingAndPurgedWithTheFields() {
        val folder = kotlin.io.path.createTempDirectory().toFile()
        var pairing = "first"
        val cache = ReadCache(folder) { pairing }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        fun fresh() = SearchStore(scope, { _, _ -> null }, cache, { pairing }).apply { loadHistory() }
        try {
            val store = fresh()
            store.field.setTextAndPlaceCursorAtEnd("lease")
            store.chats.setTextAndPlaceCursorAtEnd("rent")
            store.note(person)
            assertEquals(store.recents, fresh().recents)
            store.selectedKind = Kind.People
            pairing = "second"
            store.forget()
            assertEquals(null, store.selectedKind)
            assertTrue(store.field.text.isEmpty() && store.chats.text.isEmpty())
            assertEquals(Recents(), fresh().recents)
            pairing = "first"
            store.forget()
            assertTrue(store.field.text.isEmpty() && store.chats.text.isEmpty())
            assertEquals(Recents(), fresh().recents)
        } finally {
            scope.cancel()
            folder.deleteRecursively()
        }
    }

    @Test fun aHiddenSourceDropsTheBoardAndHistoryEvenWhenTheComputerChangedIt() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val store = SearchStore(scope, { _, _ -> null })
            store.field.setTextAndPlaceCursorAtEnd("lease")
            store.search("lease", listOf(person), true)
            store.note(person)
            store.selectedKind = Kind.People
            store.followHidden(emptySet())
            assertEquals(listOf(person), store.board.finds)
            store.followHidden(setOf("mail"))
            assertTrue(store.board.finds.isEmpty() && store.field.text.isEmpty())
            assertTrue(store.recents.opened.isEmpty() && store.recents.searched.isEmpty())
            assertEquals(null, store.selectedKind)
            store.field.setTextAndPlaceCursorAtEnd("next")
            store.followHidden(setOf("mail"))
            assertEquals("next", store.field.text.toString())
        } finally { scope.cancel() }
    }

    @Test fun nothingFoundWaitsForEveryoneInHisLifeAndSaysWhenTheyCouldNotBeRead() {
        fun answered(directory: Directory) = SearchBoard.tiers.fold(SearchBoard().ask("lea", emptyList(), false, directory)) { board, tier ->
            board.answer(tier)
        }
        val waiting = answered(Directory.Awaited)
        assertFalse(waiting.isSettled || waiting.nothingFound)
        assertEquals(listOf(person), waiting.addLocal(listOf(person), Directory.Here).finds)
        assertTrue(waiting.addLocal(emptyList(), Directory.Here).nothingFound)
        val missed = waiting.missDirectory()
        assertTrue(missed.isSettled)
        assertFalse(missed.nothingFound)
    }

    @Test fun emptyVerdictRequiresSearchableWordsAndFourAnswers() {
        val punctuation = asked(person).ask("?!", listOf(person), false)
        assertTrue(punctuation.isSettled && punctuation.tokens.isEmpty() && !punctuation.nothingFound)
        assertEquals(Recents(), Recents().note("?!"))
        val failed = SearchBoard.tiers.fold(asked()) { board, tier -> board.fail(tier) }
        assertTrue(failed.isPhoneOnly && !failed.nothingFound)
        val empty = SearchBoard.tiers.fold(asked()) { board, tier -> board.answer(tier) }
        assertTrue(empty.nothingFound)
    }

    @Test fun permissionsMatchesByPrefixOnly() {
        val setting = Setting("test", "Permissions", section = "phone", isChanged = false)
        assertTrue(setting.matches("perm"))
        assertFalse(setting.matches("mission"))
        assertFalse(SettingsFind.matching("mission", null, com.ericedouard.life.pendant.ReportedPendant.Place.None).any { it.title == "Permissions" })
    }

    @Test fun hiddenMattersDisappearFromAnAlreadyReadProject() {
        val read = ProjectInFull(ProjectInFull.Project("Home", "active"),
            listOf(ProjectInFull.Row("one", "Renew"), ProjectInFull.Row("two", "Move")))
        assertEquals(listOf("two"), read.visibleMatters(setOf("one"), false).map { it.id })
        assertEquals(read.matters, read.visibleMatters(setOf("one"), true))
    }

    @Test fun largeBatchesKeepOnlyTheFirstCopyOfEachGroup() {
        val hits = List(4000) { hit(Hit.MAIL, "mail:$it").copy(group = "group:${it % 2000}") }
        val board = asked().receive(Tier.MEMORY, PhoneSearchReply(Tier.MEMORY, hits))
        assertEquals(hits.take(2000).map { it.id }, board.finds.map { it.ref })
    }

    @Test fun historyKeepsNamesAndWordsButNoEvidence() {
        val history = Recents().note("le", person).note("Lease", person).note("rent", Find(Kind.Mail, "mail", "Private"))
        assertEquals(listOf("rent", "Lease"), history.searched)
        assertEquals(listOf("Lease Office"), history.opened.map { it.title })
    }
}
