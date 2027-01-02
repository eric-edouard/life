import LifeThreadState

typealias SystemAlarmCenter = NoAlarms

extension PermissionsStore {
    var alarmStatus: Status { .off }
    var liveActivityStatus: Status { .off }

    func askForAlarms() async {}
}
