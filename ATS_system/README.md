# FOODCOM Admin Portal

Use Node.js 24 and npm. With the local FastAPI Compose service running on port 8000, start the portal on port 4317.

```powershell
npm.cmd ci
npm.cmd run dev
```

Use the existing FastAPI account to sign in. The same-origin proxy keeps session cookies and PDF streaming on the portal origin. Use `npm.cmd run build` and `npm.cmd start` for a local check of the built portal. Follow the [VPS runbook](../DEPLOYMENT.md) for production.

The Playwright regression suite starts a fixture-only Vite server on port 4326. To launch the fixture UI manually, run `npx.cmd vite --mode fixture --host 127.0.0.1 --port 4326`. The isolated UI contains fictional applicants and supports synthetic empty and failure scenarios. Its PDFs and demo login are excluded from the deployed build. The live integration suite runs separately against FastAPI.

- [Deployment](../DEPLOYMENT.md)
- [Current API reference](../Backend/docs/API-REFERENCE.md)
- [Design system](DESIGN.md)
- [Workspace conventions](AGENTS.md)
