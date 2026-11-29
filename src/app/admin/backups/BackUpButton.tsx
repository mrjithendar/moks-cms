"use client";

import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/form";

/** Back up now, busy while the click is handled (it waits for the SEO agent to start the flow), so it is sent once. */
export function BackUpButton({ disabled }: { disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={disabled} loading={pending}>
      Back up now
    </Button>
  );
}
