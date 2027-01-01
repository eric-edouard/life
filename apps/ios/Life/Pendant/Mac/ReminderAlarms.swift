import LifeThreadState

typealias SystemAlarmCenter = NoAlarms

extension PermissionsStore {
    var alarmStatus: Status { .off }

    func askForAlarms() async {}
}
