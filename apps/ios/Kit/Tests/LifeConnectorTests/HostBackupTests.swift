import Foundation
import LifeWire
import Testing

/// What `backup-routes.test.ts` wrote (`fixtures/wire/life/backup.json`), read as the phone reads it.
@Test func theComputersBackupReadsAsLifeSendsIt() throws {
    let backup = try JSONDecoder().decode(HostBackup.self, from: Data(wireText("life/backup.json").utf8))
    #expect(!backup.isOn && !backup.isKeyUnsaved)
    #expect(backup.folders == [.init(name: "iCloud Drive", path: "/made-up/iCloud", free: "80 GB free")])
}
