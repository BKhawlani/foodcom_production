import { copyFile, lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { resolve, join, relative, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const [mode, ...args] = process.argv.slice(2);
if (!(["baseline", "cms"].includes(mode))) throw new Error("Usage: node scripts/build-site.mjs baseline --out <dir> | cms --input <export-dir> --out <dir>");
function option(name) { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; }
async function copyTree(source, destination) {
  const info = await lstat(source);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe public directory: ${source}`);
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Public assets cannot contain symlinks: ${from}`);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await copyFile(from, to);
    else throw new Error(`Public asset is not a regular file: ${from}`);
  }
}
const out = option("--out");
if (!out) throw new Error("--out must name a new isolated build directory");
const output = resolve(project, out);
const outputRelative = relative(project, output);
const previewRoot = process.env.FOODCOM_PREVIEW_BUILD_ROOT ? resolve(process.env.FOODCOM_PREVIEW_BUILD_ROOT) : null;
const inPreviewRoot = previewRoot && (output === previewRoot || output.startsWith(`${previewRoot}${sep}`));
if (!inPreviewRoot && (!outputRelative || outputRelative === ".." || outputRelative.startsWith(`..${sep}`))) throw new Error("Build output must stay inside the Astro project or configured preview root");
if (!inPreviewRoot && (outputRelative.includes(sep) || !outputRelative.startsWith("phase5-"))) throw new Error("Build output must be a new top-level phase5-* directory");
if (inPreviewRoot && (output === previewRoot || output.includes(`${sep}.work${sep}`) === false)) throw new Error("Preview output must stay in an isolated .work directory");
if (output === resolve(project, "dist") || output === resolve(project, "public")) throw new Error("Build output cannot target the active or source website directory");
try { await lstat(output); throw new Error(`Refusing to overwrite existing output: ${output}`); } catch (error) { if (error.code !== "ENOENT") throw error; }
const input = mode === "cms" ? option("--input") : undefined;
if (mode === "cms" && !input) throw new Error("CMS mode requires --input <export-dir>");
const siteTarget = option("--site") ?? "corporate";
if (!(siteTarget === "corporate" || siteTarget === "careers-portal")) throw new Error("--site must be corporate or careers-portal");
const publicTempRoot = process.env.FOODCOM_PREVIEW_BUILD_ROOT
  ? join(resolve(process.env.FOODCOM_PREVIEW_BUILD_ROOT), ".work") : project;
const publicDir = await mkdtemp(join(publicTempRoot, "public-"));
try {
  await copyTree(join(project, "public"), publicDir);
  if (mode === "cms") await copyTree(join(resolve(project, input), "public"), publicDir);
  await mkdir(output, { recursive: false });
  const env = { ...process.env, FOODCOM_BUILD_MODE: mode, FOODCOM_SITE_TARGET: siteTarget, FOODCOM_PUBLIC_DIR: publicDir,
    FOODCOM_OUT_DIR: output, ...(siteTarget === "careers-portal" ? { FOODCOM_ASTRO_CACHE_DIR: join(project, ".astro-careers-portal") } : {}) };
  if (input) env.FOODCOM_CMS_INPUT = resolve(project, input);
  const astro = join(project, "node_modules", "astro", "bin", "astro.mjs");
  const child = spawn(process.execPath, [astro, "build"], { cwd: project, env, stdio: "inherit" });
  const code = await new Promise((resolveCode, reject) => { child.once("error", reject); child.once("exit", resolveCode); });
  if (code !== 0) { await rm(output, { recursive: true, force: true }); process.exitCode = code ?? 1; }
} finally { await rm(publicDir, { recursive: true, force: true }); }
