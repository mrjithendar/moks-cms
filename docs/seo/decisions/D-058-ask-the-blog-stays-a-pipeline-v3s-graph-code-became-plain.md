## D-58 Ask the Blog stays a pipeline; v3's graph code became plain functions
Not a Crew or a Flow (brief). The v3 graph's node functions were kept verbatim as one async pipeline
(`app/services/ask_pipeline.py`), so its guards and tests carry over; the public MCP `ask_blog` uses it.
