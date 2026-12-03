# EHR / EMR redesign of the web app

Desktop-first clinical workstation layout. Only the look and layout changed: no API, routing, data or permission logic.

## What changed
- **Theme** (`src/index.css`): clinical blue + navy chrome, cool slate neutrals, small radii, 14px base type on desktop. Token names are unchanged, so every page re-themes.
- **Shell** (`src/layout/Layout.tsx`): dark top bar with logo, quick RC-number search and user menu; fixed left navigation (Workspace / Patient records / Administration); slide-in drawer on small screens. The phone bottom tab bar is gone.
- **Dashboard** (`src/home/HomePage.tsx`): KPI tiles, worklist panels, quick-actions panel.
- **Patient registry** (`src/patients/PatientsPage.tsx`): dense table (ID, profile, records). Image pairing removed from the UI.
- **Patient chart** (`src/patients/PatientPage.tsx`, `PatientRecordTable.tsx`): sticky banner; tabs Patient record and Documents. Patient record is one editable table of every study variable (baseline, treatment, toxicity/outcome), saving by itself.
- **Records** (`RecordList`, `AllRecordsPage`, `RecordPage`, `FormRenderer`, `PageViewer`): worklist table, ruled section panels, denser inputs, wider form layout, sticky action bar.
- **Shared UI** (`src/ui/*`): new `Panel`/`Datum`, restyled PageHeader, StatusBadge, Notice, EmptyState, Skeleton, button/input recipes.
- **Login** (`src/auth/LoginPage.tsx`): split screen, identity panel plus sign-in card.

## Not verified
The sandbox had no network, so `npm install`, `npm run build` and the vitest/Playwright suites were not run. Files were syntax-checked with esbuild. Run `npm install && npm run typecheck && npm test` first.
