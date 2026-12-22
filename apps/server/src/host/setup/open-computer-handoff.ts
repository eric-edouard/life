import { notDone } from "../../core/refused";
import { accessStepsOf } from "../../memory/asks/access";
import type {
  ComputerHandoffAction,
  ComputerHandoffStep,
} from "../../memory/asks/computer-handoff";
import { readComputerHandoff } from "../../memory/asks/computer-handoff";
import { accessOf } from "../../memory/asks/needs";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import {
  clearComputerHandoff,
  updateComputerHandoff,
} from "../platform/computer-handoffs";
import { hostPlatform } from "../platform/host-platform";
import {
  messagesAutomationDetailOf,
  messagesAutomationStepsOf,
  readAccessNow,
  showAccessStepOnMac,
  startMessagesAutomationCheck,
} from "../platform/mac-access";
import { macStepsOf } from "./mac-steps";

/**
 * Runs a handed-off step's action ONLY when the owner explicitly clicks it on his computer
 * (`POST /status/handoffs/open` on Mac, or a tray click on Windows). Never called on a phone tap.
 * Reads live permission statuses before opening any access or Messages step so a granted step progresses
 * to the next one and a refused step opens System Settings rather than replaying a prompt.
 */
export async function openComputerHandoffAction(
  id: string,
  {
    openAccess = showAccessStepOnMac,
    checkMessages = startMessagesAutomationCheck,
    readAccess = readAccessNow,
    openSetup = (step: Parameters<typeof hostPlatform.openSetup>[0]) =>
      hostPlatform.openSetup(step),
  } = {}
): Promise<{ id: string; opened: ComputerHandoffAction["kind"] }> {
  const handoff = readComputerHandoff(id);
  if (!handoff) {
    throw notDone(`no menu-bar step \`${id}\`.`);
  }
  const { action } = handoff;
  switch (action.kind) {
    case "access": {
      const fresh = await readAccess();
      const card = readSubmittedRequestById(id);
      const cardNeed =
        card?.state === "open" ? accessOf(card.needs) : undefined;
      const baseSteps =
        cardNeed?.steps ??
        (handoff.steps !== undefined && handoff.steps.length > 0
          ? handoff.steps.map(({ check, text }) => ({ check, text }))
          : [{ check: action.check, text: handoff.detail ?? handoff.title }]);
      const steps = accessStepsOf(baseSteps, fresh);
      const next = steps.find((step) => step.status !== "done");
      if (!next) {
        clearComputerHandoff(id);
        return { id, opened: "none" };
      }
      const wireSteps: ComputerHandoffStep[] = steps.map(
        ({ check, status, text }) => ({ check, status, text })
      );
      updateComputerHandoff(id, {
        action: { check: next.check, kind: "access", status: next.status },
        detail: next.text,
        steps: wireSteps,
      });
      await openAccess(next.check, next.status);
      return { id, opened: "access" };
    }
    case "messages-automation": {
      const started = await checkMessages(readAccess);
      if ("proof" in started) {
        clearComputerHandoff(id);
      } else {
        const fresh = await readAccess();
        const steps = messagesAutomationStepsOf(fresh);
        updateComputerHandoff(id, {
          detail: messagesAutomationDetailOf(steps),
          steps,
        });
      }
      return { id, opened: "messages-automation" };
    }
    case "setup-page": {
      const step = macStepsOf().find((s) => s.page === action.page);
      if (step !== undefined) {
        await openSetup(step);
      }
      return { id, opened: "setup-page" };
    }
    case "none": {
      return { id, opened: "none" };
    }
    default: {
      return { id, opened: "none" };
    }
  }
}
