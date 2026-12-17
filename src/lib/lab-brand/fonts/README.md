# Fonts for Lab visuals

Bundled so the MOKS-Labs watermark and the rasterised Lab charts and terminal captures (KAN-195, D-430) render the same
on every host. The runtime image has no system fonts; `fonts.conf` lists only these files (`FONTCONFIG_FILE`).

- `Inter-SemiBold.otf`, `Inter-Regular.otf`: Inter by The Inter Project Authors (https://github.com/rsms/inter),
  copyright 2016-2023, SIL Open Font License 1.1 (`OFL.txt`). The watermark uses Inter SemiBold; charts use Inter.
- `DejaVuSansMono.ttf`: DejaVu Sans Mono, Bitstream Vera licence (DejaVu changes are public domain); text in
  `LICENSE-DejaVu.txt`. Terminal captures use it.

The files are bundled unchanged.
