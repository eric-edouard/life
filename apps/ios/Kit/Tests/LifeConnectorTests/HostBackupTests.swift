import Foundation
import LifeWire
import Testing

/// What `backup-routes.test.ts` wrote (`fixtures/wire/life/backup.json`), read as the phone reads it.
@Test func theComputersBackupReadsAsLifeSendsIt() throws {
    let backup = try JSONDecoder().decode(HostBackup.self, from: Data(wireText("life/backup.json").utf8))
    #expect(backup.folders == [.init(name: "iCloud Drive", path: "/made-up/iCloud", free: "80 GB free")])
    #expect(!backup.isKeyUnsaved)
}

@Test func hostBackupDecodesIsKeyUnsavedFlag() throws {
    let unsaved = try JSONDecoder().decode(
        HostBackup.self,
        from: Data(#"{"folders":[{"name":"iCloud Drive","path":"/made-up/iCloud"}],"isKeyUnsaved":true}"#.utf8))
    #expect(unsaved.isKeyUnsaved)
    #expect(unsaved.folders.count == 1)

    let saved = try JSONDecoder().decode(
        HostBackup.self,
        from: Data(#"{"folders":[],"isKeyUnsaved":false}"#.utf8))
    #expect(!saved.isKeyUnsaved)
    #expect(saved.folders.isEmpty)
}
