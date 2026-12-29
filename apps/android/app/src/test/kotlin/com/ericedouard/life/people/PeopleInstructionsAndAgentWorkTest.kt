package com.ericedouard.life.people

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.settings.InstructionsView
import com.ericedouard.life.settings.agents.AGENT_RING_TURN_MS
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.agents.providerShortLabel
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Order T7 — People pages, instructions, agents at work
 * (A016, A184, A187, A189, A190, A264, A265, #5414, #5416, #5463):
 * private-day masking (defaults covered, TalkBack never leaks), empty-section omission,
 * PortraitOpening stability, preferenceScopes filtering, handling(own, reaching),
 * AgentWork subtasks / provider marks / 1.8 s ring / HomeGlance compatibility.
 */
class PeopleInstructionsAndAgentWorkTest {
    private val now = Instant.parse("2026-12-25T10:10:00Z")

    // --- 1. Private-day masking (fail-closed) & empty sections ---

    @Test fun privateDayDefaultsCoveredAndSpokenNeverLeaks() {
        val raw = """
            {
              "date": "2026-12-24",
              "title": "Secret dinner",
              "text": "Private words"
            }
        """.trimIndent()
        val day = LifeAPI.json.decodeFromString<PersonNow.Top.RecentDay>(raw)
        assertTrue(day.isPrivate)
        assertEquals("24", day.number())
        assertEquals("Dec", day.month())

        val coveredSpoken = day.spoken(isCovered = true)
        assertTrue(coveredSpoken.contains(PersonNow.Top.RecentDay.COVER))
        assertFalse(coveredSpoken.contains("Secret dinner"))
        assertFalse(coveredSpoken.contains("Private words"))

        val openSpoken = day.spoken(isCovered = false)
        assertTrue(openSpoken.contains("Secret dinner"))
        assertTrue(openSpoken.contains("Private words"))
    }

    @Test fun emptySectionsAndPortraitStability() {
        val top = PersonNow.Top(headline = "Quiet week", text = "All caught up.")
        assertTrue(top.rows.isEmpty())
        assertTrue(top.lately.isEmpty())
        assertFalse(top.spansMonths)

        val spanning = top.copy(
            lately = listOf(
                PersonNow.Top.RecentDay("2026-11-30", "A", isPrivate = false),
                PersonNow.Top.RecentDay("2026-12-01", "B", isPrivate = false),
            ),
        )
        assertTrue(spanning.spansMonths)

        val emptyPortrait = PersonNow.Portrait(shownSince = "s1")
        assertTrue(emptyPortrait.isEmpty)

        val portrait = PersonNow.Portrait(
            shownSince = "s1",
            years = listOf(PersonNow.Portrait.Year(2022, 2024, "Busy years")),
        )
        assertFalse(portrait.isEmpty)
        assertEquals("2022 to 2024", portrait.years.first().label)

        val opening = PortraitOpening()
        opening.take(portrait)
        val refreshed = portrait.copy(years = listOf(PersonNow.Portrait.Year(2025, 2025, "New")))
        assertEquals(portrait, opening.showing(refreshed))
        // Hidden portrait (`shownSince` changed) drops permanently for this opening.
        assertNull(opening.showing(portrait.copy(shownSince = "s2")))
        assertNull(opening.showing(null))

        val person = PersonNow(
            party = com.ericedouard.life.answers.Party("person:birch", "Birch", com.ericedouard.life.answers.Party.Kind.PERSON),
            exchangeCounts = PersonNow.ExchangeCounts(
                daysByYear = listOf(
                    PersonNow.ExchangeCounts.YearCount(2022, 10),
                    PersonNow.ExchangeCounts.YearCount(2024, 5),
                ),
            ),
        )
        assertEquals("15 days", person.daysInTouch(PersonNow.Portrait.Year(2022, 2024, "")))
        assertNull(person.daysInTouch(PersonNow.Portrait.Year(2019, 2020, "")))
    }

    @Test fun personNowDecodesWireFieldsPersonNowPortraitAndExchangeCounts() {
        val payload = """
            {
              "ref": "person:birch",
              "name": "Birch",
              "kind": "person",
              "personNow": {
                "headline": "Good week",
                "text": "Caught up twice.",
                "rows": [{"kind":"coming","date":"2026-12-26","title":"Lunch","text":"At noon"}],
                "lately": [{"date":"2026-12-24","title":"Dinner","text":"Quiet evening"}]
              },
              "portrait": {
                "shownSince": "s1",
                "picture": {"title":"Year together","caption":"Monthly rhythm","html":"<div>chart</div>"},
                "about": {"title":"With Birch","lines":[{"title":"Direct","text":"Clear answers."}]},
                "years": [{"from":2024,"to":2024,"text":"Met often"}]
              },
              "exchangeCounts": {"daysByYear":[{"year":2024,"days":12}]}
            }
        """.trimIndent()
        val decoded = personNow(payload)!!
        assertEquals("Good week", decoded.top?.headline)
        assertTrue(decoded.top?.lately?.single()?.isPrivate == true)
        assertEquals("Year together", decoded.portrait?.picture?.title)
        assertEquals("12 days", decoded.daysInTouch(decoded.portrait!!.years.single()))
    }

    // --- 2. Instructions: preferenceScopes filtering (#5416) & handling(own, reaching) ---

    @Test fun instructionsFilterPreferenceScopesAndResolveHandling() {
        val json = """
            {
              "groups": [
                {
                  "lines": [
                    {"id":"i1","scope":"Life personality","label":"Personality","text":"Be direct","at":"2026-12-20T10:00:00Z"},
                    {"id":"i2","scope":"Life reply format","label":"Format","text":"Short","at":"2026-12-20T10:00:00Z"},
                    {"id":"i3","scope":"everything","label":"General","text":"Ask before booking","at":"2026-12-21T10:00:00Z"},
                    {"id":"i4","scope":"matter:m1","about":"matter:m1","label":"Matter","text":"Keep concise","at":"2026-12-22T10:00:00Z"},
                    {"id":"i5","scope":"matter:m1","about":"matter:m1","label":"Old","text":"Replaced","at":"2026-12-19T10:00:00Z","replacedBy":"i4"},
                    {"id":"i6","scope":"person:birch","about":"person:birch","label":"Person","text":"Morning only","at":"2026-12-22T10:00:00Z","deciding":true}
                  ]
                }
              ],
              "history": [
                {"id":"h1","scope":"old-scope","label":"Old pref","text":"Was warm","at":"2026-12-18T10:00:00Z","restoreTarget":"i1"},
                {"id":"h2","scope":"everything","label":"Old general","text":"Was verbose","at":"2026-12-18T10:00:00Z"}
              ],
              "preferences": [
                {"key":"personality","title":"Personality","scope":"Life personality","defaultText":"Default","current":"Be direct"},
                {"key":"format","title":"Reply format","scope":"Life reply format","defaultText":"Default","current":"Short"}
              ]
            }
        """.trimIndent()
        val view = LifeAPI.json.decodeFromString<InstructionsView>(json)
        assertEquals(setOf("Life personality", "Life reply format"), view.preferenceScopes)
        assertEquals(listOf("i3", "i4", "i5", "i6"), view.genericLines.map { it.id })
        assertEquals(listOf("h2"), view.genericHistory.map { it.id })

        val (own, broader) = view.handling(own = setOf("matter:m1"), reaching = setOf("person:birch"))
        assertEquals(listOf("i4"), own.map { it.id })
        assertEquals(listOf("i6"), broader.map { it.id })
    }

    // --- 3. Agent work subtasks (#5414), provider marks & calmer 1.8 s ring (#5463) ---

    @Test fun agentWorkSubtasksProviderMarksCalmerRingAndHomeGlance() {
        assertEquals(1_800, AGENT_RING_TURN_MS)
        assertEquals("C", providerShortLabel("claudeAgent"))
        assertEquals("O", providerShortLabel("codex"))
        assertEquals("G", providerShortLabel("antigravity"))
        assertEquals("•", providerShortLabel(null))

        val start = now.minusSeconds(300) // 5 min ago
        val work = AgentWork(
            running = listOf(
                AgentWork.Turn(
                    turn = 7,
                    title = "Research quotes",
                    matter = "m1",
                    doing = "Checking flights",
                    steps = AgentWork.Steps(done = 2, total = 5),
                    since = start,
                    runsOn = AgentWork.RunsOn(driver = "claudeAgent", label = "Claude", model = "Opus"),
                ),
            ),
            finished = listOf(
                AgentWork.Turn(
                    turn = 6,
                    title = "Draft email",
                    endedAt = now.minusSeconds(120),
                    outcome = "finished",
                ),
            ),
        )
        assertEquals("Checking flights", work.label)
        assertEquals("Research quotes", work.copy(running = work.running.map { it.copy(doing = null) }).label)
        assertEquals(null, work.copy(running = emptyList()).label)
        assertEquals("Claude · Opus", work.running.first().runsOn?.words)
        assertEquals(0.4, work.running.first().progress(now)!!, 0.001)
        assertEquals("Step 3 of 5 · 5 min", work.running.first().meta(now))
        assertTrue(work.finished.first().isDone)
        assertEquals("Done 2 min ago", work.finished.first().meta(now))

        // HomeGlance compatibility preserved.
        val glance = HomeGlance.workOf(work, readAt = now.toEpochMilli())
        assertEquals(listOf("Checking flights"), glance.doing)

        // Multiple running agents summarize count.
        val two = work.copy(running = work.running + work.running.first().copy(turn = 8, doing = "Writing report"))
        assertEquals("2 agents working", two.label)
    }
}
