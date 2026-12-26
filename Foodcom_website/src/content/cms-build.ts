import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { localeInfo, locales, type Locale } from "../config/locales.ts";
import { careersCopy, type CareersCopy } from "../i18n/careers.ts";

const SECTION_KEYS = ["home.hero", "home.about", "home.capabilities", "home.services", "home.why_choose_us",
  "home.partners", "careers.hero", "careers.editorial", "contact.hero", "contact.editorial",
  "contact.information", "footer.editorial", "site.branding"] as const;
const SECTION_FIELDS: Record<(typeof SECTION_KEYS)[number], string[]> = {
  "home.hero": ["slides"], "home.about": ["eyebrow", "heading", "paragraphs", "images"],
  "home.capabilities": ["eyebrow", "heading", "intro", "metrics"],
  "home.services": ["eyebrow", "heading", "intro_heading", "intro", "items"],
  "home.why_choose_us": ["eyebrow", "heading", "items"], "home.partners": ["eyebrow", "heading", "description", "items"],
  "careers.hero": ["desktop", "mobile", "alt"],
  "careers.editorial": ["seo_description", "hero_heading", "hero_intro", "workplace_heading", "workplace_paragraphs", "openings_heading", "openings_intro", "application_heading", "application_intro", "portal_hero_cta_label", "portal_cta_heading", "portal_cta_description", "portal_cta_button_label"],
  "contact.hero": ["desktop", "mobile", "alt"],
  "contact.editorial": ["title", "description", "intro", "details_heading", "location_heading", "form_heading", "form_intro"],
  "contact.information": ["email", "phone", "address", "postal_code", "map_link", "location_name"],
  "footer.editorial": ["slogan_first", "slogan_second", "cta_message", "cta_action", "copyright", "mina_image"],
  "site.branding": ["company_name", "logo"],
};

const CAREERS_PORTAL_DEFAULT_FIELDS = [
  ["portal_hero_cta_label", "portalHeroCta"],
  ["portal_cta_heading", "portalCtaHeading"],
  ["portal_cta_description", "portalCtaDescription"],
  ["portal_cta_button_label", "portalCtaButton"],
] as const satisfies ReadonlyArray<readonly [string, keyof Pick<CareersCopy,
  "portalHeroCta" | "portalCtaHeading" | "portalCtaDescription" | "portalCtaButton">]>;

export interface CmsBuildInput {
  contract_version: 1;
  revision_id: string;
  revision_number: number;
  schema_version: 1;
  locales: Locale[];
  sections: Record<string, Record<string, unknown>>;
  media: Record<string, { url: string; sha256: string; width: number | null; height: number | null; mimeType: string }>;
}

export function normalizeLegacyCareersEditorial(contract: CmsBuildInput): void {
  const editorial = contract.sections["careers.editorial"];
  if (!editorial || typeof editorial !== "object" || Array.isArray(editorial)) return;
  for (const [field, copyKey] of CAREERS_PORTAL_DEFAULT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(editorial, field)) continue;
    editorial[field] = {
      values: Object.fromEntries(locales.map((locale) => [locale, careersCopy[locale][copyKey]])),
    };
  }
}

function cmsMode(): boolean {
  const mode = process.env.FOODCOM_BUILD_MODE ?? "baseline";
  if (mode !== "baseline" && mode !== "cms") throw new Error(`Unsupported FOODCOM_BUILD_MODE: ${mode}`);
  return mode === "cms";
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function readRegularFile(path: string): Buffer {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`CMS build input is not a regular file: ${path}`);
  return readFileSync(path);
}

function collectExportedFiles(directory: string, relativePath = ""): string[] {
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`CMS export contains an unsafe directory: ${directory}`);
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`CMS export contains a symbolic link: ${path}`);
    const child = relativePath ? `${relativePath}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...collectExportedFiles(path, child));
    else if (entry.isFile()) found.push(child);
    else throw new Error(`CMS export contains a non-regular asset: ${path}`);
  }
  return found;
}

function validateMediaReferences(node: unknown, media: CmsBuildInput["media"], publicRoot: string, seen: Set<string>): void {
  if (Array.isArray(node)) return node.forEach((item) => validateMediaReferences(item, media, publicRoot, seen));
  if (!node || typeof node !== "object") return;
  const value = node as Record<string, unknown>;
  if ("media_id" in value || "src" in value) {
    const id = value.media_id;
    const src = value.src;
    if (typeof id !== "string" || typeof src !== "string" || !media[id] || media[id].url !== src)
      throw new Error(`CMS build input contains an unmapped media reference: ${String(id)}`);
    seen.add(id);
    if (!src.startsWith("/images/") || src.includes("..") || src.includes("\\") || src.includes("%") || src.includes("?") || src.includes("#") || isAbsolute(src.slice(1)))
      throw new Error(`CMS build input contains an unsafe media URL: ${src}`);
    const target = resolve(publicRoot, `.${src}`);
    if (!target.startsWith(`${resolve(publicRoot)}${sep}`)) throw new Error(`CMS media escapes public output: ${src}`);
  }
  Object.values(value).forEach((child) => validateMediaReferences(child, media, publicRoot, seen));
}

function validateLocalizedValues(node: unknown, path = "content"): void {
  if (Array.isArray(node)) return node.forEach((item, index) => validateLocalizedValues(item, `${path}[${index}]`));
  if (!node || typeof node !== "object") return;
  const value = node as Record<string, unknown>;
  if (Object.keys(value).length === 1 && "values" in value) {
    const values = value.values;
    if (!values || typeof values !== "object" || Array.isArray(values) || typeof (values as Record<string, unknown>).ar !== "string")
      throw new Error(`CMS localized fallback is invalid at ${path}`);
    for (const [locale, text] of Object.entries(values)) {
      if (!locales.includes(locale as Locale) || typeof text !== "string") throw new Error(`CMS localized value is invalid at ${path}.${locale}`);
    }
    return;
  }
  Object.entries(value).forEach(([key, child]) => validateLocalizedValues(child, `${path}.${key}`));
}

let cached: CmsBuildInput | null | undefined;
export function getCmsBuildInput(): CmsBuildInput | null {
  if (!cmsMode()) return null;
  if (cached) return cached;
  const inputDir = process.env.FOODCOM_CMS_INPUT;
  if (!inputDir) throw new Error("CMS build requires FOODCOM_CMS_INPUT pointing to one exported revision directory");
  const root = resolve(inputDir);
  const rootInfo = lstatSync(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error(`CMS input must be a regular directory: ${root}`);
  let contractBytes: Buffer;
  let contract: CmsBuildInput;
  let manifest: Record<string, unknown>;
  try {
    contractBytes = readRegularFile(resolve(root, "content.json"));
    contract = JSON.parse(contractBytes.toString("utf8")) as CmsBuildInput;
    manifest = JSON.parse(readRegularFile(resolve(root, "manifest.json")).toString("utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`Unable to read complete CMS build input at ${root}: ${String(error)}`);
  }
  if (contract.contract_version !== 1 || contract.schema_version !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(contract.revision_id) ||
      manifest.contract_version !== 1 || manifest.revision_id !== contract.revision_id ||
      manifest.content_sha256 !== sha256(contractBytes)) throw new Error("CMS build input contract or manifest integrity check failed");
  if (JSON.stringify(contract.locales) !== JSON.stringify(locales) ||
      Object.keys(contract.sections).sort().join("|") !== [...SECTION_KEYS].sort().join("|"))
    throw new Error("CMS build input has incompatible locales or incomplete section inventory");
  if (!Number.isInteger(contract.revision_number) || contract.revision_number < 1) throw new Error("CMS revision identity is invalid");
  const manifestMedia = manifest.media as Record<string, string>;
  const manifestUrls = Object.keys(manifestMedia ?? {}).sort();
  const contractUrls = [...new Set(Object.values(contract.media).map((asset) => asset.url))].sort();
  if (JSON.stringify(manifestUrls) !== JSON.stringify(contractUrls)) throw new Error("CMS manifest asset inventory does not match the contract");
  const exportPublic = resolve(root, "public");
  const diskUrls = collectExportedFiles(exportPublic).map((path) => {
    if (!path.startsWith(`images${sep}`) && !path.startsWith("images/")) throw new Error(`Unexpected file in CMS export: ${path}`);
    return `/images/${path.slice("images/".length).replaceAll(sep, "/")}`;
  }).sort();
  if (JSON.stringify(diskUrls) !== JSON.stringify(manifestUrls)) throw new Error("CMS export contains missing or unreferenced files");
  for (const [mediaId, asset] of Object.entries(contract.media)) {
    if (!asset || !manifestMedia || manifestMedia[asset.url] !== asset.sha256 || !/^media-[a-f0-9]{64}$/.test(mediaId))
      throw new Error(`CMS media mapping is absent from the manifest: ${mediaId}`);
  }
  for (const [url, checksum] of Object.entries(manifestMedia ?? {})) {
    if (!url.startsWith("/images/") || url.includes("..") || typeof checksum !== "string") throw new Error(`Invalid CMS manifest asset: ${url}`);
    const assetPath = resolve(exportPublic, `.${url}`);
    if (!assetPath.startsWith(`${exportPublic}${sep}`)) throw new Error(`CMS asset path escapes export: ${url}`);
    const bytes = readRegularFile(assetPath);
    if (sha256(bytes) !== checksum) throw new Error(`CMS asset checksum mismatch: ${url}`);
  }
  normalizeLegacyCareersEditorial(contract);
  for (const section of SECTION_KEYS) {
    const value = contract.sections[section];
    if (!value || typeof value !== "object" || SECTION_FIELDS[section].some((field) => !(field in value)))
      throw new Error(`CMS section is incomplete: ${section}`);
  }
  validateLocalizedValues(contract.sections);
  const referencedMedia = new Set<string>();
  validateMediaReferences(contract.sections, contract.media, resolve(root, "public"), referencedMedia);
  if (referencedMedia.size !== Object.keys(contract.media).length) throw new Error("CMS contract contains unused media mappings");
  cached = contract;
  return contract;
}

export function cmsSection<T extends Record<string, unknown>>(key: string, locale: Locale): T | null {
  const input = getCmsBuildInput();
  if (!input) return null;
  if (!input.locales.includes(locale)) throw new Error(`CMS build input does not include locale: ${locale}`);
  const section = input.sections[key];
  if (!section) throw new Error(`CMS section missing: ${key}`);
  return section as T;
}

export function cmsText(value: unknown, locale: Locale): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const values = (value as { values?: Partial<Record<Locale, string>> }).values;
    if (values) return values[locale]?.trim() || values.ar?.trim() || "";
    const copies = value as Partial<Record<Locale, string>>;
    return copies[locale] ?? copies.ar ?? "";
  }
  return "";
}

export function cmsLocalizedText(value: unknown, locale: Locale) {
  return { text: cmsText(value, locale), lang: locale, dir: localeInfo[locale].direction };
}

export function cmsImageUrl(reference: unknown): string {
  if (!reference || typeof reference !== "object" || typeof (reference as { src?: unknown }).src !== "string")
    throw new Error("CMS image reference is incomplete");
  return (reference as { src: string }).src;
}

export function cmsSrcset(reference: any): string | undefined {
  if (!reference || !Array.isArray(reference.srcset) || reference.srcset.length === 0) return undefined;
  return reference.srcset.map((candidate: { src: string; width: number }) => `${candidate.src} ${candidate.width}w`).join(", ");
}

export function cmsMediaQuery(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  const query = value.trim();
  return query.startsWith("(") ? query : `(max-width: ${query})`;
}
