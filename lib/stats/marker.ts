import "server-only";
import { createHmac } from "node:crypto";

export const skipSeconds = 34560000;
export function skipSignature(secret: string) {
  return createHmac("sha256", secret).update("labs-skip:v1").digest("hex");
}
