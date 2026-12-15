import { hostname } from "node:os";

/**
 * This server's name, for the admin pages that report on "the server that answered". In the cluster the image sets
 * HOSTNAME=0.0.0.0 so Next listens on every interface, which hides the pod's name; the system host name is the pod's.
 */
export function podName(): string {
  const h = process.env.HOSTNAME;
  return h && h !== "0.0.0.0" && h !== "::" ? h : hostname() || "local";
}
