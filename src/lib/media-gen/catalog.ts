/**
 * What people can ask for: image purposes (what the image is for) and style presets (how it should look). Pure and
 * client-safe, so the workspace and the dialogs share it with the server.
 *
 * A purpose carries the brief's defaults: the preferred shape, the audience, and the notes the Visual crew's art
 * director must respect (for example: image models garble text, so a diagram is drawn with shapes and arrows, never
 * labels). A preset is a structured description of a look (medium, lighting, composition, palette, detail, what to
 * avoid), not a string of keywords: the prompt engineer works its fields into the prompt, and without the crew
 * composePrompt() writes them as clauses after the request.
 *
 * Two looks have words (labels: true): "Explainer", the default for an article's cover since 2026-12-01 (written from the
 * cover the owner liked best, image generation #16: labelled pipelines, a few people at screens, soft pastels), and
 * "Labelled diagram" (boxes and arrows, for covers like the article's own drawn diagrams). With it the crew reads the
 * article's text, plans 4–10 short labels copied from it, and the reviewer reads every word in the image (a missing,
 * misspelled or extra word sends it back). Only code sets `labels`: an admin's own preset never has words.
 *
 * Admins edit the presets in Editorial → Editorial Settings → Writing → Images → Image & video generation (setting `media_gen_presets`): change
 * any field of a built-in one, switch one off, or add their own. The code's list is the default.
 */

export type MediaKind = "image" | "video";

export type Purpose = {
  id: string;
  label: string;
  kinds: MediaKind[];
  /** Preferred aspect ratio (width / height); the nearest size the model offers is chosen. */
  aspect: number;
  description: string;
  /** For the art director's brief: audience, constraints, what the image must do. */
  guidance: string;
  preset?: string;
};

export const PURPOSES: Purpose[] = [
  { id: "featured", label: "Featured image", kinds: ["image"], aspect: 16 / 9, preset: "explainer", description: "The cover of an article: at the top of the post, in listings and in link previews.", guidance: "Show what the article is actually about, at a glance and even as a small thumbnail. Leave a calm margin. Words only where the look has labels, and then the article's own names." },
  { id: "illustration", label: "Article illustration", kinds: ["image"], aspect: 3 / 2, preset: "flat-illustration", description: "An image inside the article that explains one idea or section.", guidance: "Explain the one idea of the section visually, simply enough to grasp in two seconds. No text or labels." },
  {
    id: "news",
    label: "News illustration",
    kinds: ["image"],
    aspect: 16 / 9,
    preset: "editorial",
    description: "An editorial illustration for a news story: clearly an illustration, never a photograph of the event.",
    guidance:
      "Illustrate what the story is about (the technology, the system, the change) as a conceptual editorial illustration. It must read as an illustration at a glance, never as a photograph of a real event, place or person: no photorealism, no real people or their likeness, no logos or brand marks, no fake screenshots, documents or headlines. No text.",
  },
  { id: "architecture", label: "Technical architecture illustration", kinds: ["image"], aspect: 16 / 9, preset: "isometric", description: "Systems, services and how they connect, as an illustration (not an exact diagram).", guidance: "Components as distinct objects connected by clear flows; consistent iconography; no text, labels, logos or vendor marks (models garble text and logos are trademarks). Say in the alt text that it is an illustration, not a reference diagram." },
  { id: "diagram", label: "Kubernetes and cloud diagram", kinds: ["image"], aspect: 16 / 9, preset: "technical", description: "Clusters, nodes, pods, networks and cloud services, drawn as a clean conceptual picture.", guidance: "Containers, nodes and networks as simple geometric shapes with arrows; no readable text, product logos or official icons. For an exact diagram with labels, use a diagram tool instead." },
  { id: "social", label: "Social media graphic", kinds: ["image"], aspect: 1, preset: "corporate-tech", description: "A square image for posts that link to an article.", guidance: "Bold, simple, readable at phone size; one subject, strong contrast. No text in the image (the post carries the words)." },
  { id: "linkedin", label: "LinkedIn image", kinds: ["image"], aspect: 1.91, preset: "corporate-tech", description: "The wide 1.91:1 image LinkedIn shows with a shared link or post.", guidance: "Professional and calm; one subject; safe margins (LinkedIn crops the edges on some screens); no text in the image." },
  { id: "thumbnail", label: "Blog thumbnail", kinds: ["image"], aspect: 16 / 9, preset: "minimalist", description: "A small image for listings and related-post cards.", guidance: "Must still read at 400 px wide: one large shape or object, few details, strong contrast." },
  { id: "avatar", label: "Profile or avatar image", kinds: ["image"], aspect: 1, preset: "flat-illustration", description: "A square profile image or avatar (never a real person's likeness).", guidance: "Centred subject that survives a circular crop; plain background. Never depict a real, identifiable person." },
  { id: "product", label: "Product image", kinds: ["image"], aspect: 4 / 3, preset: "3d-render", description: "A product or object shown cleanly, as in a catalogue.", guidance: "The object centred on a clean surface or backdrop, soft shadows; no brand names or logos unless they are the site's own." },
  { id: "infographic", label: "Infographic", kinds: ["image"], aspect: 2 / 3, preset: "infographic", description: "A tall decorative visual of shapes, icons and charts, without words. For exact words and numbers use the editor's Infographic (📊), which the site draws.", guidance: "Structure with icons, shapes and simple charts. Image models cannot write reliable text: leave places for text, or add the words afterwards in an editor." },
  { id: "clip", label: "Article video clip", kinds: ["video"], aspect: 16 / 9, preset: "cinematic", description: "A short clip for an article or a social post.", guidance: "One continuous, simple camera move and one subject; no text, logos or real people." },
  { id: "custom", label: "Custom", kinds: ["image", "video"], aspect: 16 / 9, description: "Anything else: you describe it.", guidance: "Follow the request." },
];

export type Preset = {
  id: string;
  label: string;
  description: string;
  /** The medium and rendering, e.g. "flat vector illustration with crisp geometric shapes". */
  style: string;
  lighting: string;
  composition: string;
  palette: string;
  /** Texture, level of detail, finish. */
  details: string;
  /** Added to what the image must avoid. */
  avoid: string;
  enabled: boolean;
  /** true for the code's presets (an admin's edit keeps it builtin; Reset goes back to the code). */
  builtin: boolean;
  /** The look has short labels copied from the article (the crew plans them, the reviewer checks every word). Code only. */
  labels?: boolean;
};

const P = (id: string, label: string, description: string, style: string, lighting: string, composition: string, palette: string, details: string, avoid = ""): Preset => ({ id, label, description, style, lighting, composition, palette, details, avoid, enabled: true, builtin: true });

export const BUILTIN_PRESETS: Preset[] = [
  P("photorealistic", "Photorealistic", "Looks like a photograph.", "photorealistic photograph, natural textures, true-to-life materials", "soft natural daylight", "eye-level, rule of thirds, shallow depth of field", "natural colours", "sharp focus on the subject, subtle film grain", "illustration, cartoon, plastic skin"),
  P("cinematic", "Cinematic", "A still from a film.", "cinematic film still, anamorphic look", "dramatic low-key lighting with a rim light", "wide shot, strong leading lines, subject off-centre", "teal and amber colour grade", "atmospheric haze, high dynamic range"),
  P("minimalist", "Minimalist", "One subject, lots of space.", "minimalist composition, simple forms", "even, soft light", "single subject, generous negative space, centred or on a third", "two or three muted colours", "clean edges, no clutter", "busy background, many objects"),
  P("editorial", "Editorial", "A magazine cover illustration for an article.", "modern editorial illustration, conceptual and metaphorical", "soft studio light", "one strong central metaphor, calm background with room around the subject", "harmonious brand-friendly palette with one accent colour", "refined shapes, subtle texture"),
  {
    ...P(
      "explainer",
      "Explainer",
      "A clear illustrated explainer of how the article's system works: labelled pipelines of stages, like a good magazine infographic.",
      "flat vector explainer illustration with clean outlines and soft gradients: a central machine or platform with one or two pipelines flowing left to right, each stage a short label on a band",
      "soft, even light with a gentle glow from a window",
      "one or two left-to-right pipelines across the middle, a few small people at screens or control panels, generous margins, not crowded",
      "soft teal, lavender and pale blue on a light background, one warm accent",
      "large, clearly spelled labels, each used once; simple charts and icons on the screens; no title or heading",
      "crowded scenes, a title or heading, the same word twice, tiny text, gibberish lettering, logos, photorealism",
    ),
    labels: true,
  },
  {
    ...P(
      "labelled-diagram",
      "Labelled diagram",
      "A clean diagram of what the article describes, with short labels from the article, like a drawn figure.",
      "clean flat technical diagram, like a figure drawn in a diagram tool: rounded rectangles grouped into a few bands or lanes, joined by arrows",
      "flat, no lighting effects or shadows",
      "a clear left-to-right or top-to-bottom flow, three or four groups, generous spacing and margins, readable as a thumbnail",
      "white or off-white background, navy and slate boxes, one accent colour for the main path",
      "short labels in a large, clean sans-serif, spelled exactly; consistent box and arrow weight",
      "logos, product icons, long sentences, small text, gibberish lettering, 3D, photorealism",
    ),
    labels: true,
  },
  P("technical", "Technical illustration", "Clear, precise, explanatory.", "clean technical illustration, precise lines, consistent icon style", "flat, even light", "orderly layout, clear flow from left to right, components grouped", "cool blues and greys with one accent colour", "crisp vector-like edges, no ornament", "readable text, labels, logos, official product icons"),
  P("isometric", "Isometric architecture", "Systems drawn in isometric 3D.", "isometric 3D illustration, 30-degree axonometric view", "soft global illumination, gentle shadows", "components arranged on a grid, connected by glowing paths", "cool palette, dark background with luminous accents", "clean geometry, consistent scale", "perspective distortion, text, logos"),
  P("3d-render", "3D render", "A clean modern 3D render.", "high-quality 3D render, soft materials, subtle subsurface scattering", "studio lighting, large softbox, soft shadows", "centred subject on a seamless backdrop", "pastel or neutral palette", "smooth surfaces, fine bevels"),
  P("flat-illustration", "Flat illustration", "Friendly flat vector art.", "flat vector illustration, simple geometric shapes", "no realistic lighting, flat colour fills", "balanced, clear focal point", "bright, friendly palette with limited colours", "no gradients or minimal ones, clean outlines"),
  P("watercolor", "Watercolor", "Hand-painted watercolour.", "watercolour painting on textured paper", "soft diffused light", "loose, airy composition", "soft washes, gentle pigments", "visible brush strokes and paper grain, bleeding edges"),
  P("anime", "Anime", "Japanese animation style.", "anime illustration, cel shading", "bright key light with soft bounce", "dynamic angle, expressive framing", "vivid saturated colours", "clean line art", "real people, existing characters"),
  // No "blank areas where text will go" (until 2026-12-05): the model filled them with grey placeholder lines and
  // misspelled section titles ("SeRVING MOdeLS"). The meaning is carried by icons, arrows and charts alone.
  P("infographic", "Infographic", "Icons, shapes and simple charts.", "infographic illustration with icons, shapes and simple charts", "flat, even light", "a few clear visual groups on an aligned grid, joined by arrows", "limited palette: one dark, one light, two accents", "consistent icon weight; every area filled with icons, arrows or simple charts, never with lines standing in for text", "titles, section headings, numbered banners, captions, placeholder text lines, readable text, numbers, gibberish lettering"),
  P("corporate-tech", "Corporate technology", "Polished, professional tech look.", "polished corporate technology illustration", "soft gradient light", "one hero object or abstract shape, balanced space", "blues and purples with white", "clean gradients, subtle glow", "stock-photo people, clichés like handshakes"),
  P("dark-futuristic", "Dark futuristic", "Neon on dark, sci-fi mood.", "futuristic digital art", "neon glow and volumetric light on a dark scene", "depth with foreground and background layers", "deep navy and black with cyan and magenta neon", "fine particles, reflections"),
  P("sketch", "Hand-drawn sketch", "Pencil or ink sketch.", "hand-drawn pencil and ink sketch", "no lighting beyond shading", "loose, centred subject", "monochrome graphite or ink on off-white paper", "cross-hatching, visible construction lines"),
];

export const PRESET_FIELDS = ["label", "description", "style", "lighting", "composition", "palette", "details", "avoid"] as const;
export const PRESET_LIMITS: Record<(typeof PRESET_FIELDS)[number], number> = { label: 60, description: 200, style: 300, lighting: 200, composition: 300, palette: 200, details: 300, avoid: 300 };
export const PRESET_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** What the setting holds: edits of built-in presets (by id, only changed fields) and the admin's own presets. */
export type StoredPresets = { presets?: Partial<Preset & { id: string }>[] };

/** The code's presets with the admin's edits laid over, then the admin's own. Unknown fields are ignored. */
export function mergePresets(stored: StoredPresets | null | undefined): Preset[] {
  const edits = new Map<string, Partial<Preset>>();
  for (const p of stored?.presets ?? []) if (p && typeof p.id === "string" && PRESET_ID.test(p.id)) edits.set(p.id, p);
  const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
  const apply = (base: Preset, e: Partial<Preset> | undefined): Preset => {
    if (!e) return base;
    const out: Preset = { ...base };
    for (const f of PRESET_FIELDS) {
      const v = clean(e[f], PRESET_LIMITS[f]);
      if (v !== undefined && (v || f === "avoid" || f === "description")) out[f] = v;
    }
    if (typeof e.enabled === "boolean") out.enabled = e.enabled;
    return out;
  };
  const out = BUILTIN_PRESETS.map((p) => apply(p, edits.get(p.id)));
  for (const [id, e] of edits) {
    if (BUILTIN_PRESETS.some((p) => p.id === id)) continue;
    const label = clean(e.label, PRESET_LIMITS.label);
    if (!label) continue;
    out.push(apply({ id, label, description: "", style: "", lighting: "", composition: "", palette: "", details: "", avoid: "", enabled: true, builtin: false }, e));
  }
  return out;
}

export function purposeById(id: string | null | undefined): Purpose {
  return PURPOSES.find((p) => p.id === id) ?? PURPOSES.find((p) => p.id === "custom")!;
}

/** The preset's look as prompt clauses (used without the crew, and shown to the crew's prompt engineer as data). */
export function presetClauses(p: Preset | null | undefined): string[] {
  if (!p) return [];
  return [p.style && `Style: ${p.style}.`, p.lighting && `Lighting: ${p.lighting}.`, p.composition && `Composition: ${p.composition}.`, p.palette && `Colour palette: ${p.palette}.`, p.details && `Details: ${p.details}.`].filter((x): x is string => Boolean(x));
}

export type Composition = {
  /** The person's own words, always first. */
  prompt: string;
  preset?: Preset | null;
  /** Optional controls from the workspace (each only when set). */
  composition?: string;
  lighting?: string;
  camera?: string;
  background?: string;
  palette?: string;
  avoid?: string;
};

/**
 * The prompt sent without the crew ("Use my prompt as written", or no SEO agent): the person's words, then the
 * workspace's controls and the preset's clauses, then what to avoid. LiteLLM's image API has no separate negative
 * prompt, so "avoid" is always part of the prompt text.
 */
export function composePrompt(c: Composition): string {
  const own = [c.composition && `Composition: ${c.composition}.`, c.camera && `Camera: ${c.camera}.`, c.lighting && `Lighting: ${c.lighting}.`, c.background && `Background: ${c.background}.`, c.palette && `Colour palette: ${c.palette}.`].filter(Boolean) as string[];
  const preset = presetClauses(c.preset).filter((clause) => !own.some((o) => o.split(":")[0] === clause.split(":")[0]));
  const listed = [c.avoid?.trim(), c.preset?.avoid?.trim()].filter(Boolean).join(", ");
  const avoid = [listed, ...ALWAYS_AVOID.filter(([, said]) => !said.test(listed)).map(([words]) => words)].filter(Boolean).join(", ");
  return [c.prompt.trim(), ...own, ...preset, `Avoid: ${avoid}.`].join(" ").slice(0, 3_800);
}

/**
 * Always avoided, whatever the preset: the reviewer turns an image with a logo down as unsafe and nothing is kept
 * (seo-agent/app/crews/visual.py REVIEW_TASK), and the crew's own prompts always avoid logos. Without this, a preset
 * that does not list logos (Infographic, Editorial…) let the model draw the Docker whale for an article about
 * container images (image generation #24, 2026-12-01).
 */
const ALWAYS_AVOID: [string, RegExp][] = [
  ["logos", /\blogos?\b/i],
  ["brand marks", /\bbrand marks?\b/i],
  ["mascots", /\bmascots?\b/i],
];

/** "1536x1024" → 1.5; null for "auto" or anything else. */
export function ratioOf(size: string): number | null {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(size);
  return m ? Number(m[1]) / Number(m[2]) : null;
}

/** "1536x1024" → "3:2", "1792x1024" → "7:4" (reduced), with common near-ratios named. */
export function aspectLabel(size: string): string {
  const r = ratioOf(size);
  if (r === null) return size === "auto" ? "Model's choice" : size;
  const named: [number, string][] = [[1, "1:1"], [16 / 9, "16:9"], [9 / 16, "9:16"], [3 / 2, "3:2"], [2 / 3, "2:3"], [4 / 3, "4:3"], [3 / 4, "3:4"], [1.91, "1.91:1"], [21 / 9, "21:9"], [5 / 4, "5:4"], [4 / 5, "4:5"]];
  const near = named.find(([v]) => Math.abs(v - r) / v < 0.02);
  return near ? near[1] : `${r.toFixed(2)}:1`;
}

/** The size closest in shape to `aspect` among `sizes` ("auto" only when nothing else is offered). */
export function nearestSize(sizes: readonly string[], aspect: number): string | undefined {
  let best: { s: string; d: number } | undefined;
  for (const s of sizes) {
    const r = ratioOf(s);
    if (r === null) continue;
    const d = Math.abs(Math.log(r / aspect));
    if (!best || d < best.d) best = { s, d };
  }
  return best?.s ?? sizes[0];
}
