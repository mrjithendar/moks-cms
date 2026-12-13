## D-72 ASK_BLOG_MIN_SCORE 0.66, applied to cosine before fusion; retrieval logged per question
The floor is calibrated on the eval set (highest floor losing no expected answer) and stays a cosine pre-filter in
both modes; `Hit.score` keeps meaning cosine everywhere. `seo_ask_log` gains `retrieval` and `prompt_version`
(migration 0018) so `scripts/rag_calibrate.py` can check the floor against real traffic. It prints, never applies.
