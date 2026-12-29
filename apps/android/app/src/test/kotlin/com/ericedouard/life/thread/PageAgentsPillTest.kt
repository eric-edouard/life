package com.ericedouard.life.thread

import com.ericedouard.life.settings.agents.AgentWork
import org.junit.Assert.*
import org.junit.Test

class PageAgentsPillTest {
    @Test fun onlyReachableRunningWorkGetsHeaderSpace() {
        val turn = AgentWork.Turn(doing = "Reading quotes")
        val work = AgentWork(running = listOf(turn))
        assertNull(AgentWork(finished = listOf(turn)).pageLabel(false))
        assertNull(work.pageLabel(true))
        assertEquals("Reading quotes", work.pageLabel(false))
        assertEquals("2 agents", AgentWork(running = listOf(turn, turn.copy(turn = 2))).pageLabel(false))
    }

    @Test fun tappingOpensOnlyThisPageAndDismissalDoesNotReopenOnReturn() {
        val list = PageAgentsState()
        assertFalse(list.isOpen("settings"))
        list.open("settings")
        assertTrue(list.isOpen("settings"))
        assertFalse(list.isOpen("matter"))
        list.close()
        assertFalse(list.isOpen("settings"))
    }
}
