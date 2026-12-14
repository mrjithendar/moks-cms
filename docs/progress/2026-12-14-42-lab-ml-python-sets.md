## Lab: machine-learning Python sets (D-270, KAN-91, 2026-12-14)

- `seo-agent/lab/python-sets.toml`: new sets `ml` (scikit-learn, scipy), `onnx` (onnxruntime), `torch` (CPU build),
  `sentence-transformers` (with `carries`); header says scapy and impacket are left out by owner decision.
- `seo-agent/lab/sets/`: `ml.in`, `onnx.in`, `torch/pyproject.toml`, `sentence-transformers/pyproject.toml` and their
  locks; `compile.sh` also locks `*/pyproject.toml`.
- `seo-agent/app/tool_mirrors.py`: `+cpu` pins come from the PyTorch CPU index through the PyPI mirror.
  `seo-agent/app/lab_packages.py`: `carries`.
- Tests: `tests/test_lab_ml_sets.py` (new), `tests/test_lab_mirrors.py`. `uv run pytest tests/test_lab*.py -q`,
  `ruff check app tests` and `mypy` pass.
- Manual steps: none (the lab image and the tool cache carry the new locks on release).
- Live test (seo-agent at ced528ba, then d678adf2): `python3 -c "import sklearn, torch; print(sklearn.__version__,
  torch.__version__)"` printed `1.9.1 2.15.0+cpu` (sets ml and torch). sentence-transformers runs past the 180 s
  install time; see D-270.
