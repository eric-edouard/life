package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import org.junit.Test

/** Nothing here happened. */
class MatterPictures : Pictures() {
    @Test fun matter() = picture(
        "matter", "Matter", "A matter: where it stands, its goal, what it waits for, its agent and Life's reading.", Light, Dark, LargeText, life = { life(OPEN) },
    ) {
        openIt()
        see("The goal")
    }

    @Test fun record() = picture("matter-record", "Matter, scrolled down", "A matter's steps, what it rests on and what Life does not know.", Light, Dark, life = { life(OPEN) }) {
        openIt()
        see("The goal")
        scrollTo("Open questions")
    }

    @Test fun closed() = picture("matter-closed", "Matter", "A matter that ended, and the way to what proved it.", Light, life = { life(CLOSED) }) {
        openIt()
        see("What proved it")
    }

    @Test fun closing() = picture("matter-close", "Matter, asked if it is done", "Nothing ends before he says yes.", Light, life = { life(OPEN) }) {
        openIt()
        tap("Mark matter done")
        see("Every open step ends as done")
    }

    @Test fun conversation() = picture("matter-conversation", "Matter, scrolled to what he told it", "His words on it, one a change to its draft.", Light, life = { life(OPEN) }) {
        openIt()
        see("The goal")
        scrollTo("Conversation")
    }

    /** From the page of someone it is about. */
    private fun Walk.openIt() {
        tapIcon("Inês Carvalho")
        tap("Theo’s birthday party")
    }

    private fun life(matter: String) = MadeUpLife(mapOf(
        "read_life_conversation" to MadeUpDay.thread(listOf(MadeUpDay.turn(2, "08:31", "Who helps with the party?", "Her:\n```life:pictures\n[\"life:person:ines\"]\n```"))),
        "fetch person:ines/now" to """{"ref":"person:ines","name":"Inês Carvalho","kind":"person","line":"your cousin, in Porto",
            "open":[{"id":"matter_aaaaaaaaaaaa","name":"Theo’s birthday party"}]}""",
        "read_matter" to matter,
    ))

    private companion object {
        const val OPEN = """{"id":"matter_aaaaaaaaaaaa","name":"Theo’s birthday party","status":"moving","project":{"name":"Family"},"deadline":"2026-12-26T15:00:00.000Z",
            "goal":{"text":"Theo has his friends, a cake and a room for Saturday"},
            "watch":{"expects":"The price of the cake","who":"Padaria do Largo","until":"2026-12-18T09:00:00.000Z"},
            "work":{"agent":"agt_1","lease":"running"},
            "agents":[{"id":"agt_1","title":"Find a room","notes":"Two rooms are free on Saturday. **Sala Azul** is nearer.","branch":null,"link":"https://agents.example/s/1"}],
            "situation":[{"markdown":"Twelve children are coming.\n\n- The cake is ordered\n- The room is still open","cites":[]}],
            "steps":[
              {"ref":"obs_000000000001","at":"2026-12-12T10:00:00.000Z","day":"2026-12-12","kind":"task","text":"Order the cake","quote":"","ending":{"at":"2026-12-13T10:00:00.000Z","by":"record"}},
              {"ref":"obs_000000000002","at":"2026-12-14T10:00:00.000Z","day":"2026-12-14","kind":"promise","text":"Book a room","quote":"I’ll book it by Friday","with":{"ref":"person:ines","name":"Inês Carvalho","kind":"person"}}],
            "sources":[{"at":"2026-12-14T10:00:00.000Z","ref":"msg:whatsapp|1","channel":"whatsapp","quote":"I’ll book it by Friday"}],
            "told":[{"at":"2026-12-12T09:00:00.000Z","kind":"ask","words":"Look for a room near the school"},{"at":"2026-12-14T09:30:00.000Z","kind":"redraft","words":"Ask for the big room"}],
            "unknowns":["Does anyone have an allergy?"],"requestsForOwner":[]}"""
        const val CLOSED = """{"id":"matter_aaaaaaaaaaaa","name":"Theo’s birthday party","status":"done","lifecycle":"closed",
            "closed":{"at":"2026-12-16T18:00:00.000Z","ending":"done","proof":"model","refs":[{"at":"2026-12-16T17:00:00.000Z","ref":"msg:whatsapp|2"}]},
            "goal":{"text":"Theo has his friends, a cake and a room for Saturday"}}"""
    }
}
