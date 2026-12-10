import ar from "../content/ar/careers.json" with { type: "json" };
import en from "../content/en/careers.json" with { type: "json" };
import tr from "../content/tr/careers.json" with { type: "json" };
import id from "../content/id/careers.json" with { type: "json" };
import type { Locale } from "../config/locales.ts";

export type CareersCopy = typeof ar;
export const careersCopy = { ar, en, tr, id } satisfies Record<Locale, CareersCopy>;
