# FOODCOM ATS

@C:\Users\Bashar Alkhawlani\.codex\RTK.md

- Work in this standalone workspace. Use synthetic applicants, documents, and accounts.
- Leave the existing Careers website, gateway, Apps Script, and production data stores outside this project's dependency graph.
- Keep route code in `src/features`, domain models in `src/domain`, repository adapters in `src/data`, and app composition in `src/app`.
- Keep external data validation at the data boundary. Preserve nulls, original text, and submitted versus extracted provenance.
- Place interface copy in both locale dictionaries. Use logical CSS properties and verify Arabic and English.
- Compose shared controls from `src/shared/ui` and use the CSS variables in `src/shared/styles/tokens.css`. Keep visible labels and keyboard interactions intact when extending a primitive.
- Use `lang` and `<bdi>` around original-language candidate text when its language is known. Use the shared locale helpers for interface dates and numbers.
- Keep `/__showcase` behind Vite's development-only route condition. Treat the demo session as a UI fixture. Store only its expiry marker.
- Derive overview metrics, chart buckets, field counts, and recent rows from the same repository snapshot. Keep candidate, application, resume, and queue counts distinct.
- Use candidate IDs for table rows and selection. Keep temporary search and filter state in the Candidates route group. Persist only column visibility and widths.
- Derive a profile's extraction, processing metadata, and PDF from its selected application and linked resume ID. Keep applicant-submitted data independent.
- Derive monitor totals from task records. Simulate retries only through the mock repository, with a mock Admin check and a shared snapshot update. Keep fixture error codes and provider configuration free of secrets.
- Use the workspace preferences provider for sidebar and table behavior. Keep the demo role in memory.
- Never add applicant PDFs to the synthetic asset folder. Regenerate only the fictional fixtures using `scripts/generate-synthetic-resumes.mjs`.
- Read DESIGN.md for visual conventions and ARCHITECTURE.md for data and integration boundaries.
- Run type checks, unit tests, browser tests, and a production build before marking the dashboard complete.
