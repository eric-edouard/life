package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.agents.AISelection
import com.ericedouard.life.settings.agents.AgentMenu

/** Provider, model, effort, by the cases of the iPhone's `AgentMenuTests` and `AIUsageTests`. */
class AgentMenuTest {
    private fun choices(text: String): List<Setting.Choice> = LifeAPI.json.decodeFromString(text)

    @Test fun namedChoicesReplaceARawEditor() {
        fun row(control: String, value: String, choices: String, isLive: Boolean = false) = settingOf(
            """{"key":"example","section":"agents","label":"Example","control":{"kind":"$control"},"choices":[$choices],
               "value":$value,"hasLiveDefault":$isLive,"isChanged":true,"rules":["leaves"]}""",
        )
        val inheritedOnly = """{"label":"Use setup","value":null}"""
        val selection = """{"main":{"instanceId":"test","model":"small"}}"""
        val both = """$inheritedOnly,{"label":"Small","value":$selection}"""
        val inherited = row("page", "null", both)
        val selected = row("page", selection, both)
        assertEquals(listOf("Use setup", "Small"), inherited.menuChoices!!.map { it.label })
        assertTrue(inherited.needsConfirm(selected.value) && selected.needsConfirm(JsonNull))
        assertEquals("Small", selected.words(selected.value))
        assertNotNull(row("pills", "null", both, isLive = true).menuChoices)
        assertNull(row("pills", "null", inheritedOnly, isLive = true).menuChoices)
        assertNull(row("page", "null", "").menuChoices)
    }

    @Test fun anotherAccountDropsTheOldModelAndEffortUntilTheChoiceIsComplete() {
        fun row(id: String, model: String, effort: String?) = """{"label":"$id$model$effort",
            "agent":{"account":"A $id","instanceId":"$id","model":"Same · name","modelId":"$model"${effort?.let { ""","effort":"$it"""" }.orEmpty()}},
            "value":{"main":{"instanceId":"$id","model":"$model"${effort?.let { ""","options":["$it"]""" }.orEmpty()}}}}"""
        val all = choices(
            """[{"label":"From setup","value":null},${row("a", "m", null)},${row("b", "m", "Low")},${row("b", "m", "High")},${row("b", "s", null)}]""",
        )
        var menu = AgentMenu.of(all, all[1].value)
        assertEquals(listOf(null, "a", "b"), menu.accounts.map { it.agent?.instanceId })
        assertEquals(all[1].value, menu.selected)
        menu = menu.chooseAccount("b")
        assertEquals(listOf("m", "s"), menu.models.map { it.modelId })
        assertTrue(menu.selected == null && menu.model == null)
        menu = menu.chooseModel("m")
        assertEquals(listOf("Low", "High"), menu.efforts.map { it.agent?.effort })
        assertNull("another account's choice", menu.chooseEffort(all[1].value).selected)
        assertEquals(all[3].value, menu.chooseEffort(all[3].value).selected)
        assertEquals("its only effort", all[4].value, menu.chooseModel("s").selected)
        assertEquals("its only model", all[1].value, menu.chooseAccount("a").selected)
        assertEquals(JsonNull, menu.chooseAccount(null).selected)
        assertNull(AgentMenu.of(all, JsonPrimitive("removed")).selected)
    }

    @Test fun aModelChoiceKeepsWhatHeLeftOpen() {
        fun big(effort: String) = """{"label":"","value":{"instanceId":"a","model":"big-1","options":["$effort"]},
            "agent":{"account":"Claude","instanceId":"a","model":"Big · $5","modelId":"big-1","effort":"$effort"}}"""
        val all = choices("""[{"label":"None","value":null},${big("High")},${big("Low")}]""")
        val high = all[1].value
        assertEquals("Claude, Big, high effort", AISelection.of(high)!!.words(all))
        val account = AISelection.account("a")
        assertEquals("Default model", AISelection.of(account)!!.words(all, withAccount = false))
        var menu = AgentMenu.of(all, account)
        assertTrue(menu.account == "a" && menu.model == null)
        assertEquals(account, menu.draft)
        menu = menu.chooseModel("big-1")
        assertEquals(json("""{"instanceId":"a","model":"big-1"}"""), menu.draft)
        assertEquals(high, menu.chooseEffort(high).draft)
        assertEquals(AISelection.account("b"), menu.chooseDefaultModel("b").draft)
        assertEquals("a", AISelection.of(AISelection.forAskLife(high))!!.instanceId)
        assertEquals(AISelection.forAskLife(high), AISelection.forAskLife(AISelection.forAskLife(high)))
        assertEquals(JsonNull, AISelection.forAskLife(JsonNull))
    }
}
