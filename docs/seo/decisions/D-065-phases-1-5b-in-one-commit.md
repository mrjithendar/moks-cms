## D-65 Phases 1–5b in one commit
As in v3 (D-52): the Python flows, the web callbacks they call and the contract test that ties them together only build
and pass together. Phase 6 (deployment) and Phase 7 (docs, tests) are separate commits. Two owner requests made during
the work (the admin menu layout and the sync-history error popover) were committed separately so they can ship to master
on their own.
