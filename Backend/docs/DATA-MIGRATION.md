# Offline data migration

Export Sheets as one JSON object keyed by original tab names. Each value is a JSON array of row objects keyed by column name. Export the original PDFs separately, named using the Drive file ID plus .pdf. Use the approved export and synthetic fixtures in rehearsal. The importer never connects to Google, executes source scripts, sends data to AI or mutates the source.

```text
python -m scripts.import_legacy /import/sheets.json /import/pdfs --report /output/dry-run.json
python -m scripts.import_legacy /import/sheets.json /import/pdfs --apply --report /output/apply.json
```

Mount source data read-only and reports in a restricted writable directory in the container. Dry runs do not open a database connection. The report identifies quarantined rows by tab and source row ordinal with a safe reason. An import with quarantine exits with code 2. Reconcile counts and repair source data or mappings, then rerun. A matching prior primary ID is treated as existing after core identity checks. Resume files are checked against the prior row. The importer preserves original IDs, optional receipt hashes and references, parses timezone-aware timestamps, rejects duplicate IDs/orphans and validates PDF size/hash/structure. Legacy numeric phones are stringified when safe, and lost leading zeros are unrecoverable. Legacy submitted/AI provenance can remain unknown.

Imported users are disabled and receive no roles. Approved administrators provision and activate verified identities separately. Legacy unrecognized settings are quarantined and diagnostics preserve only audit event metadata. Retain source image and Drive metadata in the restricted source bundle as required. Processing can restart from original PDFs after approved ownership transfer. Keep AI off during import, and ensure legacy trigger ownership is reconciled before enabling the new worker.
