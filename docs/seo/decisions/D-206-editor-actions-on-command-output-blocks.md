## D-206 Editor actions on command output blocks: insert recorded, record now, remove (2026-12-13, KAN-47)

- **Problem.** D-202 flags an output block in an AI draft that no lab recording backs ("Unrecorded output") or that its
  recording does not match ("Output differs"). The item stops at Validation failed. The only way out was to edit the
  text by hand, find real output somewhere, and press Mark fixed (D-198). The recordings the writer made were on the
  draft (`document.lab_evidence`), but nothing in the editor showed them.
- **Decision.**
  - **Command output blocks** panel above the post editor, for admins, on posts with an AI draft. Every output block
    in the saved article is listed with its status: matches its recording, quoted from a cited source, no recording,
    or differs (with the first line that is not in the recording). The rules are the agent's (`evidence.py`), ported
    to `src/lib/editorial/output-blocks.ts`. The command is the block's own `$ ` line or the shell block right before
    it.
  - **Actions** on a block that is not backed (`src/lib/editorial/output-actions.ts`, POST
    `/api/admin/posts/{id}/output-blocks`):
    - **Insert recorded output** replaces the block with the recording it names, or else the latest recording of its
      command that exited 0, written as ```` ```output evidence="ev_…" ````;
    - **Record now** runs the command through the agent's lab (`POST /internal/lab/run`: read-only kubectl in k3s-ro,
      anything else in the empty sandbox, with the same validation and redaction as the writer's capture_output). The
      result is kept on the draft as a recording (`via: "editor"`, the same id scheme) and inserted;
    - **Remove block** deletes it.
  - Each action changes the **saved** article at the version the page loaded (a newer save is refused), and the page
    reloads so the editor shows it. The block's open output errors are then marked fixed in the person's name
    (`resolveDraftFlag`), so a Validation failed item is checked again. Other notes are left alone.
- **Not built.** A maximum age for a recording (an owner's number; none is checked). The web's content checks still
  rely on the agent's flags; this panel is where a person sees and fixes them.
