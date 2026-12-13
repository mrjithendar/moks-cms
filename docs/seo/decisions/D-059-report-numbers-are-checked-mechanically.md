## D-59 Report numbers are checked mechanically
The Report Crew gets labelled, pre-formatted facts; `check_numbers` requires every number in the narrative to equal a
fact at the precision written, and ISO dates to be period dates. A mismatch fails the run (`report_mismatch`): the
narrative is neither stored nor emailed. The numbers-only PDF is still saved, since its figures come straight from the
data. The web callback refuses to store a narrative whose check didn't pass (second gate).
