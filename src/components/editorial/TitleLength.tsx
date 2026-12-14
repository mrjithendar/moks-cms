import { TITLE_MAX, titleTooLong } from "@/lib/editorial/titles";

/**
 * Under a topic or calendar title field (D-280, KAN-118): how many of the 110 characters a post title takes are used,
 * and, over the limit, the message the server answers with. The field itself never cuts what is typed or pasted.
 */
export function TitleLength({ value }: { value: string }) {
  const n = value.trim().length;
  const over = n > TITLE_MAX;
  return (
    <span role={over ? "alert" : undefined} className={`text-xs ${over ? "text-danger-strong" : "text-fg-subtle"}`}>
      {over ? titleTooLong(n) : `${n}/${TITLE_MAX} characters`}
    </span>
  );
}
