# Capture server

FastAPI + PostgreSQL API for the AMCGH × NSU lung cancer data capture app.
Design: `../docs/superpowers/specs/2026-10-04-data-capture-design.md`, changed by `2026-10-05-two-panels-design.md`
(two roles, doctor and admin).

## Develop

```bash
uv sync                                        # Python 3.12 + dependencies
uv run pytest                                  # tests (start their own PostgreSQL)
uv run python -m capture.devserver --reset     # API on http://127.0.0.1:8000, demo users
```

Demo logins (password `demo-pass-123`): `doctor`, `doctor2`, `admin`.

## Operate

Configuration comes from `CAPTURE_*` environment variables (see `capture/config.py`):
`CAPTURE_DATABASE_URL`, `CAPTURE_STORAGE_DIR`, `CAPTURE_COOKIE_SECURE` (keep `true` behind HTTPS),
`CAPTURE_EXTRACTION_ENABLED` (`true` once a worker runs, see below).

```bash
uv run alembic upgrade head                    # migrate
uv run capture templates load                  # add new templates / versions from ../templates
uv run capture users create ID "Full Name" admin       # the first admin; admins add the rest under Accounts
uv run capture users deactivate ID
uv run capture eval                            # a model's accuracy on ../eval/golden (needs CAPTURE_VLM_URL)
uv run uvicorn capture.api.app:create_app --factory --host 127.0.0.1 --port 8000
```

## Reading the photos

The worker reads each upload with PaddleOCR on the CPU, then fills the form with plain rules (`capture/extraction/rules.py`). No GPU or model is needed. A rule that finds nothing leaves the field blank for the doctor. Uploads made with "I'll fill it myself" skip it.

```bash
uv sync --extra ocr                                                  # PaddleOCR + PaddlePaddle; models download on first use
uv run --extra ocr python -m capture.devserver --worker rules        # API + worker in one process; a page is read once
uv run --extra ocr python -m capture.devserver --worker rules --seed-demo   # plus made-up sample patients on an empty database
uv run --extra ocr capture eval --rules                              # score OCR + rules on ../eval/golden
uv run --extra ocr pytest -m paddle                                  # the real-OCR test (left out of plain `uv run pytest`)
uv run --extra ocr python -m capture.worker                          # a separate worker (API needs CAPTURE_EXTRACTION_ENABLED=true)
```

`CAPTURE_DEV_DATA` moves the dev server's data folder, so try-outs never touch `.devdata`. `--reset` wipes the chosen folder.

A plain `uv sync` removes the OCR extra again; `uv run` leaves it installed.

To use a model instead of rules later: `--worker vlm` (or `CAPTURE_READER=vlm` for `capture.worker`), with the model at `CAPTURE_VLM_URL` and its name in `CAPTURE_VLM_MODEL`. Fields below `CAPTURE_CONFIDENCE_THRESHOLD` (default 0.85) are shown amber. Keep `CAPTURE_OCR_ENABLE_MKLDNN=false` on Windows.

### Reading prescriptions with a hosted vision model (no GPU, no local OCR)

A photographed prescription (the **Prescription** form) can be read entirely by an API:

```
CAPTURE_EXTRACTION_ENABLED=true
CAPTURE_READER=vlm
CAPTURE_VLM_PROVIDER=anthropic          # or "openai" for any OpenAI-compatible server
CAPTURE_VLM_API_KEY=...
CAPTURE_VLM_MODEL=claude-sonnet-5-5     # the model name at the provider
CAPTURE_VLM_URL=https://api.anthropic.com
```

Run `python -m capture.worker` beside the API. With `anthropic`, the server needs no PaddleOCR and the worker is
light. The model also finds the RC number on the photo (`CAPTURE_VLM_READS_PATIENT_ID`, default true). Hosted APIs give
no token probabilities, so the model lists the fields it was unsure of; those show amber, the rest green. Doctors still
check every record before it goes to the admin.

**The photographed page leaves the server for the provider, and prescriptions carry the patient's name.** Switch this on
only after the hospital and the ethics committee have agreed in writing, and check the provider's data terms.

After the model has read the prescription, blanks are filled from the hospital system's first-visit record of the same
RC number (`CAPTURE_EMR_FILL`, default true; needs `CAPTURE_HOSPITAL`). The photo's own answers are never replaced: a
disagreement keeps the photo's value and shows the hospital's beside it.

### Scans from the PACS

Opening a patient asks the scan archive for that patient's CT, MRI and chest X-ray studies and keeps them as draft
records (`POST /api/patients/{rc}/pacs-pull`, repeat-safe). `CAPTURE_PACS=stub` (default) serves made-up scans. See
`docs/pacs-api.md` for the gateway contract; `python -m capture.pacs.dummy_app` runs a dummy gateway to try the
`CAPTURE_PACS=http` path.
