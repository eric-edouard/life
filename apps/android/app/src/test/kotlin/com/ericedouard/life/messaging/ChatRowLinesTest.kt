package com.ericedouard.life.messaging

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsView
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId

/** What a row says, on Life's own answers: the iPhone's `ChatRowLinesTests`. */
class ChatRowLinesTest {
    // Wednesday 9 December, 16:00 in Paris.
    private val now = Instant.parse("2026-12-09T15:00:00.000Z")
    private val clock = HisClock(ZoneId.of("Europe/Paris"), is24Hour = true)

    private fun read(name: String): ChatList = FakeLife().use { life ->
        life.answer = { File("../../../fixtures/wire/life/$name.json").readText() }
        val store = FakeLife.Memory(life.pair())
        runBlocking { LifeAPI(MCPClient(store), store.held!!.pairingId).readChatList(isArchived = false, isByPerson = false) }
    }

    @Test fun aRowSaysWhoWroteItsNewestOnlyWhereThatTellsSomething() {
        val one = read("read_chat_list").chats.single()
        assertEquals("😊 Sticker", one.previewLine)
        assertEquals("You: 😊 Sticker", one.copy(last = one.last.copy(fromMe = true)).previewLine)
        val (ben, group) = read("read_chat_list_merged").chats
        assertEquals("Cleo: Who's in for dinner?", group.previewLine)
        assertEquals("newest first", listOf("telegram", "whatsapp"), ben.networks)
        assertEquals(listOf("whatsapp"), group.networks)
        assertEquals("person:ben", ben.key)
        assertEquals("p_ben", ben.picture?.id)
        assertEquals(listOf("p_ben", "p_cleo"), group.picture?.stack)
    }

    @Test fun itsTimeIsTheHourTodayTheWeekdayThisWeekThenTheDay() {
        fun time(at: String) = clock.rowTime(Instant.parse(at), now)
        assertEquals("08:12", time("2026-12-09T07:12:00.000Z"))
        assertEquals("23:30 in Paris, yesterday", "Tue", time("2026-12-08T22:30:00.000Z"))
        assertEquals("Thu", time("2026-12-03T10:00:00.000Z"))
        assertEquals("2 Dec", time("2026-12-02T10:00:00.000Z"))
        assertEquals("3 Dec 2025", time("2025-12-03T10:00:00.000Z"))
    }

    @Test fun aMuteEndsWhenItSays() {
        val row = read("read_chat_list_archived").chats.single()
        assertTrue(row.isMuted(now))
        assertFalse(row.isMuted(Instant.parse("2026-12-10T09:00:00.000Z")))
        assertTrue(row.copy(marks = row.marks.copy(mutedUntil = "always")).isMuted(now))
        assertFalse(row.copy(marks = row.marks.copy(mutedUntil = null)).isMuted(now))
    }

    @Test fun talkBackReadsAWholeRow() {
        val (ben, group) = read("read_chat_list_merged").chats
        assertEquals("Ben, 10:20, Reacted ❤️ to your message, 1 unread, Telegram and WhatsApp", ben.spoken("10:20", isMuted = false))
        assertEquals("Ben, 10:20, On my way, 1 unread, Telegram and WhatsApp", ben.copy(reaction = null).spoken("10:20", isMuted = false))
        val marked = group.copy(marks = group.marks.copy(pinned = 1, markedUnread = true), picture = group.picture?.copy(more = 1))
        assertEquals("Dinner club, 09:00, Cleo: Who's in for dinner?, 3 people, Pinned, Muted, Unread, WhatsApp", marked.spoken("09:00", isMuted = true))
        val drafted = read("read_chat_list_draft_send").chats.single()
        assertTrue(drafted.spoken("12:40", isMuted = false).startsWith("Ben, 12:40, Draft: Perfect, see you there"))
    }

    @Test fun whoTypesIsNamedInAGroupAlone() {
        val (ben, group) = read("read_chat_list_merged").chats
        assertNull(group.typingLine(emptyList()))
        assertEquals("typing…", ben.typingLine(listOf("Ben")))
        assertEquals("Cleo is typing", group.typingLine(listOf("Cleo")))
        assertEquals("Ana, Ben and Cleo are typing", group.typingLine(listOf("Ana", "Ben", "Cleo")))
        assertEquals("Ben, 10:20, typing…, 1 unread, Telegram and WhatsApp", ben.spoken("10:20", isMuted = false, typing = "typing…"))
    }

    @Test fun aFilterTakesAPersonByAnyOfTheirNetworks() {
        val (ben, group) = read("read_chat_list_merged").chats
        val onlyTelegram = ChatListShape(isByPerson = true, sources = listOf("telegram"))
        assertTrue(onlyTelegram.takes(ben))
        assertFalse(onlyTelegram.takes(group))
        assertTrue(onlyTelegram.copy(sources = listOf("whatsapp")).takes(ben))
        assertTrue(ChatListShape().takes(group))
    }

    @Test fun aNetworkSaysOnlyWhatIsWrong() {
        fun notice(state: String, reads: Boolean = false, source: String = "telegram", why: String? = null) =
            ListedNetwork(source, networkName(source), state, why, reads).notice
        assertNull(notice("ready"))
        assertNull(notice("unknown"))
        assertNull("a word added later", notice("resting"))
        assertEquals("Telegram is signed out", notice("signed_out")?.first)
        assertEquals("Telegram isn’t connected" to "New messages may be missing here", notice("down"))
        assertEquals("Telegram is read only" to "You can still read your chats", notice("down", reads = true))
        assertEquals("The WhatsApp bridge stopped.", notice("down", source = "whatsapp", why = "The WhatsApp bridge stopped.")?.second)
    }

    @Test fun chatRowDecodesOpenInItsAppLink() {
        val row = read("read_chat_list").chats.single()
        assertEquals("Open in WhatsApp", row.open?.label)
        assertEquals("whatsapp", row.open?.url?.substringBefore(":"))
    }

    @Test fun reconnectActionChecksSignedOutCapabilityAccessAndPinCard() {
        val signedOut = ListedNetwork("whatsapp", "WhatsApp", state = "signed_out")
        val down = ListedNetwork("whatsapp", "WhatsApp", state = "down")
        val reconnectable = Integration(
            id = "network:whatsapp", name = "WhatsApp", group = "messaging",
            canReconnectFromPhone = true, state = Integration.State.Broken,
        )
        val notFromPhone = reconnectable.copy(canReconnectFromPhone = false)
        val needsFda = reconnectable.copy(
            requirements = listOf(Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)),
        )

        assertEquals(NetworkAction.Reconnect("whatsapp", "WhatsApp"), signedOut.reconnectAction(listOf(reconnectable), pinCardRef = null, view = null))
        assertEquals(NetworkAction.ShowPin("fix:signed-out/whatsapp", "WhatsApp"), signedOut.reconnectAction(listOf(reconnectable), pinCardRef = "fix:signed-out/whatsapp", view = null))
        // A permission comes before the PIN, and nothing opens before the settings are read.
        assertNull(signedOut.reconnectAction(listOf(needsFda), pinCardRef = "fix:signed-out/whatsapp", view = null))
        assertEquals("WhatsApp needs access", signedOut.noticeFor(listOf(needsFda))?.first)
        assertNull(signedOut.reconnectAction(listOf(notFromPhone), pinCardRef = null, view = null))
        assertNull(signedOut.reconnectAction(integrations = null, pinCardRef = null, view = null))
        // Existing PIN card still shows even before integrations have loaded.
        assertEquals(NetworkAction.ShowPin("fix:signed-out/whatsapp", "WhatsApp"), signedOut.reconnectAction(integrations = null, pinCardRef = "fix:signed-out/whatsapp", view = null))
        assertNull(down.reconnectAction(listOf(reconnectable), pinCardRef = null, view = null))
    }

    @Test fun aStoppedNetworkOffersTheStepOnlyItsComputerCanDo() {
        val access = "permission:full_disk_access"
        fun view(vararg steps: Pair<String, MacStep.Status>) = SettingsView(
            sections = emptyList(), settings = emptyList(),
            macSteps = steps.map { (id, status) -> MacStep(id, id, section = "host", status = status, canOpen = false) },
        )
        fun stepOf(network: ListedNetwork, held: Integration, view: SettingsView?, pin: String? = null) =
            (network.reconnectAction(listOf(held), pin, view) as? NetworkAction.ComputerStep)?.let { it.step.id to it.isAccess }

        // iMessage is no bridge: its integration is `source:imessage`.
        val imessage = ListedNetwork("imessage", "iMessage", state = "signed_out")
        val noAccess = Integration(
            id = "source:imessage", name = "iMessage", group = "messaging", state = Integration.State.Unknown,
            requirements = listOf(Integration.Requirement(kind = "permission", check = "full_disk_access", done = false)),
        )
        for (status in listOf(MacStep.Status.Needed, MacStep.Status.Broken, MacStep.Status.Waiting)) {
            assertEquals(access to true, stepOf(imessage, noAccess, view(access to status)))
        }
        for (status in listOf(MacStep.Status.Done, MacStep.Status.Unknown)) assertNull(stepOf(imessage, noAccess, view(access to status)))
        assertEquals("iMessage needs access", imessage.noticeFor(listOf(noAccess))?.first)
        assertNull("Windows has no such step", stepOf(imessage, noAccess, view()))
        val absent = noAccess.copy(storeAbsent = true)
        assertNull("no Messages library there: no permission reads it", stepOf(imessage, absent, view(access to MacStep.Status.Needed)))
        assertEquals("iMessage is signed out", imessage.noticeFor(listOf(absent))?.first)
        val unread = noAccess.copy(requirements = noAccess.requirements.map { it.copy(isUnread = true) })
        assertNull("a check that couldn't be read is no refusal", stepOf(imessage, unread, view(access to MacStep.Status.Needed)))
        assertEquals("iMessage is signed out", imessage.noticeFor(listOf(unread))?.first)

        // A network the phone can't sign in to has its own step there; a PIN and Reconnect keep their place.
        val line = ListedNetwork("line", "LINE", state = "signed_out")
        val keys = Integration(id = "network:line", name = "LINE", group = "messaging", setup = Integration.Setup.NeedsKeys)
        val both = view(access to MacStep.Status.Needed, "network:line" to MacStep.Status.Needed)
        assertEquals("network:line" to false, stepOf(line, keys, both))
        assertEquals(NetworkAction.ShowPin("fix:signed-out/line", "LINE"), line.reconnectAction(listOf(keys), "fix:signed-out/line", both))
        assertEquals(NetworkAction.Reconnect("line", "LINE"), line.reconnectAction(listOf(keys.copy(canReconnectFromPhone = true)), null, both))
        for (state in listOf("ready", "connecting", "down", "unknown")) assertNull(stepOf(imessage.copy(state = state), noAccess, both))
    }

    @Test fun chatInfoNetworksUsesFresherPageReachOverStaleHealthyList() {
        val t1 = Instant.parse("2026-12-09T15:00:00Z")
        val t2 = Instant.parse("2026-12-09T15:01:00Z")
        val healthyList = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready"))
        val signedOutPage = PageChat(
            ref = "chat:whatsapp|ben",
            name = "Ben",
            networkReach = NetworkReach(state = "signed_out", why = "Bridge signed out"),
        )
        val fromFreshPage = chatInfoNetworks(signedOutPage, pageLoadedAt = t2, listNetworks = healthyList, listLoadedAt = t1)
        assertEquals("signed_out", fromFreshPage.single().state)
        assertEquals("Bridge signed out", fromFreshPage.single().why)

        // When the list is absent (opened directly), page reach still drives the notice.
        val withoutList = chatInfoNetworks(signedOutPage, pageLoadedAt = t2, listNetworks = emptyList(), listLoadedAt = null)
        assertEquals("signed_out", withoutList.single().state)

        // When the list is newer than the page, the newer list status wins.
        val fromNewerList = chatInfoNetworks(signedOutPage, pageLoadedAt = t1, listNetworks = healthyList, listLoadedAt = t2)
        assertEquals("ready", fromNewerList.single().state)
    }
}
