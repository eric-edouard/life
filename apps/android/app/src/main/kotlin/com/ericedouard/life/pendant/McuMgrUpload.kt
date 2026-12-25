package com.ericedouard.life.pendant

import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.Context
import no.nordicsemi.android.mcumgr.McuMgrTransport
import no.nordicsemi.android.mcumgr.ble.McuMgrBleTransport
import no.nordicsemi.android.mcumgr.dfu.FirmwareUpgradeCallback
import no.nordicsemi.android.mcumgr.dfu.FirmwareUpgradeController
import no.nordicsemi.android.mcumgr.dfu.mcuboot.FirmwareUpgradeManager
import no.nordicsemi.android.mcumgr.dfu.mcuboot.FirmwareUpgradeManager.State
import no.nordicsemi.android.mcumgr.exception.McuMgrException

/** Sends the image over MCUmgr (Nordic's library), as the iPhone and Omi's own app do: nothing is downloaded, nothing leaves the
 * phone but to the Omi. Confirmed at once: its MCUboot overwrites, so a test would mean nothing. */
class McuMgrUpload(private val transport: McuMgrTransport, private val image: OmiImage) : OmiImageUpload {
    constructor(context: Context, address: String, image: OmiImage) : this(
        McuMgrBleTransport(
            context, context.getSystemService(BluetoothManager::class.java).adapter.getRemoteLeDevice(address, BluetoothDevice.ADDRESS_TYPE_RANDOM),
        ),
        image,
    )

    private val manager = FirmwareUpgradeManager(transport)

    override fun start(tell: (OmiUpdateEvent) -> Unit) {
        manager.setCallbackOnUiThread(false)
        manager.setFirmwareUpgradeCallback(Relay(tell))
        manager.setMode(FirmwareUpgradeManager.Mode.CONFIRM_ONLY)
        manager.start(image.bytes, FirmwareUpgradeManager.Settings.Builder().setEstimatedSwapTime(0).setEraseAppSettings(true).build())
    }

    override fun cancel() {
        manager.cancel()
        transport.release()
    }

    internal class Relay(private val tell: (OmiUpdateEvent) -> Unit) : FirmwareUpgradeCallback<State> {
        override fun onUpgradeStarted(controller: FirmwareUpgradeController) = Unit

        /** Told before the step begins. Any after the upload may have it installed. */
        override fun onStateChanged(before: State, next: State) {
            if (next == State.CONFIRM || next == State.TEST || next == State.RESET) tell(OmiUpdateEvent.Uploaded)
        }

        override fun onUploadProgressChanged(bytesSent: Int, imageSize: Int, timestamp: Long) = tell(OmiUpdateEvent.Sent(bytesSent, imageSize))

        override fun onUpgradeCompleted() = tell(OmiUpdateEvent.UploaderEnded(failed = false))

        override fun onUpgradeFailed(state: State, error: McuMgrException) = tell(OmiUpdateEvent.UploaderEnded(failed = true))

        override fun onUpgradeCanceled(state: State) = tell(OmiUpdateEvent.UploaderEnded(failed = true))
    }
}
