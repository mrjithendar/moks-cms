## D-77 Clusters and intents reach the existing tables at refresh time
The keyword views, content gaps and "Asked on site" already read `seo_query_clusters` / `seo_query_intents`. The daily
keyword refresh copies the model's clusters (plus token-set clusters for queries the weekly model hasn't seen, id-offset)
and the confident intent predictions into them, with a `source`, instead of rewriting every reader. Ask-the-Blog gaps
are embedded in the same HDBSCAN run as `ask:<normalized>` rows.
