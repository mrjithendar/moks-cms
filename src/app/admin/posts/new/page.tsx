import { getCategories } from "@/lib/categories";
import { generationOptions } from "@/lib/media-gen/options";
import { rowToForm } from "@/lib/post-form";
import { requireRole } from "@/lib/session";
import { PostEditor } from "../PostEditor";

export const metadata = { title: "New post" };

export default async function NewPostPage() {
  const user = await requireRole("admin", "author");
  const [categories, imageGeneration] = await Promise.all([getCategories(), generationOptions()]);
  return (
    <PostEditor
      id={null}
      userId={user.id}
      authorName={user.name}
      categories={categories}
      imageGeneration={imageGeneration}
      canPin={user.role === "admin"}
      initial={rowToForm({ collection: "blog", category: categories[0]?.slug ?? "kubernetes", contentType: "tutorial", status: "draft" })}
    />
  );
}
