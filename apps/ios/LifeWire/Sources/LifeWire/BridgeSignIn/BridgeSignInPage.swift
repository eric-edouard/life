import Foundation

/// What a sign-in web view may load, public `https:` (or `about:blank`) and never local/file/custom schemes, and the
/// scripts it runs in the page, on the Mac and the phone alike.
public enum BridgeSignInPage {
    private static let blockedHosts: Set<String> = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]

    /// Passkeys can't work in an app's web view (no WebAuthn entitlement): a site offering one spins forever. Deletes
    /// `PublicKeyCredential` so `'PublicKeyCredential' in window` is false, and rejects `publicKey` calls on
    /// `navigator.credentials` with `NotSupportedError` so sites fall back to password or code.
    public static let noPasskeys: String = """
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
        """

    /// Intercepts fetch and XHR headers/bodies when a cookie step declares `request_header` or `request_body` sources.
    public static let requestHook: String = """
        (() => {
          const post = (url, headers, body) => { try { window.webkit.messageHandlers.signIn.postMessage(
            { url: String(url), headers,
              body: body instanceof URLSearchParams ? body.toString() : (typeof body === 'string' ? body : null) }); } catch (e) {} };
          const plain = (h) => { const o = {}; if (!h) return o;
            if (h instanceof Headers) h.forEach((v, k) => { o[k] = v; });
            else if (Array.isArray(h)) h.forEach(([k, v]) => { o[k] = v; }); else Object.assign(o, h); return o; };
          const fetched = window.fetch;
          window.fetch = function (input, init) {
            try { const req = input instanceof Request ? input : null;
              post(new URL(req ? req.url : input, location.href).href,
                plain((init && init.headers) || (req && req.headers)), init && init.body); } catch (e) {}
            return fetched.apply(this, arguments);
          };
          const X = XMLHttpRequest.prototype, open = X.open, set = X.setRequestHeader, send = X.send;
          X.open = function (m, u) { this.__u = new URL(u, location.href).href; this.__h = {}; return open.apply(this, arguments); };
          X.setRequestHeader = function (k, v) { if (this.__h) this.__h[k] = v; return set.apply(this, arguments); };
          X.send = function (b) { post(this.__u, this.__h || {}, b); return send.apply(this, arguments); };
        })();
        """

    /// Reads the `names` a step wants from the page's local storage; one that isn't there is left out.
    public static let readLocalStorage: String =
        "const o = {}; for (const n of names) { const v = localStorage.getItem(n); if (v !== null) o[n] = v; } return o;"

    /// Returns whether `url` is allowed to load in the embedded sign-in web view.
    public static func isAllowed(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" { return true }
        guard let scheme: String = url.scheme?.lowercased(), scheme == "https",
            let host: String = url.host?.lowercased(), !host.isEmpty
        else { return false }
        let trimmed: String = host.hasSuffix(".") ? String(host.dropLast()) : host
        if blockedHosts.contains(trimmed) || trimmed.hasSuffix(".localhost") { return false }
        if trimmed.hasPrefix("127.") { return false }
        return true
    }

    /// Returns whether a caught `signIn` script message comes from the main frame on an allowed `https:` page matching
    /// the web view's current host.
    public static func acceptsCaughtMessage(isMainFrame: Bool, frameURL: URL?, pageURL: URL?) -> Bool {
        guard isMainFrame, let frameURL, Self.isAllowed(frameURL), frameURL.scheme?.lowercased() == "https" else {
            return false
        }
        if let pageURL {
            guard pageURL.scheme?.lowercased() == "https",
                frameURL.host?.lowercased() == pageURL.host?.lowercased()
            else { return false }
        }
        return true
    }

    /// Returns whether the web view should request desktop layout to match a bridge's desktop `userAgent`.
    public static func prefersDesktopContent(for userAgent: String?) -> Bool {
        guard let userAgent, !userAgent.isEmpty else { return false }
        let lower: String = userAgent.lowercased()
        return !lower.contains("mobile") && !lower.contains("iphone") && !lower.contains("android")
    }
}
