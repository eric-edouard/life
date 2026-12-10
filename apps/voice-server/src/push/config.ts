import project from "../../../ios/project.yml";

export const APP_TOPIC: string = project.settings.base.PHONE_BUNDLE_ID;
export interface PushConfig {
  APNS_ENVIRONMENT: "sandbox" | "production";
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_TEAM_ID?: string;
  APNS_TOPIC: string;
  pushRelayUrl: string;
}
export interface AlertConfig {
  ALERT_EMAIL_FROM?: string;
  ALERT_EMAIL_TO?: string;
  RESEND_API_KEY?: string;
}
