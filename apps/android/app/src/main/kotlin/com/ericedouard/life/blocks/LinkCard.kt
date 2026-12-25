package com.ericedouard.life.blocks

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import java.net.URI

/**
 * Host/path matching for branded link cards (`LinkHost.swift`, row A084).
 * Matches only the link's own host (and optional `/path` boundary), never query strings or spoofed suffixes
 * (`https://evil.example/?u=paypal.com` and `https://paypal.com.evil.example` both return false).
 */
object LinkHost {
    data class Kind(
        val hosts: List<String>,
        val name: String,
        val background: Long,
        val foreground: Long,
        val letter: String,
        val drawable: Int? = null,
    )

    val kinds: List<Kind> = listOf(
        Kind(listOf("maps.app.goo.gl", "maps.google.com", "maps.google.fr", "google.com/maps", "goo.gl/maps"), "Google Maps", 0xFF34A853, 0xFFFFFFFF, "G"),
        Kind(listOf("maps.apple.com"), "Apple Maps", 0xFFFFFFFF, 0xFF0A84FF, "A"),
        Kind(listOf("doctolib.fr", "doctolib.de", "doctolib.it", "doctolib.com"), "Doctolib", 0xFF107ACA, 0xFFFFFFFF, "d"),
        Kind(listOf("calendly.com"), "Calendly", 0xFF006BFF, 0xFFFFFFFF, "C"),
        Kind(listOf("planity.com"), "Planity", 0xFF000000, 0xFFFFFFFF, "P"),
        Kind(listOf("paypal.com", "paypal.me"), "PayPal", 0xFF003087, 0xFFFFFFFF, "P"),
        Kind(listOf("lydia-app.com", "lydia.me"), "Lydia", 0xFF0080FF, 0xFFFFFFFF, "L"),
        Kind(listOf("kplus"), "K PLUS", 0xFF00A950, 0xFFFFFFFF, "K"),
        Kind(listOf("revolut.com", "revolut.me", "revolut"), "Revolut", 0xFFFFFFFF, 0xFF000000, "R"),
        Kind(listOf("wise.com"), "Wise", 0xFF9FE870, 0xFF163300, "W"),
        Kind(listOf("tmn.app.link", "truemoney.com"), "TrueMoney", 0xFFFF6A13, 0xFFFFFFFF, "T"),
        Kind(listOf("dhl.com", "dhl.de", "dhl.fr"), "DHL", 0xFFFFCC00, 0xFFD40511, "DHL"),
        Kind(listOf("fedex.com"), "FedEx", 0xFF4D148C, 0xFFFFFFFF, "F"),
        Kind(listOf("meet.google.com"), "Google Meet", 0xFF00AC47, 0xFFFFFFFF, "M"),
        Kind(listOf("zoom.us"), "Zoom", 0xFF0B5CFF, 0xFFFFFFFF, "Z"),
        Kind(listOf("drive.google.com", "docs.google.com"), "Google Drive", 0xFFFFBA00, 0xFF0066DA, "D"),
        Kind(listOf("airbnb.com", "airbnb.fr"), "Airbnb", 0xFFFF385C, 0xFFFFFFFF, "a"),
        Kind(listOf("booking.com"), "Booking.com", 0xFF003580, 0xFFFFFFFF, "B"),
        Kind(listOf("instagram.com", "ig.me"), "Instagram", 0xFFD62976, 0xFFFFFFFF, "I"),
        Kind(listOf("youtube.com", "youtu.be"), "YouTube", 0xFFFF0000, 0xFFFFFFFF, "Y"),
        Kind(listOf("testflight.apple.com", "apps.apple.com"), "App Store", 0xFF0D84FF, 0xFFFFFFFF, "A"),
        Kind(listOf("ride.bolt.eu", "bolt.eu"), "Bolt", 0xFF34D186, 0xFFFFFFFF, "B"),
        Kind(listOf("grab.com"), "Grab", 0xFF00B14F, 0xFFFFFFFF, "G"),
        Kind(listOf("github.com"), "GitHub", 0xFF24292F, 0xFFFFFFFF, "G", drawable = R.drawable.ic_github),
        Kind(listOf("t3.codes"), "T3 Code", 0xFF262930, 0xFFFFF8EA, "T3"),
    )

    fun matches(rawUrl: String, entry: String): Boolean {
        val uri = runCatching { URI(rawUrl.trim()) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "https" && scheme != "http") return false
        val host = uri.host?.lowercase() ?: return false
        val parts = entry.split("/", limit = 2)
        val name = parts.firstOrNull()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        if (host != name && !host.endsWith(".$name")) return false
        if (parts.size < 2) return true
        val path = uri.path?.lowercase().orEmpty()
        val wanted = parts[1].lowercase()
        return path == "/$wanted" || path.startsWith("/$wanted/")
    }

    fun kindOf(rawUrl: String): Kind {
        val uri = runCatching { URI(rawUrl.trim()) }.getOrNull()
        val scheme = uri?.scheme?.lowercase()
        val known = kinds.firstOrNull { kind ->
            kind.hosts.any { entry -> matches(rawUrl, entry) || (scheme != null && scheme == entry) }
        }
        if (known != null) return known
        val host = (uri?.host ?: "link").removePrefix("www.")
        val letter = host.take(1).uppercase().ifEmpty { "L" }
        return Kind(emptyList(), host, 0xFF2A2B31, 0xFFFFF8EA, letter)
    }

    /** Quiet inline open wording for bare external URLs (e.g. Matter History): "Open in T3 Code" or "Open example.org". */
    fun openLabel(rawUrl: String): String {
        val kind = kindOf(rawUrl)
        if (kind.hosts.isNotEmpty()) return "Open in ${kind.name}"
        return if (kind.name == "link") "Open link" else "Open ${kind.name}"
    }

    /** Returns the URL if `markdown` is a single standalone `http`/`https` link line; else null. */
    fun standaloneWebLink(markdown: String): String? {
        val trimmed = markdown.trim()
        if ('\n' in trimmed || ' ' in trimmed || '\t' in trimmed) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if ((scheme != "https" && scheme != "http") || uri.host.isNullOrBlank()) return null
        return trimmed
    }
}

/**
 * Quiet link card showing the destination's mark, plain site name, and optional title/fact/line (`LinkCard.swift`,
 * row A084). No borders; opens the URL in the system browser / handler app.
 */
@Composable
fun LinkCard(
    url: String,
    modifier: Modifier = Modifier,
    title: String? = null,
    keyFact: String? = null,
    line: String? = null,
) {
    val brand = Brand.current
    val open = LocalOpenLink.current
    val kind = remember(url) { LinkHost.kindOf(url) }
    val label = "Open " + listOfNotNull(title, keyFact, line, kind.name).filter { it.isNotBlank() }.joinToString(", ")

    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(Brand.block))
            .background(brand.card)
            .clickable(role = Role.Button) { open(url) }
            .semantics(mergeDescendants = true) { contentDescription = label }
            .padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(Color(kind.background)),
            contentAlignment = Alignment.Center,
        ) {
            if (kind.drawable != null) {
                Icon(
                    painterResource(kind.drawable),
                    contentDescription = null,
                    tint = Color(kind.foreground),
                    modifier = Modifier.size(22.dp),
                )
            } else {
                BasicText(
                    kind.letter,
                    style = body(Color(kind.foreground)).copy(fontWeight = FontWeight.Bold),
                    maxLines = 1,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(kind.name, style = small(brand.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
            title?.let { BasicText(it, style = heading(brand.ink), maxLines = 2, overflow = TextOverflow.Ellipsis) }
            keyFact?.let { BasicText(it, style = heading(brand.ink), maxLines = 1) }
            line?.let { BasicText(it, style = body(brand.ink), maxLines = 3, overflow = TextOverflow.Ellipsis) }
        }
        Icon(
            painterResource(R.drawable.ic_open),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = brand.muted,
        )
    }
}
