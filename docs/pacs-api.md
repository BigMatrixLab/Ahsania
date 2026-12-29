# PACS gateway: what the capture server needs from the hospital's scan archive

This is the short contract for the scan archive (PACS). The capture server asks for a patient's CT, MRI and chest
X-ray studies by RC number whenever a doctor opens that patient, and keeps the images as draft records.

Hospital IT or NSU puts a small **gateway** in front of the PACS that speaks this contract. The gateway can be a few
dozen lines over DICOMweb (QIDO-RS to list, WADO-RS `rendered` to get a JPEG), over a DIMSE C-FIND/C-MOVE client, or
whatever the PACS supports. A dummy gateway that follows this contract is in the repository, so the app can be tried
and the gateway tested against the same behaviour:

```
uv run python -m capture.pacs.dummy_app --port 9100 --token dummy-token
```

## Calls

Both calls carry `Authorization: Bearer <token>`. Answers are JSON except the image.

### 1. List a patient's studies

`GET /studies?patient=RC12345`

```json
[
  {
    "study_id": "1.2.840.113619.2.55.3.604688.1",
    "modality": "CT",
    "study_date": "2026-03-07",
    "description": "CT chest with contrast",
    "view": null,
    "images": [
      {"id": "1", "label": "series 3, image 45"},
      {"id": "2", "label": "series 3, image 60"}
    ]
  }
]
```

| Field | Rule |
|---|---|
| `study_id` | The PACS's own ID (the DICOM Study Instance UID is fine). Opaque to us; used in the image call. |
| `modality` | DICOM code. We use `CT`, `MR` (or `MRI`), and for chest X-ray `CR`, `DX` or `RG`. Anything else is listed but not imported. |
| `study_date` | `YYYY-MM-DD`, the date the study was done. Not in the future. |
| `description` | Optional free text. Not stored. |
| `view` | Optional. For a chest X-ray: `PA`, `AP` or `lateral`. When missing, the doctor picks it. |
| `images` | The **key images**, best first. We keep the first 4 per study (`CAPTURE_PACS_MAX_IMAGES`). A study with no images is skipped. |

- Newest study first. An unknown RC number answers `200 []` or `404`; both mean "no scans".
- Only studies of this patient. The RC number is the only patient identifier we send or want back.

### 2. Get one image

`GET /studies/{study_id}/images/{image_id}` answers `200`, `Content-Type: image/jpeg`.

- **Already rendered as a JPEG** (window and level applied, like the viewer shows it), at most 10 MB.
- **No EXIF or other metadata** in the JPEG. The server refuses a JPEG that has any.
- **No patient name, date of birth or ID burned into the pixels**, if the PACS can leave them out. The MoU forbids
  names; the gateway is the place to drop them. The server never receives a DICOM file or its header.

## Errors

| Answer | What we do |
|---|---|
| `401` / `403` | Treated as "PACS not reachable". The doctor sees a notice and can still add scans by photo. |
| `5xx`, timeout | The same. The next visit asks again. |
| `404` on an image | That study is skipped this time and tried again next visit. |

## What the server does with the answer

- One draft record per study, of the **CT / MRI** form (CT, MR) or the **Chest X-ray** form (CR, DX, RG), with the
  study date, modality and view filled in and "Photographed from" set to **PACS image**.
- A study is brought in **once**. A study whose draft a doctor deleted is not brought back.
- The draft goes through the usual review: doctor approves, then admin approves. CT and X-ray pairing works as for photos.

## Switching on

In `/etc/capture/capture.env`:

```
CAPTURE_PACS=http
CAPTURE_PACS_URL=https://pacs-gateway.example.org
CAPTURE_PACS_TOKEN=...
CAPTURE_PACS_TIMEOUT_S=30
```

then `systemctl restart capture-api`. `CAPTURE_PACS=off` (the default) brings in no scans; `stub` now means the same.

## Questions for hospital IT

1. Does the PACS speak DICOMweb (QIDO-RS, WADO-RS), or only DIMSE? Who writes the gateway, and where does it run?
2. Can the gateway pick the key images (for a CT, the slices the radiologist flagged or the report refers to), or
   should we take the first N?
3. Can the PACS find a patient by the RC number, or is the RC number held in a different DICOM tag (PatientID,
   OtherPatientIDs, AccessionNumber)?
4. Can names be removed from the rendered pixels?
5. Which network path will the capture server use, and what is the token's rotation policy?
