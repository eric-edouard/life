import { z } from "zod";

import project from "../../../ios/project.yml";

export const APP_TOPIC: string = z
  .object({
    settings: z.object({
      base: z.object({
        PHONE_BUNDLE_ID: z.string(),
      }),
    }),
  })
  .parse(project).settings.base.PHONE_BUNDLE_ID;
export interface PushConfig {
  APNS_ENVIRONMENT: "sandbox" | "production";
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_TEAM_ID?: string;
  APNS_TOPIC: string;
  pushRelayUrl: string;
}
