# host/platform/

OS abstraction for macOS and Windows: host platform contract, process/job management, browser automation, screen/computer control, power, storage encryption, speech, and backups.

## What lives here

| Area | Key files |
| --- | --- |
| Platform contract & role | `host-platform.ts` (selected OS adapter), `host-platform-contract.ts`, `host-platform-os.ts`, `host-platform-mac.ts`, `host-platform-windows.ts`, `host-role.ts` (host vs helper vs parked Mac). |
| Processes & lifecycle | `children.ts`, `launchd-mac.ts`, `job-object.ts`, `pipe-broker.ts`, `process-footprint.ts`, `resource-windows.ts`, `bridge-restart.ts`, `isolated-runtime-assets.ts`, `project-tools.ts`. |
| Computer & screen control | `computer.ts`, `computer-mac.ts`, `computer-windows.ts`, `computer-facts.ts`, `computer-handoffs.ts`, `screen-clipboard.ts`, `screen-windows.ts`, `card-field.ts`, `captcha.ts`, `unlock-mac.ts`, `mac-access.ts`, `phone-link.ts`. |
| Browser automation | `browser-use.ts`, `browser-platform.ts`, `browser-binary.ts`, `browser-broker.ts`, `browser-pipe.ts`, `browser-probe.ts`, `browser-profiles.ts`, `browser-sessions.ts`, `throwaway-profile.ts`. |
| Power, sleep & notifications | `never-sleep.ts`, `power-mac.ts`, `power-windows.ts`, `notify.ts`. |
| Storage, archive & backups | `mac-storage.ts`, `storage-encryption-windows.ts`, `archive-mac.ts`, `backup-target.ts`, `backup-mac.ts`, `backup-windows.ts`. |
| Speech, auth & misc | `speech-install.ts`, `speech-windows.ts`, `bcp47.ts`, `claude-login-windows.ts`, `open-page.ps1`. |

## Where to start

- OS dispatch: `host-platform.ts` → `host-platform-contract.ts` → `host-platform-mac.ts` / `host-platform-windows.ts`.
- Host vs helper/parked Mac guards: `host-role.ts`.
- Spawning child processes and supervision: `children.ts`, `launchd-mac.ts`, `job-object.ts`.
- Browser broker and profile resolution: `browser-broker.ts`, `browser-profiles.ts`, `browser-sessions.ts`.
