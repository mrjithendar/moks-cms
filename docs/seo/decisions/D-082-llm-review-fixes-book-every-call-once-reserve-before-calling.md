## D-82 LLM review fixes: book every call once, reserve before calling
A call that stops at `max_tokens` raises `Truncated` (a subclass of `InvalidOutput`, so existing handlers fall back
instead of shipping half a text); a stream closed by the client is booked from an upper-bound estimate in its
`finally`; a schema miss the SDK raises before returning the message is booked as an estimate (`schema_estimated`)
rather than not at all, because `messages.parse` has no raw-response variant to read usage from. The budget guard holds
each call's estimate as pending spend until it is booked: concurrent calls no longer pass on the same reading.
In-process only; a cross-replica reservation (row or advisory lock on `seo_llm_usage`) waits for a second replica.
Spans are emitted after the call (start time kept), because a streamed call lives across generator yields where a
context-managed current span would be detached in another context.
