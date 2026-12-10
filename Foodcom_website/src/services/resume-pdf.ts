import { maxPageCount, maxPageImageBytes } from "./recruitment-contract.ts";
import { hasPdfSignature, resumeFileIssue, type ResumeIssue } from "./resume-validation.ts";

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvas: HTMLCanvasElement; viewport: ReturnType<PdfPage["getViewport"]>; background: string }):
    { promise: Promise<void> };
  cleanup(): void;
}

interface PdfModule {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: Record<string, unknown>): {
    promise: Promise<{ numPages: number; getPage(index: number): Promise<PdfPage> }>;
    destroy(): Promise<void>;
  };
}

// npm distributes the browser build. It is copied to this same-origin directory after Astro builds.
const pdfAssets = "/_careers/pdfjs/";
const pdfModule = pdfAssets + "pdf.mjs";

export class ResumeError extends Error {
  readonly issue: ResumeIssue;
  constructor(issue: ResumeIssue) {
    super(issue);
    this.issue = issue;
  }
}

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Cannot encode file"));
    reader.onerror = () => reject(new Error("Cannot read file"));
    reader.onabort = () => reject(new Error("File read aborted"));
    reader.readAsDataURL(blob);
  });
}

function encodePng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Cannot encode page")), "image/png");
  });
}

export async function prepareResume(file: File) {
  const issue = resumeFileIssue(file);
  if (issue) throw new ResumeError(issue);
  if (!await hasPdfSignature(file)) throw new ResumeError("invalidPdf");
  const pdfjs: PdfModule = await import(/* @vite-ignore */ pdfModule);
  pdfjs.GlobalWorkerOptions.workerSrc = pdfAssets + "pdf.worker.mjs";
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: pdfAssets + "cmaps/",
    standardFontDataUrl: pdfAssets + "standard_fonts/",
    wasmUrl: pdfAssets + "wasm/",
    iccUrl: pdfAssets + "iccs/",
    disableWorkerRendering: true,
    enableXfa: false,
    isEvalSupported: false,
    canvasMaxAreaInBytes: 64_000_000,
    stopAtErrors: true,
  });
  try {
    let documentPdf;
    try { documentPdf = await task.promise; }
    catch { throw new ResumeError("invalidPdf"); }
    if (documentPdf.numPages < 1) throw new ResumeError("invalidPdf");
    if (documentPdf.numPages > maxPageCount) throw new ResumeError("tooManyPages");

    const page_images: string[] = [];
    let bytes = 0;
    for (let index = 1; index <= documentPdf.numPages; index++) {
      const page = await documentPdf.getPage(index);
      const original = page.getViewport({ scale: 150 / 72 });
      const scale = Math.min(1, 4096 / Math.max(original.width, original.height),
        Math.sqrt(12_000_000 / (original.width * original.height)));
      if (!Number.isFinite(scale) || scale <= 0) throw new ResumeError("invalidPdf");
      const viewport = page.getViewport({ scale: scale * 150 / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      try {
        await page.render({ canvas, viewport, background: "#ffffff" }).promise;
        const image = await encodePng(canvas);
        bytes += image.size;
        if (bytes > maxPageImageBytes) throw new ResumeError("pageImagesTooLarge");
        page_images.push(await dataUrl(image));
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    }
    return { resume: await dataUrl(file), page_images };
  } finally {
    await task.destroy().catch(() => {});
  }
}
