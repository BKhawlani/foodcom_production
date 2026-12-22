# Phase 5 CMS build integration

Astro stays static. The exporter reads one immutable CMS revision, validates the snapshot and exact media records, and writes a versioned content contract plus only the public image files referenced by that revision. Astro validates the contract and manifest at build time, copies the exported public files into a temporary public tree, and generates a separate output directory. Visitors do not make CMS requests.

## Export one revision

Run from `Foodcom_website` in PowerShell. Use an existing revision ID; the exporter does not change draft or published pointers. The output directory must not already exist.

```powershell
$revisionId = "09e8b581-ef10-4692-aca7-7acc3c72d657"
docker compose -f ../Backend/docker-compose.yml run --rm -T --no-deps `
  --volume "${PWD}:/work" api `
  python -m scripts.export_cms_revision `
  --revision-id $revisionId `
  --output "/work/phase5-cms-input-$revisionId"
```

The directory contains `content.json`, `manifest.json`, and the selected revision’s public assets beneath `public/images/`. Files are content checked; an incomplete directory is rejected by the build adapter.

## Build isolated output

```powershell
# Existing website source content, as an explicitly selected baseline
npm run build:baseline -- --out phase5-baseline

# An explicit exported CMS revision
npm run build:cms -- `
  --input "phase5-cms-input-$revisionId" `
  --out "phase5-cms-site-$revisionId"
```

Both commands require a new output directory. They do not write to `dist/` or the active website output. CMS mode fails when the input, sections, locales, revision identity, media mapping, manifest, or any checksum is invalid.

## Serve and browser-check a build

```powershell
node scripts/serve-static.mjs "phase5-cms-site-$revisionId"
```

This serves only that generated static directory at `http://127.0.0.1:4338`. In another terminal, run the Phase 5 Playwright checks:

```powershell
npm exec -- playwright test --config=playwright.cms.config.ts
```

The Playwright config connects to the running server at port 4338. Screenshots are written to `output/playwright/cms-390.png`, `cms-820.png`, and `cms-1440.png`.

For baseline/CMS visual comparison, serve the baseline on port 4339 and run its matching test config:

```powershell
node scripts/serve-static.mjs phase5-baseline 4339
npm exec -- playwright test --config=playwright.baseline.config.ts
```

This saves the baseline screenshots as `output/playwright/baseline-390.png`, `baseline-820.png`, and `baseline-1440.png`.

## Checks

```powershell
npm run check
npm run typecheck
npm run build:baseline -- --out phase5-baseline
npm run build:cms -- --input "phase5-cms-input-$revisionId" --out "phase5-cms-site-$revisionId"
```
