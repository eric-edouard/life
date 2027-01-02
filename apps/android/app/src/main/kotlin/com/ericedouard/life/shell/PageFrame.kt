package com.ericedouard.life.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.pendantInShort
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.dictation.SaysFootRoom
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small

/** Provided by `MainActivity` so feature pages can render the shared ask composer without importing `thread/`. */
val LocalAskField = staticCompositionLocalOf<@Composable (
    app: App,
    from: AskedFrom,
    prompt: String,
    isSendBlocked: Boolean,
    onAnswerSubmitted: (() -> Unit)?,
    sent: () -> Unit,
) -> Unit> { error("MainActivity provides LocalAskField") }

/**
 * Every page of the app: its title with the way back (a tab's root: Pendant and Settings), its content, and the field
 * it keeps at the bottom. `under`: a line under the title. `about`: what a tap on the title opens, in words, and how. The content is given the room left inside the bars, the cutouts and the keyboard.
 */
@Composable
fun PageFrame(
    app: App, title: String, isRoot: Boolean = false, under: String? = null, about: Pair<String, () -> Unit>? = null,
    titleFace: (@Composable () -> Unit)? = null,
    actionsLeading: (@Composable RowScope.() -> Unit)? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
    field: (@Composable () -> Unit)? = null,
    content: @Composable (PaddingValues) -> Unit,
) {
    val brand = Brand.current
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(
                        if (about == null) Modifier else Modifier.clickable(onClickLabel = about.first, role = Role.Button, onClick = about.second),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        titleFace?.invoke()
                        Column {
                            Text(title, Modifier.semantics { heading() }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = if (under == null) LocalTextStyle.current else heading(brand.ink))
                            if (under != null) Text(under, maxLines = 1, overflow = TextOverflow.Ellipsis, style = small(brand.muted))
                        }
                    }
                },
                navigationIcon = {
                    if (!isRoot) {
                        IconButton(app.pages::back) { Icon(painterResource(R.drawable.ic_back), contentDescription = "Back") }
                    }
                },
                actions = {
                    actionsLeading?.invoke(this)
                    if (isRoot) PhoneActions(app)
                    actions?.invoke(this)
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = brand.page, scrolledContainerColor = brand.page),
            )
        },
        bottomBar = {
            if (field != null) {
                Box(
                    // Filled: the page scrolls behind it.
                    Modifier.fillMaxWidth().background(brand.page)
                        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)),
                    contentAlignment = Alignment.Center,
                ) { Box(Modifier.widthIn(max = READING_WIDTH)) { field() } }
            }
        },
        contentWindowInsets = WindowInsets.safeDrawing,
    ) { padding ->
        SaysFootRoom(padding.calculateBottomPadding())
        Box(Modifier.fillMaxSize().consumeWindowInsets(padding)) {
            content(padding)
            val topInset = padding.calculateTopPadding()
            if (topInset > 0.dp) {
                Box(
                    Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = topInset)
                        .fillMaxWidth()
                        .height(EDGE_SCRIM_HEIGHT)
                        .background(Brush.verticalGradient(listOf(brand.page, Color.Transparent))),
                )
            }
            val bottomInset = padding.calculateBottomPadding()
            if (bottomInset > 0.dp) {
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = bottomInset)
                        .fillMaxWidth()
                        .height(EDGE_SCRIM_HEIGHT)
                        .background(Brush.verticalGradient(listOf(Color.Transparent, brand.page))),
                )
            }
        }
    }
}

/** The pendant once one is paired here or held by another paired phone, and Settings, one tap from every tab. */
@Composable
private fun PhoneActions(app: App) {
    val brand = Brand.current
    val place = pendantPlace(app)
    if (place !is ReportedPendant.Place.None) {
        val tone: Color
        val words: String
        when (place) {
            is ReportedPendant.Place.Elsewhere -> {
                val reportedState by app.store.reportedPendant.state.collectAsStateWithLifecycle()
                val now = System.currentTimeMillis()
                val facts = place.reported.facts(
                    now,
                    isHostAway = reportedState.isHostAway || app.thread.outOfReachReason != null,
                )
                tone = if (facts.isRecording == true) brand.ok else brand.muted
                words = ReportedPendant.stateLine(facts, now)
            }
            ReportedPendant.Place.Here -> {
                val pendant = pendantInShort(app)
                tone = if (pendant.needsHim) brand.flag else if (pendant.isOn) brand.ok else brand.muted
                words = pendant.words
            }
            ReportedPendant.Place.None -> return
        }
        IconButton({ app.pages.open(PendantPage) }, Modifier.semantics { stateDescription = words }) {
            Icon(painterResource(R.drawable.ic_pendant), contentDescription = "Pendant", tint = tone)
        }
    }
    IconButton({ app.openSettingsHome() }) {
        Icon(painterResource(R.drawable.ic_settings), contentDescription = "Settings", tint = brand.ink)
    }
}

/** A page's content in one scrolling column, no wider than reads well, centred on a wide screen. */
@Composable
fun ScrollingColumn(padding: PaddingValues, content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(padding), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = LocalDesign.current[DesignBasic.Gutter].dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp), content = content,
        )
    }
}

val READING_WIDTH = 640.dp
private val EDGE_SCRIM_HEIGHT = 16.dp
