import { permissionsHelperPath, WINDOWS } from "./platform";
import {
  isAgentServiceOn,
  isBackupOn,
  isConnectorOn,
  settings,
} from "./settings";

// The outputs Life can turn on or off (docs/tasks.md), one entry each: what he calls it and its
// switch, read from settings here. Off, an output does nothing and says so (`off`); its own module does the work and
// reads the rest of its settings.
export const OUTPUTS = {
  /** The appointments in his calendar, unconfirmed until an agent confirms them with him (`host/outputs/appointments-calendar.ts`). */
  appointmentsCalendar: {
    label: "Appointments",
    on: () => Boolean(settings().appointmentsCalendar),
  },
  /** The daily restic snapshot (`backup.ts`). */
  backup: { label: "Backup", on: () => isBackupOn(settings()) },
  /** The connector, its OAuth issuer and the Mac link (`server.ts`): on unless paused. */
  connector: { label: "Connector", on: () => isConnectorOn(settings()) },
  /** The agent service, which starts and wakes his registered agents (`apps/server/src/agent-service/`), as he set it. */
  agentService: {
    label: "Run agents",
    on: () => isAgentServiceOn(settings()),
  },
  /** The episodes on a calendar: Google's through `gog` with an account, else an Apple one through the app's EventKit tool (`host/outputs/past-calendar.ts`). */
  pastCalendar: {
    label: "Past calendar",
    on: () => {
      const { pastCalendar } = settings();
      return Boolean(
        pastCalendar && (pastCalendar.account || permissionsHelperPath())
      );
    },
  },
  /** His to-do list, one backend (Reminders or Google Tasks), acted on at his request (`apps/server/src/todo-list/`): off, nothing touches it. */
  todoList: {
    label: "To-do list",
    on: () => {
      const list = settings().todoList;
      return !!list && !(WINDOWS && list.backend === "reminders");
    },
  },
} satisfies Record<string, { label: string; on: () => boolean }>;

type Output = keyof typeof OUTPUTS;

export const isOn = (output: Output) => OUTPUTS[output].on();

/** Why an output does nothing now, when it is off. */
export const off = (output: Output) =>
  isOn(output)
    ? undefined
    : `${OUTPUTS[output].label} is off (settings: ${output})`;
