## D-75 STL in numpy, not statsmodels
The brief names statsmodels for STL, and the rules allow a new library only if nothing installed can do the job.
statsmodels needs pandas and patsy (~100 MB installed) for one function; STL is iterated LOESS, which numpy does.
`app/seo_ml/stl.py` follows Cleveland et al. (1990), with a vectorised LOESS for evenly spaced days that matches the
reference loop to 1e-15 (tested), and yearly seasonality by a second STL pass (MSTL-style). Decay detection adds a
last-week confirmation to the brief's conditions, because STL's trend at the end of a series cannot yet tell a dip that
just ended from a decline. The detector was designed on one seed range and is judged on a held-out range.
