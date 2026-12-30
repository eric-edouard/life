import AuthenticationServices

/// Only here so iOS lists Life where another password app sends its logins (`SupportsCredentialExchange`). Life fills no
/// password in other apps: every such request is cancelled.
final class LoginImportProvider: ASCredentialProviderViewController {
    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        extensionContext.cancelRequest(withError: ASExtensionError(.userCanceled))
    }
}
