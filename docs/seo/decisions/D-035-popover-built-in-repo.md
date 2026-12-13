## D-35 Popover built in-repo
The brief asks for the existing UI library's Popover/HoverCard; the repo has none (only a modal Dialog). A small
accessible Popover (`components/seo/Popover.tsx`) implements hover (mouse only) / focus as tooltip with
`aria-describedby`, click/tap as non-modal dialog with focus trap, Esc everywhere.
