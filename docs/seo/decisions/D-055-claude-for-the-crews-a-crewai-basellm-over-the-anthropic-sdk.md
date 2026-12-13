## D-55 Claude for the crews: a CrewAI `BaseLLM` over the Anthropic SDK
"Use CrewAI's LLM layer with Claude": CrewAI's extension point for models is `BaseLLM`, and `ClaudeCrewLLM` implements it
on top of this service's `AnthropicLlm`, so every crew call shares the budget guard, usage rows, prices, refusal fallback
and caching with everything else. CrewAI's built-in Anthropic provider (`crewai[anthropic]`) would also stamp
`cache_control`, but pins `anthropic~=0.73`, which conflicts with 2.3.0, and would bypass the budget guard.
**Prompt caching:** supported; the stable prefix (untrusted-data rule + the agent's system prompt) is a cached system
block. Per-agent models: `SEO_CREW_MODELS` (`"<crew>.<agent>"` → model).
