package com.ericedouard.life.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.PersonNow
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.messaging.rowTime
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.time.Instant

/** The ways to reach them, a round button per app in Life's order, with when it was last used; several accounts are its menu.
 * An organization with no way in shows its people instead. */
@Composable
internal fun ReachRow(app: App, read: PersonNow) {
    val open = LocalOpenLink.current
    val clock = hisClock()
    fun lastUsed(account: PersonNow.Account) = account.lastAt?.let { clock.rowTime(it, Instant.now()) }
    // A chat Life's own Messaging holds is pushed over their page, as anything opened from it.
    val reach = { account: PersonNow.Account ->
        val link = LinkAction.of(account.open.url)
        if (link is LinkAction.Open) app.openRef(link.ref) else open(account.open.url)
    }
    val apps = read.reach.filter { it.accounts.isNotEmpty() }
    if (apps.isEmpty() && read.people.isEmpty()) return
    FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Arrangement.spacedBy(12.dp)) {
        for (way in apps) {
            var isChoosing by remember(way.network) { mutableStateOf(false) }
            val newest = way.accounts.first()
            Box {
                RoundButton(
                    way.label, lastUsed(newest), listOfNotNull(way.label, newest.title ?: newest.handle, lastUsed(newest)?.let { "last used $it" }).joinToString(", "),
                    onClick = { if (way.accounts.size == 1) reach(newest) else isChoosing = true },
                ) { NetworkDisc(way.network, 48.dp) }
                DropdownMenu(isChoosing, { isChoosing = false }, containerColor = Brand.current.card) {
                    for (account in way.accounts) {
                        DropdownMenuItem(
                            text = {
                                Column {
                                    BasicText(account.title ?: account.handle, style = body(Brand.current.ink))
                                    val more = listOfNotNull(account.handle.takeIf { account.title != null }, lastUsed(account)).joinToString(" · ")
                                    if (more.isNotEmpty()) BasicText(more, style = small(Brand.current.muted))
                                }
                            },
                            onClick = { isChoosing = false; reach(account) },
                        )
                    }
                }
            }
        }
        if (apps.isEmpty()) {
            for (member in read.people) {
                RoundButton(member.party.name, member.line, "${member.party.name}, ${member.line}", { app.pages.open(PersonPage(member.party.ref, member.party.name)) }) {
                    PartyFace(app, member.party, 48.dp)
                }
            }
        }
    }
}

/** A round button, its name and a muted note under it; the whole column takes the tap, and TalkBack reads `says`. */
@Composable
private fun RoundButton(name: String, note: String?, says: String, onClick: () -> Unit, circle: @Composable () -> Unit) {
    val brand = Brand.current
    Column(
        Modifier.clip(RoundedCornerShape(Brand.block)).clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = says }.widthIn(min = 72.dp, max = 120.dp).padding(4.dp),
        Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
    ) {
        circle()
        Said(name, brand.ink)
        note?.let { Said(it, brand.muted) }
    }
}

@Composable
private fun Said(words: String, color: Color) =
    BasicText(words, style = small(color).copy(textAlign = TextAlign.Center))

/** A network's mark in a quiet disc; a call and mail have an icon of their own. */
@Composable
private fun NetworkDisc(network: String, size: Dp) {
    val brand = Brand.current
    Box(Modifier.size(size).background(brand.tint, CircleShape), Alignment.Center) {
        val icon = when (network) { "call" -> R.drawable.ic_phone; "mail" -> R.drawable.ic_mail; else -> null }
        if (icon != null) Icon(painterResource(icon), contentDescription = null, Modifier.size(size / 2), tint = brand.ink)
        else NetworkMark(network, Modifier.size(size / 2))
    }
}

/** The faces an answer shows (a `pictures` block), each opening their page. One Life has no page for is left out. */
@Composable
fun PicturesBlock(app: App, refs: List<String>) {
    val people = remember(refs) { refs.mapNotNull(People::pageOf).distinct().take(FACES) }
    var problem by remember(people) { mutableStateOf<String?>(null) }
    var attempt by remember(people) { mutableIntStateOf(0) }
    LaunchedEffect(people, attempt) {
        var failed: String? = null
        people.filter { app.people[it] == null }.forEach { failed = app.people.read(it) ?: failed }
        problem = failed
    }
    problem?.let {
        QuietNote("Not every face could be read. $it")
        Pill("Try again", primary = false) { attempt++ }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        people.mapNotNull { app.people[it]?.party }.forEach { party ->
            RoundButton(party.name, note = null, says = party.name, onClick = { app.pages.open(PersonPage(party.ref, party.name)) }) {
                PartyFace(app, party, 64.dp)
            }
        }
    }
}

/** Whom a card asks about, as their network shows them: Life may not know them yet. */
@Composable
fun NetworkIdentityRow(app: App, identity: RequestForOwner.NetworkIdentity) {
    val brand = Brand.current
    val open = LocalOpenLink.current
    val name = identity.shownName?.trim()?.ifEmpty { null } ?: identity.party?.name?.trim()?.ifEmpty { null }
    val network = identity.network
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            when {
                identity.party != null -> PartyFace(app, identity.party, 48.dp)
                name == null && network != null -> NetworkDisc(network.lowercase(), 48.dp)
                else -> Face(name.orEmpty(), isOrganization = false, picture = null, size = 48.dp)
            }
            Column(Modifier.weight(1f)) {
                BasicText(name ?: identity.handle?.trim()?.ifEmpty { null } ?: "Unknown sender", style = heading(brand.ink))
                val line = listOfNotNull(network, identity.handle.takeIf { name != null }).joinToString(" · ")
                if (line.isNotEmpty()) BasicText(line, style = small(brand.muted))
            }
        }
        identity.openUrl?.let { url ->
            Pill("Open in ${if (network.equals("imessage", ignoreCase = true)) "Messages" else network ?: "chat"}", primary = false) { open(url) }
        }
    }
}

/** An answer shows a few faces: a block naming more reads no more than these. */
private const val FACES = 20
