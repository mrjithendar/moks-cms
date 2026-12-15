"use client";

import type { ComponentProps } from "react";

/**
 * A `<form>` that asks before it is sent (window.confirm). The question is the pressed button's `data-confirm`, else
 * `confirm`; a form with several buttons (Mark read, Delete) asks only for the buttons that carry one. Used for every
 * removal that cannot be undone from the page (UI plan phase 1, D-331): tags, categories, messages, bookings, users,
 * API keys, payments.
 */
export function ConfirmForm({ confirm, onSubmit, ...props }: ComponentProps<"form"> & { confirm?: string }) {
  return (
    <form
      {...props}
      onSubmit={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const question = submitter?.getAttribute("data-confirm") ?? confirm;
        if (question && !window.confirm(question)) {
          event.preventDefault();
          return;
        }
        onSubmit?.(event);
      }}
    />
  );
}
