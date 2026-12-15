import { XTopicSpikesStatus } from "@/components/seo/merged/SeoIntegrations";
import { SeoArea } from "./seo-area";

/**
 * Editorial → Editorial Settings → Discovery → Topic Discovery → X topic spikes (the "x-topic-spikes" area of the SEO settings document; part of Data
 * sources until D-154): the latest counts and Run now, then the topics, hour, spike ratio and monthly cap. The bearer
 * token is the X API integration's.
 */
export default async function SeoXTopicSpikesSection() {
  return (
    <>
      {await XTopicSpikesStatus()}
      {await SeoArea({ area: "x-topic-spikes" })}
    </>
  );
}
