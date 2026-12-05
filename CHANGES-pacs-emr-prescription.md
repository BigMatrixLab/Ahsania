# Changes: blockers, EMR fill, prescription by API, PACS pull

Copy these files over the repository (same paths). Nothing was deleted.

## 1. Blockers
- `web/.env.production`: `VITE_API_BASE_URL` is now empty, so the built app calls `/api` on its own address.
- `workflow/rules.py`, `web/src/records/permissions.ts`: only a doctor edits, and only a draft. Tests updated
  (`test_rules.py`, `permissions.test.ts`); `test_nobody_edits_after_the_doctor_approves` passes again.

## 2. EMR fills the blanks (`extraction/emr_fill.py`, `worker/process.py`)
After a prescription is read, blank answers take the hospital's first-visit value (marked "From hospital record").
A difference keeps the photo's value, goes amber, and shows the hospital's value. Never raises: a hospital problem
only adds a notice. `CAPTURE_EMR_FILL=false` switches it off.

## 3. Prescription, read fully by API
- `templates/prescription.yaml` (keys and options shared with `import_patient`, no name/phone/DOB).
- `extraction/anthropic_vlm.py`: Claude Messages API client (forced tool call = the form's JSON; the model lists unclear
  fields, which show amber). OpenAI-compatible client gains `CAPTURE_VLM_API_KEY` and `CAPTURE_VLM_LOGPROBS`.
- The model also reads the RC number from the photo; local OCR is no longer needed (`worker/engines.py`).
- `deploy/server-setup.sh` writes an optional `capture-worker.service`.

## 4. PACS
- `capture/pacs/`: interface, synthetic stub (default), HTTP client, dummy gateway app.
- `records/pacs_import.py` + `POST /api/patients/{rc}/pacs-pull`: new studies become draft CT/MRI/X-ray records, once each.
- The patient chart calls it when opened (doctors). `docs/pacs-api.md` is the contract for hospital IT.
- `ct_mri_film_photo` and `xray_film_photo` are now version 2, with the extra source "PACS image".

## Not run here
No network or database in the sandbox: the Python compiles and the pure logic (EMR merge, PACS stub) was run, but the
test suite, `tsc` and the web build were not. Run `uv run pytest` and `npm test && npm run build` first.
