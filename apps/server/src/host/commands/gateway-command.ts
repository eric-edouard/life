import { gateway } from "../gateway";

export async function runGatewayCommand() {
  await gateway((event) =>
    console.log(
      `${event.at} ${event.kind === "actions" ? `actions: ${event.state}` : "new code or sources: restarting"}`
    )
  );
  return 0;
}
