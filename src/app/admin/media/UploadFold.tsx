"use client";

import { useEffect, useId, useRef, useState } from "react";
import { InlinePanel } from "@/components/admin/InlinePanel";
import { Button } from "@/components/ui/form";
import { MediaUploader, type UploadDestination } from "./MediaUploader";

/**
 * The media library's uploader behind one button (UI plan phase 5, D-336): the drop zone took a phone's whole first
 * screen before any file showed. "Upload files" opens it in place; pasting files anywhere on the page or dropping them
 * on it still works while it is closed: it opens with those files in its list. `defaultOpen` (`?upload=1`, the
 * Dashboard's "Upload media") opens it at once.
 */
export function UploadFold({ destinations, defaultOpen = false }: { destinations: UploadDestination[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [files, setFiles] = useState<File[] | undefined>();
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (open) return;
    const take = (list: FileList | undefined | null, e: Event) => {
      if (!list?.length) return;
      e.preventDefault();
      setFiles([...list]);
      setOpen(true);
    };
    const onPaste = (e: ClipboardEvent) => take(e.clipboardData?.files, e);
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => take(e.dataTransfer?.files, e);
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setFiles(undefined);
    button.current?.focus();
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button ref={button} type="button" aria-expanded={open} aria-controls={id} onClick={() => (open ? close() : setOpen(true))}>
        Upload files
      </Button>
      {!open && <p className="text-sm text-fg-muted max-sm:hidden">or paste or drop files anywhere on this page</p>}
      <InlinePanel id={id} open={open} title="Upload files" onClose={close} className="mt-1">
        <MediaUploader destinations={destinations} initialFiles={files} />
      </InlinePanel>
    </div>
  );
}
