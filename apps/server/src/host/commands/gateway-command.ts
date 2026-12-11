import { gateway } from "../gateway";

export const runGatewayCommand = async (): Promise<number> => {
  await gateway((event) =>
    console.log(
      `${event.at} ${event.kind === "actions" ? `actions: ${event.state}` : "new code or sources: restarting"}`
    )
  );
  return 0;
};
