import { AdminHeader } from "@/components/admin/ui";
import { KeywordLinks } from "@/components/seo/KeywordLinks";
import { Section } from "@/components/seo/ui";
import { getDb } from "@/db";
import { listKeywords } from "@/lib/seo-intel/link-keywords";

export const metadata = { title: "Keyword links" };

/** Internal links → Keyword links (D-318): the keyword → URL list that the weekly run and the editor link from. */
export default async function KeywordLinksPage() {
  const keywords = await listKeywords(await getDb());
  return (
    <>
      <AdminHeader title="Keyword links" description="Keywords that link to a URL of your choice wherever an article first mentions them." />
      <Section title={`Keyword links (${keywords.length})`} description="Your keyword → URL list. The first mention of a keyword in an article links to its URL, in the weekly run and in the editor's link suggestions, within every limit shown on Internal links. External URLs are nofollow.">
        <KeywordLinks initial={keywords} />
      </Section>
    </>
  );
}
