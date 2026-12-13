## D-209 Technical diagrams of calendar drafts are draw.io files the Visual crew writes and the site draws (2026-12-13, KAN-44)

- **Problem.** A draft's technical diagram was an infographic spec the Visual crew drafted and the site drew (D-141,
  D-142, `diagram_source.format = "infographic-spec"`). There was no draw.io file: nobody could open a diagram in
  diagrams.net, change it and put it back.
- **Owner's choice (KAN-44, option B).** The Visual crew writes the diagram as draw.io (mxGraph) XML; the site
  validates it and renders it.
- **Decision.**
  - **Crew.** A new agent of the Visual crew, `diagram_writer` (task `drawio`, prompt version `visual-crew-v6`),
    writes one mxfile from the section, with the web app's `DRAWIO_RULES` (the subset below and its limits) after its
    editable instructions. The run is tagged `task:diagram`, and the skill registry binds it to a new profile
    (Diagram Writer: image-seo, technical-diagram-review 1.1.0, which now lists the subset and how to audit a draw.io
    render). `parse_drawio` (seo-agent) checks the answer's structure before sending it.
  - **The subset the site draws.** Vertices: rectangle (rounded or not), ellipse, rhombus, cylinder, text, swimlane and
    group containers; fill, stroke and font colour (hex), stroke width, dashed, font size, bold/italic. Edges: straight
    or orthogonal, waypoints, a label, classic/block/open/no arrowheads. Anything else is refused with a sentence that
    says what to use, never drawn approximately.
  - **Validation** (`src/lib/diagrams/drawio.ts`, pure, used for the crew's file and for uploads): a small strict XML
    reader that refuses DOCTYPE, entity declarations and CDATA before reading anything; mxfile > one diagram >
    mxGraphModel > root with cells 0 and 1, vertex and edge cells with geometry, known parents, sources and targets;
    no `<script>`, `javascript:`, URLs, links, images, stencils, `UserObject`/`object`; HTML labels keep their text
    only (no `<a>`, `<img>`…); fixed safety caps (300,000 bytes, 400 cells, 300 characters a label, coordinates within
    ±50,000). A page diagrams.net saved compressed is read too. The crew's labels must use only the article's words
    (`labelsNotInText`).
  - **Storage.** The canonical file (`writeDrawio`: uncompressed, only checked styles, reads back to the same model) is
    kept on the job, then stored as a private `documents` media row (`application/vnd.jgraph.mxfile`, `<title>.drawio`,
    object key `….xml`) next to the PNG. `diagram_source = {format: "drawio", drawio: {mediaId, src, filename, bytes,
    sha256}, title, labels, cells}`. The PNG is tagged `infographic, diagram, drawio`, its description is the diagram
    in words (`drawioText`), its alt text is written from the diagram (`drawioAlt`).
  - **Rendering.** No draw.io desktop/CLI (Electron) in the image. `drawioSvg` lays the diagram out (containers,
    clipped arrows, orthogonal legs, wrapped labels); the PNG is drawn by next/og like the infographics: the SVG without
    text as the background, every label drawn on top line by line in next/og's bundled font, so no installed font is
    needed.
  - **Fallback.** A file refused by the agent or by the web app is not used: the flow then asks the infographic writer
    and sends the spec with `drawioRefused`; the image is drawn from the spec (`format: "infographic-spec"`), the row's
    note says why, and the draft gets the warning flag `diagram_drawio_refused`.
  - **Review page.** The draft's review page lists its technical diagrams: Download .drawio, Open in diagrams.net (the
    compressed file in the link's `#R` fragment, as diagrams.net's own "Export as URL"; the private media URL is not
    readable by diagrams.net) and Upload edited .drawio, which checks the file the same way (labels outside the section
    are warnings, not refusals: the words are the editor's), draws it again and swaps the new image into the draft
    with the same alt text. Only while the post is a draft or in review.
  - **Visual audit.** The web app marks draw.io renders (`drawio`, `diagramText`); the Visual Auditor gets a
    `diagram:` requirement with every part and arrow of the file to check the picture against.
- **Unchanged.** Rows made before D-209 keep `format: "infographic-spec"`; the editor's infographic dialog and its jobs
  are not affected (only draft images ask for draw.io). No migration.
