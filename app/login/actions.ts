"use server";

import { clearDiscord } from "@/lib/discord";

export async function finishPasswordLogin() {
  await clearDiscord();
}
