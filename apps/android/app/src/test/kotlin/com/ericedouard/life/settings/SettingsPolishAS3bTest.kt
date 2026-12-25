package com.ericedouard.life.settings

import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.settings.phone.ComputerLoad
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM unit tests for A-S3b (#5416/#5462 Preferences & LearnedSkill, #5409 ComputerLoad actions, #5504 Security/Privacy split & Automation task). */
class SettingsPolishAS3bTest {
    @Test fun preferenceSaveResetAndBatchFiltering() {
        val custom = InstructionsView.Preference(
            key = "personality",
            title = "Personality",
            scope = "tone:personality",
            defaultText = "Be calm and concise.",
            current = "Be playful and concise.",
            line = "inst-1",
        )
        val nonResettable = InstructionsView.Preference(
            key = "custom-note",
            title = "Other",
            scope = "tone:other",
            defaultText = "Default",
            current = "Custom",
            line = "inst-2",
        )
        assertTrue(custom.isCustomized)
        assertTrue(custom.isResettableInBatch)
        assertFalse(nonResettable.isResettableInBatch)

        // Blank or unchanged returns null.
        assertNull(custom.saveRequest("   "))
        assertNull(custom.saveRequest(custom.current))

        // Saving default text resets the override with until = "now".
        val resetBySave = custom.saveRequest("Be calm and concise.")!!
        assertEquals(InstructionRequest.NOW, resetBySave.until)
        assertEquals("inst-1", resetBySave.replaces)

        // Saving new wording replaces the active line without ending it.
        val update = custom.saveRequest("Be direct.")!!
        assertNull(update.until)
        assertEquals("Be direct.", update.text)
        assertEquals("inst-1", update.replaces)

        // View reports only resettable customized preferences.
        val view = InstructionsView(groups = emptyList(), preferences = listOf(custom, nonResettable))
        assertEquals(listOf(custom), view.resettableCustomizedPreferences)
        assertEquals(custom, view.preference("personality"))
    }

    @Test fun learnedSkillDecodesAndBuildsValidChangeRequests() {
        val raw = """
            {
              "groups": [],
              "preferences": [],
              "skills": [
                {
                  "id": "skill-birch",
                  "at": "2026-12-25T09:00:00Z",
                  "description": "Summarize Cedar notes first",
                  "text": "Lead with decisions from Cedar before open questions.",
                  "reason": "You asked for decisions first twice.",
                  "refs": ["turn:1", "turn:2"],
                  "status": "active"
                },
                {
                  "id": "skill-removed",
                  "at": "2026-12-24T09:00:00Z",
                  "description": "Old rule",
                  "text": "Old text",
                  "reason": "Retired",
                  "refs": [],
                  "status": "removed"
                },
                {
                  "id": "skill-future",
                  "at": "2026-12-25T10:00:00Z",
                  "description": "Future state",
                  "text": "Text",
                  "reason": "Test",
                  "refs": [],
                  "status": "unknown"
                }
              ]
            }
        """.trimIndent()
        val view = wireJson.decodeFromString<InstructionsView>(raw)
        assertEquals(3, view.skills.size)

        val active = view.skill("skill-birch")!!
        val editReq = active.request(InstructionsView.SkillChangeKind.Edited, newText = "Updated wording")!!
        assertEquals("skill-birch", editReq.skillChange?.id)
        assertEquals("2026-12-25T09:00:00Z", editReq.skillChange?.revision)
        assertEquals(InstructionsView.SkillChangeKind.Edited, editReq.skillChange?.kind)
        assertEquals("Updated wording", editReq.skillChange?.text)

        val removed = view.skill("skill-removed")!!
        assertNull("Removed skills can only be restored", removed.request(InstructionsView.SkillChangeKind.Edited, "x"))
        assertNotNull(removed.request(InstructionsView.SkillChangeKind.Enabled))

        val unknown = view.skill("skill-future")!!
        assertNull(unknown.request(InstructionsView.SkillChangeKind.Enabled))
    }

    @Test fun computerLoadFixtureDecodesAndLimitsAskActionsToOrangeOrRedMemoryAndDisk() {
        val raw = File("../../../fixtures/wire/life/read_system_resource_samples.json").readText()
        val load = ComputerLoad.parse(raw)
        assertEquals(91, load[ComputerLoad.Kind.Cpu]?.percent)
        assertEquals("Working hard", ComputerLoad.Kind.Cpu.words(load.cpu))
        assertEquals("28 GB free", ComputerLoad.Kind.Disk.words(load.disk))

        // Orange/red CPU never offers Ask Life cleanup actions.
        assertTrue(ComputerLoad.Kind.Cpu.askActions(load.cpu).isEmpty())
        assertTrue(ComputerLoad.Kind.Cpu.askActions(ComputerLoad.Part(ComputerLoad.Level.Red, 99)).isEmpty())

        // Orange/red memory and disk offer explicit Ask Life actions.
        assertEquals(2, ComputerLoad.Kind.Memory.askActions(load.memory).size)
        assertEquals(2, ComputerLoad.Kind.Disk.askActions(load.disk).size)

        // Fine or missing parts offer none.
        assertTrue(ComputerLoad.Kind.Memory.askActions(ComputerLoad.Part(ComputerLoad.Level.Fine, 40)).isEmpty())
        assertTrue(ComputerLoad.Kind.Disk.askActions(null).isEmpty())
    }

    @Test fun securityIsSplitFromPrivacyAndAutomationTileShowsRunningTask() {
        assertTrue(SettingsArea.Security in SettingsArea.entries)
        assertEquals(8, SettingsArea.entries.size)

        val view = SettingsView(
            sections = listOf(SettingsView.Section("pendant", "Pendant")),
            settings = listOf(
                Setting(key = SettingsMap.HEY_LIFE_CHECK, given = "Whose voice counts", section = "pendant", value = JsonPrimitive("wake")),
            ),
        )
        assertEquals(SettingsMap.Home.Page(SettingsArea.Security), SettingsMap.home(SettingsMap.HEY_LIFE_CHECK, "pendant"))
        assertTrue(SettingsMap.isInPlace(SettingsMap.HEY_LIFE_CHECK))
        assertEquals(listOf(SettingsPath.Area(SettingsArea.Security)), SettingsMap.place(SettingsMap.HEY_LIFE_CHECK, view)?.path)
        assertTrue(SettingsFind.matching("connected apps", view).single().detail == SettingsArea.Security.title)
        assertTrue(SettingsFind.matching("1password", view).single().detail == SettingsArea.Security.title)

        // Automation tile prefers live AgentWork running task title over static automation mode.
        assertEquals("Ask first", automationHomeLine("Ask first", null))
        assertEquals("Ask first", automationHomeLine("Ask first", AgentWork(running = emptyList())))
        val one = AgentWork(
            running = listOf(AgentWork.Turn(turn = 1, title = "Draft Oakridge reply", since = Instant.parse("2026-12-25T09:00:00Z"))),
        )
        assertEquals("Draft Oakridge reply", automationHomeLine("Ask first", one))
        val two = AgentWork(
            running = listOf(
                AgentWork.Turn(turn = 1, title = "Draft Oakridge reply", since = Instant.parse("2026-12-25T09:00:00Z")),
                AgentWork.Turn(turn = 2, title = "Check Birch invoice", since = Instant.parse("2026-12-25T09:01:00Z")),
            ),
        )
        assertEquals("Draft Oakridge reply · +1", automationHomeLine("Ask first", two))
    }
}
