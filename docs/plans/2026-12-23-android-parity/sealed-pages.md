# Sealed pages on Android (A094, A177): design, not built yet

WIP, 23 Dec 2026. Branch `t3/android-sealed-pages`, on top of #5119. Strict review. Delete this file once the code says it.
From reading Chromium's main and androidx.webkit 1.18.0's sources; nothing here has been run.

## What Chromium does that the iPhone's design does not cover
- `<link rel=preconnect>` and `<link rel=dns-prefetch>` go straight to the network context: past the CSP, `shouldInterceptRequest` and
  `blockNetworkLoads`. WebView leaves DNS prefetch on (`dns_prefetching_enabled = true`, no override in `aw_settings.cc`), so a page could
  leak words in a host's name. Whether WebKit does the same is not checked.
- `blockNetworkLoads` does not stop the app's own intercepted page (`ShouldBlockURL` refuses only ftp for it).

## Walls
1. **Every connection goes to a dead proxy**: `ProxyController` (androidx.webkit 1.18.0), rule `127.0.0.1:9` (no app may hold a port under 1024),
   `removeImplicitRules()` so the loopback is covered too. Process-wide, WebViews only. The page loads only after its listener ran. No
   `PROXY_OVERRIDE`: plain words. It does not cover a `dns-prefetch`, hence wall 3.
2. **The page is served by the app**: a made-up `https://visual.invalid/` answered in `shouldInterceptRequest`, so the policy is an HTTP header: the
   iPhone's CSP plus `sandbox allow-scripts; frame-src 'none'; worker-src 'none'; require-trusted-types-for 'script'; trusted-types default`, and
   `X-DNS-Prefetch-Control: off`. Every other request is answered empty; `shouldOverrideUrlLoading` always returns true.
3. **No link, meta, base, frame, iframe, fencedframe, object, embed or portal element**, written or made by script:
   - Kotlin on the fragment, and a default Trusted Types policy on script's HTML: `<` before such a name (`/` and any `prefix:` allowed) becomes `< `
     (a space, so `i<base` in a script still means the same).
   - `createElement` and `createElementNS` (local name after `:`) give a `span` for them, non-configurable, through a captured `Reflect.apply`, with
     `String.prototype` and `RegExp.prototype` frozen, else the page patches them and walks through.
   - Killed, each a way round: `document.write`/`writeln` (chunks join after the check), `DOMParser` (XML entities), `DOMImplementation.createDocument`,
     `XSLTProcessor`, `customElements` and `CustomElementRegistry`, every method named `*HTML*` but `insertAdjacentHTML`.
4. **WebRTC and media**: every `RTC*`/`webkitRTC*` name on `window`, and `mediaDevices`, `getUserMedia`, `webkitGetUserMedia`, `sendBeacon` on
   `Navigator.prototype` (on the instance alone, the prototype's getter still answers).

Walls 3 and 4 are one inline script, first in the app's own `<head>`; if it throws it calls `window.stop()` and the words show. With no frames there is
no second realm, so `addDocumentStartJavaScript` is not needed. **To say to the orchestrator:** the approved text said "in every frame".

Settings: no file or content access, no DOM storage, no geolocation, `LOAD_NO_CACHE`, `safeBrowsingEnabled = false`, `textZoom = 100`. To propose
before using: `android.webkit.WebView.MetricsOptOut` in the manifest, and the exact SECURITY.md words.

## Drawing
- `AndroidView`, WRAP_CONTENT (WebView measures itself, no script), 44 to 2400 dp. Until loaded with a height: a still card at the height last seen, else 460 dp.
- Words instead (`fallback`): WebView older than 123 (`light-dark()`), no proxy override, TalkBack on, not drawn after 10 s in front, or a second renderer
  death (`onRenderProcessGone` returns true, one reload). Giving up also terminates the renderer: every WebView shares it.
- Dark and text scale change by the iPhone's `themeUpdateScript`, no reload. The iPhone's `brandCSS` and CSP copied, a unit test comparing them to the
  Swift file (declared in the build's test inputs).
- A tap: on the navigation to `life:<ref>`, open it once if a native single tap just happened, `requestFocusNodeHref` gives the same address, and the
  decoded ref is in `refs`. No bridge. `AnswerWords`' in-place opening is to be shared with the visual, as the iPhone's `handleLink` is.

## Emulator test, before any claim
The real app on `MadeUpLife` with a visual in an answer; the WebView found in the activity's views; loopback TCP and UDP listeners hear nothing from: css
import and background, img, svg image, prefetch, preconnect, frames, form, meta refresh, fetch, XHR, WebSocket, script, window.open, WebRTC. After
each way to make a `<link>` in wall 3, the page holds none (a name lookup itself can't be heard on the emulator: say so). No object of the app in `window`. Scripted
clicks and `location` open nothing; a real tap on an allowed ref opens it once, on another nothing. Heights at two widths. A hung script ends in words.
Also by hand: scrolling the thread with a finger that starts on a visual.

## Left
Write it; A177 (a matter's briefing as a visual: the wire and `MatterFullScreenView` not compared yet); inventory rows, SECURITY.md, AGENTS.md; ask for the emulator slot.
