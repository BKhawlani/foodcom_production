import type { Locale } from "../config/locales.ts";
import ar from "../content/ar/contact.json" with { type: "json" };
import en from "../content/en/contact.json" with { type: "json" };
import tr from "../content/tr/contact.json" with { type: "json" };
import id from "../content/id/contact.json" with { type: "json" };

export type ContactCopy = typeof en;
export const contactCopy = { ar, en, tr, id } satisfies Record<Locale, ContactCopy>;
