# WhatsApp linked device

The Windows package includes this helper's source and dependencies in
`whatsapp-link-source.tar.gz`. The combined executable includes GPLv3
libsignal (see `vendor/go.mau.fi/libsignal/LICENSE`). The helper's own
source is MIT licensed. Dependency notices are in the vendor tree.

With Go 1.27.4 or later, from the extracted directory, build in PowerShell:

```powershell
$env:CGO_ENABLED = "0"
$env:GOOS = "windows"
$env:GOARCH = "amd64"
go build -mod=vendor -trimpath -buildvcs=false -o whatsapp-link.exe .
```

Life keeps stdin open for the process lifetime. For each message on stdout,
the archive writes one byte to stdin (1 for saved or already present, 0 for failure).
Only a successful write permits a delivery acknowledgment. EOF stops the helper. Only the authenticated
setup flow should consume QR codes. Never log stdout or the session database.
