package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.Light
import org.junit.Test

class SearchPictures : Pictures() {
    private fun life() = MadeUpLife(mapOf(
        "search_phone" to """{"hits":[
            {"id":"matter_1","kind":"matter","title":"Renew the lease","snippet":"The agent needs a signed copy by Friday."},
            {"id":"project:house","kind":"project","title":"New home","snippet":"Sign the lease and arrange the move."},
            {"id":"mail:one","kind":"mail","title":"Lease ready to sign","who":"River Homes","snippet":"The updated lease is attached."},
            {"id":"mail:two","kind":"mail","title":"Deposit receipt","who":"River Homes","snippet":"We received your lease deposit."},
            {"id":"mail:three","kind":"mail","title":"Keys on Friday","who":"Sky Lane","snippet":"Bring a copy of the lease."},
            {"id":"mail:four","kind":"mail","title":"Viewing confirmed","who":"Sky Lane","snippet":"We can discuss the lease then."}
        ]}""",
        "read_matters" to """{"project":{"id":"house","name":"New home","status":"active","goal":"Move before spring.",
            "situation":[{"markdown":"The deposit is paid. Pick up the keys on Friday.","cites":[]}]},
            "matters":[{"id":"matter_1","name":"Renew the lease"},{"id":"matter_2","name":"Arrange the move"}]}""",
    ))

    private fun Walk.findLease() {
        tap("Search")
        see("Search your life")
        write("lease")
        see("All 4")
    }

    @Test fun before() = picture("search-before", "Search", "First tap keeps the keyboard down.", Light, Dark) {
        tap("Search")
        see("People, projects")
        seeNoKeyboard()
    }

    @Test fun focus() = picture("search-focus", "Search", "A second tap focuses the field.", Light, Dark) {
        tapTwice("Search")
        seeKeyboard()
        seeSpoken("Search your life")
    }

    @Test fun handoff() = picture("search-chats", "Messaging", "Search carries the words to Messaging.", Light, Dark,
        life = { MadeUpLife(mapOf("search_phone" to """{"hits":[]}""")) }) {
        tap("Search")
        see("Search your life")
        write("dinner")
        tapRow("Search your chats for")
        seeSpoken("Search your chats")
        see("Messages")
        see("dinner")
    }

    @Test fun results() = picture("search-kinds", "Search", "Three mail rows and All 4.", Light, Dark, life = ::life) {
        findLease()
    }

    @Test fun mail() = picture("search-mail", "Search", "Every matching mail.", Light, Dark, life = ::life) {
        findLease()
        tap("All 4")
        see("Viewing confirmed")
    }

    @Test fun empty() = picture("search-none", "Search", "All four reads answered.", Light, Dark,
        life = { MadeUpLife(mapOf("search_phone" to """{"hits":[]}""")) }) {
        tap("Search")
        see("Search your life")
        write("quartzite")
        see("Nothing found")
    }

    @Test fun away() = picture("search-away", "Search", "This phone alone, with a matching setting.", Light, Dark) {
        tap("Search")
        see("Search your life")
        loseTheComputer()
        // The thread uncovered reads at once: no wait for its next half minute.
        tap("Life")
        see("Your computer isn’t answering", within = 60_000)
        tap("Search")
        write("Updates")
        see("Only results from this phone")
    }

    @Test fun project() = picture("search-project", "Project", "The goal, current situation and linked matters.", Light, Dark, life = ::life) {
        findLease()
        tapRow("New home")
        see("Arrange the move")
    }
}
