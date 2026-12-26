package com.ericedouard.life.settings.networks

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URLDecoder

/**
 * Pure Kotlin navigation boundary, passkey/probe scripts, and embedded-browser error rules for Order C2
 * (`work-orders.md` C2, `BridgeSignInPage.swift`). Zero Android imports so every security check runs on JVM.
 */
object SiteSignInPolicy {
    private const val META_SITE = "meta"
    private val META_DOMAINS = setOf("instagram.com", "facebook.com", "messenger.com", "meta.com")
    private val BLOCKED_SUFFIXES = listOf(".localhost", ".local", ".internal", ".arpa")

    /** Extracts a normalized public `https:` host from `rawUrl`; null for non-https, local/private/IP hosts or credentials. */
    fun publicHttpsHost(rawUrl: String?): String? {
        val trimmed = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val url = trimmed.toHttpUrlOrNull() ?: return null
        if (!url.isHttps) return null
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) return null
        val host = url.host.lowercase().trimEnd('.')
        if (host.isEmpty() || '.' !in host || ':' in host) return null
        if (host == "localhost" || BLOCKED_SUFFIXES.any { host.endsWith(it) }) return null
        // Numeric TLD covers IPv4 literals (127.0.0.1, 10.0.0.1, 192.168.x.x, 169.254.x.x, 0.0.0.0, etc.).
        if (host.substringAfterLast('.').all { it.isDigit() }) return null
        return host
    }

    /** Whether `rawUrl` is a public `https:` URL (used for subresources and start URL validation). */
    fun isPublicHttps(rawUrl: String?): Boolean = publicHttpsHost(rawUrl) != null

    /**
     * Site identity for `host`: strips `www.`, grouping Instagram, Facebook, Messenger and Meta as one (`"meta"`).
     */
    fun siteKey(host: String): String {
        val normalized = host.lowercase().trimEnd('.').removePrefix("www.")
        return if (META_DOMAINS.any { normalized == it || normalized.endsWith(".$it") }) META_SITE else normalized
    }

    /**
     * Main-frame navigation boundary: allows ONLY public `https:` URLs on the step's site (same host without `www.`,
     * its subdomains, or any domain in the Meta family when the step starts on Instagram/Facebook/Messenger/Meta).
     */
    fun isAllowedMainFrame(candidateUrl: String?, stepUrl: String): Boolean {
        val stepHost = publicHttpsHost(stepUrl) ?: return false
        val candidateHost = publicHttpsHost(candidateUrl) ?: return false
        val stepSite = siteKey(stepHost)
        val candidateSite = siteKey(candidateHost)
        return if (stepSite == META_SITE) candidateSite == META_SITE
        else candidateSite == stepSite || candidateSite.endsWith(".$stepSite")
    }

    /** Whether the WebView should use desktop viewport to match a bridge's desktop `userAgent` (`BridgeSignInPage.swift`). */
    fun prefersDesktopContent(userAgent: String?): Boolean {
        if (userAgent.isNullOrEmpty()) return false
        val lower = userAgent.lowercase()
        return "mobile" !in lower && "iphone" !in lower && "android" !in lower
    }

    /**
     * Passkeys don't work inside an isolated WebView: hides `PublicKeyCredential` and rejects `publicKey`
     * `navigator.credentials` calls with `NotSupportedError` so sites fall back to password or code (`BridgeSignInPage.swift`).
     */
    val NO_PASSKEYS_SCRIPT: String = """
        (() => {
          try {
            if (!delete window.PublicKeyCredential) {
              Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true });
            }
          } catch (e) {}
          try {
            const creds = navigator.credentials;
            const target = creds && (Object.getPrototypeOf(creds) || creds);
            if (target) {
              for (const m of ['get', 'create']) {
                const orig = target[m];
                if (typeof orig === 'function') {
                  Object.defineProperty(target, m, {
                    configurable: true,
                    writable: true,
                    value: function (opts) {
                      if (opts && opts.publicKey) {
                        if (m === 'get' && (opts.mediation === 'conditional' || opts.mediation === 'silent')) {
                          return Promise.resolve(null);
                        }
                        return Promise.reject(
                          new DOMException('Passkeys are not supported in this window.', 'NotSupportedError'));
                      }
                      return orig.apply(this, arguments);
                    },
                  });
                }
              }
            }
          } catch (e) {}
        })();
    """.trimIndent()

    /**
     * Builds the poll script evaluated every 500 ms via `evaluateJavascript` (zero `addJavascriptInterface` bridge).
     * Reads requested `localStorage` keys and runs `extractJs` (stashing async Promise results in a non-enumerable
     * per-session slot for the next tick).
     */
    fun probeScript(localStorageNames: List<String>, extractJs: String?, slot: String): String {
        val namesJson = Json.encodeToString(localStorageNames.distinct())
        val slotJson = Json.encodeToString(slot)
        val extractBlock = if (extractJs.isNullOrBlank()) {
            ""
        } else {
            """
            try {
              const slotKey = $slotJson;
              const pendKey = slotKey + '_p';
              if (window[slotKey] && typeof window[slotKey] === 'object') {
                Object.assign(extracted, window[slotKey]);
              }
              if (!window[pendKey]) {
                const raw = ($extractJs);
                const val = typeof raw === 'function' ? raw() : raw;
                if (val && typeof val.then === 'function') {
                  Object.defineProperty(window, pendKey, { value: true, configurable: true, writable: true, enumerable: false });
                  Promise.resolve(val).then(
                    (res) => {
                      if (res && typeof res === 'object') {
                        Object.defineProperty(window, slotKey, { value: res, configurable: true, writable: true, enumerable: false });
                      }
                      window[pendKey] = false;
                    },
                    () => { window[pendKey] = false; }
                  );
                } else if (val && typeof val === 'object') {
                  Object.assign(extracted, val);
                }
              }
            } catch (_) {}
            """.trimIndent()
        }
        return """
            (() => {
              const ls = {};
              const extracted = {};
              try {
                for (const n of $namesJson) {
                  const v = localStorage.getItem(n);
                  if (v !== null && v !== '') ls[n] = String(v);
                }
              } catch (_) {}
              $extractBlock
              return { localStorage: ls, extracted };
            })();
        """.trimIndent()
    }

    data class ProbeResult(
        val localStorage: Map<String, String> = emptyMap(),
        val extracted: Map<String, String> = emptyMap(),
    )

    /** Parses the JSON returned by `evaluateJavascript(probeScript(...))`. Never logs or throws on malformed output. */
    fun parseProbeResult(raw: String?): ProbeResult {
        if (raw.isNullOrBlank() || raw == "null") return ProbeResult()
        val obj = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return ProbeResult()
        return ProbeResult(
            localStorage = stringMap(obj["localStorage"] as? JsonObject),
            extracted = stringMap(obj["extracted"] as? JsonObject),
        )
    }

    private fun stringMap(obj: JsonObject?): Map<String, String> {
        if (obj == null) return emptyMap()
        return buildMap {
            for ((k, v) in obj) {
                if (v is JsonNull) continue
                val text = (v as? JsonPrimitive)?.content?.takeIf { it.isNotEmpty() } ?: continue
                put(k, text)
            }
        }
    }

    /** Copy shown when a network blocks embedded WebViews (e.g. HTTP 403 or `disallowed_useragent`). */
    fun embeddedRefusedMessage(networkName: String): String =
        "$networkName doesn’t allow signing in inside this app. Sign in on your computer."

    /** Copy shown when a page attempts to leave the network's allowed site. */
    fun offSiteMessage(networkName: String): String =
        "$networkName sign-in tried to open another site, so it stopped. Sign in on your computer."

    /** Copy shown when the phone's WebView lacks `MULTI_PROFILE` or `DELETE_BROWSING_DATA`. */
    fun unsupportedProfileMessage(networkName: String): String =
        "This phone’s browser can’t isolate $networkName sign-in yet. Sign in on your computer."

    /** Copy shown above the embedded sign-in page (matches `NetworkSignIn.swift` + `NetworkSignInStage.webPassword`). */
    fun passwordNote(networkName: String): String =
        "Your password goes to $networkName, not to Life. Life then uses that sign-in to read your chats and send what you approve. " +
            "Type it, or use a code sent to your phone: autofill and passkeys don’t work here."

    /** Whether a main-frame URL or error string signals an embedded-WebView refusal. */
    fun isEmbeddedRefusal(url: String?, httpStatus: Int? = null): Boolean {
        if (httpStatus == 403) return true
        val lower = url.orEmpty().lowercase()
        return "disallowed_useragent" in lower || "error=access_denied" in lower
    }
}

/**
 * In-memory capture buffer for a `cookies` sign-in step (1:1 port of `BridgeSignInCatch.swift`).
 * Never written to disk and never logs captured values.
 */
class SiteSignInCatch {
    sealed interface Answers {
        data object Waiting : Answers
        data class Ready(val values: Map<String, String>) : Answers
    }

    data class Cookie(val name: String, val domain: String, val value: String) {
        override fun toString(): String = "Cookie($name, $domain, redacted)"
    }

    data class Request(val url: String, val headers: Map<String, String>, val body: String? = null) {
        override fun toString(): String = "Request($url, redacted)"
    }

    var cookies: List<Cookie> = emptyList()
    var localStorage: Map<String, String> = emptyMap()
    val requests: MutableList<Request> = mutableListOf()
    var extracted: Map<String, String> = emptyMap()

    fun clear() {
        cookies = emptyList()
        localStorage = emptyMap()
        requests.clear()
        extracted = emptyMap()
    }

    /** Resolves all fields for `step`; returns [Answers.Waiting] while any required field is still missing. */
    fun answers(step: SignInStep.Site): Answers {
        val values = LinkedHashMap<String, String>()
        for (field in step.fields) {
            val found = nonEmpty(extracted[field.id])
                ?: field.sources.firstNotNullOfOrNull { valueOf(it) }
            if (found != null) {
                values[field.id] = found
            } else if (field.required) {
                return Answers.Waiting
            }
        }
        return Answers.Ready(values)
    }

    private fun valueOf(source: SignInStep.CookieSource): String? = when (source.type) {
        SignInStep.CookieSource.Kind.Cookie ->
            cookies.lastOrNull { c ->
                c.name == source.name && isDomain(c.domain, source.cookieDomain) && c.value.isNotEmpty()
            }?.value
        SignInStep.CookieSource.Kind.LocalStorage -> nonEmpty(localStorage[source.name])
        SignInStep.CookieSource.Kind.RequestHeader ->
            requests.asReversed().firstNotNullOfOrNull { req ->
                if (!matches(req.url, source.requestUrlRegex)) null
                else req.headers.entries.firstOrNull { it.key.equals(source.name, ignoreCase = true) }?.value?.let(::nonEmpty)
            }
        SignInStep.CookieSource.Kind.RequestBody ->
            requests.asReversed().firstNotNullOfOrNull { req ->
                if (!matches(req.url, source.requestUrlRegex)) null
                else req.body?.let { field(source.name, it) }
            }
        SignInStep.CookieSource.Kind.Special -> nonEmpty(extracted[source.name])
        SignInStep.CookieSource.Kind.Unknown -> null
    }

    companion object {
        private fun nonEmpty(value: String?): String? = value?.takeIf { it.isNotEmpty() }

        /** Whether cookie `domain` matches an optional `wanted` domain (with or without leading dot, across subdomains). */
        fun isDomain(domain: String, wanted: String?): Boolean {
            if (wanted == null) return true
            val have = domain.lowercase().trimStart('.')
            val want = wanted.lowercase().trimStart('.')
            return have == want || want.endsWith(".$have") || have.endsWith(".$want")
        }

        /** Whether `url` matches an optional regex `pattern` (`null` matches everything; invalid regex matches nothing). */
        fun matches(url: String, pattern: String?): Boolean {
            if (pattern == null) return true
            val regex = runCatching { Regex(pattern) }.getOrNull() ?: return false
            return regex.containsMatchIn(url)
        }

        /** Whether a request to `url` should be buffered for `step` (only `request_header` / `request_body` sources). */
        fun shouldCaptureRequest(url: String, step: SignInStep.Site): Boolean =
            step.fields.any { field ->
                field.sources.any { source ->
                    (source.type == SignInStep.CookieSource.Kind.RequestHeader ||
                        source.type == SignInStep.CookieSource.Kind.RequestBody) &&
                        matches(url, source.requestUrlRegex)
                }
            }

        /** Extracts a non-empty named field from a JSON or URL-encoded form request body. */
        fun field(name: String, inBody: String): String? {
            runCatching {
                val obj = Json.parseToJsonElement(inBody) as? JsonObject
                val elem = obj?.get(name)
                if (elem != null && elem !is JsonNull) {
                    val value = (elem as? JsonPrimitive)?.content
                    if (!value.isNullOrEmpty()) return value
                }
            }
            for (pair in inBody.split('&')) {
                val eq = pair.indexOf('=')
                if (eq <= 0) continue
                val key = decodeForm(pair.substring(0, eq))
                if (key == name) {
                    val value = decodeForm(pair.substring(eq + 1))
                    if (value.isNotEmpty()) return value
                }
            }
            return null
        }

        /** Parses an Android `CookieManager.getCookie(url)` header string (`"k1=v1; k2=v2"`) for `domain`. */
        fun parseCookieHeader(header: String?, domain: String): List<Cookie> {
            if (header.isNullOrBlank()) return emptyList()
            val cleanDomain = domain.lowercase().trimStart('.')
            return header.split(';').mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq <= 0) return@mapNotNull null
                val name = part.substring(0, eq).trim()
                val value = part.substring(eq + 1).trim()
                if (name.isEmpty() || value.isEmpty()) null else Cookie(name, cleanDomain, value)
            }
        }

        /** URLs to query in `CookieManager.getCookie(url)` so both current-page and domain-scoped cookies are read. */
        fun cookieQueryUrls(currentUrl: String?, step: SignInStep.Site): List<Pair<String, String>> = buildList {
            val seen = mutableSetOf<String>()
            fun addHost(url: String, host: String) {
                if (seen.add(url)) add(url to host)
            }
            currentUrl?.let { u -> SiteSignInPolicy.publicHttpsHost(u)?.let { h -> addHost(u, h) } }
            SiteSignInPolicy.publicHttpsHost(step.url)?.let { h -> addHost("https://$h/", h) }
            for (field in step.fields) {
                for (source in field.sources) {
                    if (source.type != SignInStep.CookieSource.Kind.Cookie) continue
                    val rawDomain = source.cookieDomain?.trim()?.trimStart('.')?.lowercase()?.takeIf { it.isNotEmpty() } ?: continue
                    val candidate = "https://$rawDomain/"
                    SiteSignInPolicy.publicHttpsHost(candidate)?.let { h -> addHost(candidate, h) }
                }
            }
        }

        private fun decodeForm(raw: String): String =
            runCatching { URLDecoder.decode(raw, Charsets.UTF_8.name()) }.getOrDefault(raw)
    }
}
