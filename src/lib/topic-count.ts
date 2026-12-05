/** Below this many articles a topic says "New topic" rather than "1 article", which reads as thin coverage. */
export const TOPIC_COUNT_MIN = 3;

export function topicCountLabel(count: number): string {
  if (count <= 0) return "Coverage starting soon";
  if (count < TOPIC_COUNT_MIN) return "New topic";
  return `${count} articles`;
}
