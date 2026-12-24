import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const project = fileURLToPath(new URL("..", import.meta.url));
const astro = join(project, "node_modules", "astro", "bin", "astro.mjs");
const child = spawn(process.execPath, [astro, "dev", "--ignore-lock", "--host", "127.0.0.1", "--port", "4322"], {
  cwd: project,
  env: { ...process.env, FOODCOM_SITE_TARGET: "careers-portal", FOODCOM_ASTRO_CACHE_DIR: join(project, ".astro-careers-portal") },
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.once("error", (error) => { process.stderr.write(`Unable to start Careers Portal: ${error.message}\n`); process.exitCode = 1; });
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
