import type { translate } from "../i18n/translations.ts";

type TranslationKey = Parameters<typeof translate>[1];

interface CompanyAddress {
  label: TranslationKey;
  postalCode: string;
  unclassifiedNumbers?: readonly string[];
}

interface CompanyLocation {
  id: string;
  name: TranslationKey;
  latitude: number;
  longitude: number;
  address: CompanyAddress;
  phone?: `+${number}`;
  directionsUrl: `https://${string}`;
}

interface CompanyConfig {
  name: { ar: string; en: string };
  nameKey: "companyName";
  siteUrl: `https://${string}`;
  logo: { src: string; width: number; height: number };
  logoLabel: { ar: string; latin: string };
  contact: {
    email: string;
    phone?: `+${number}`;
    address?: CompanyAddress;
    locations: readonly [CompanyLocation, ...CompanyLocation[]];
  };
  legal: {
    privacyPolicy?: `/${string}`;
  };
  social?: readonly { name: string; url: string }[];
}

const mainAddress: CompanyAddress = {
  label: "footerAddress",
  postalCode: "24343",
  unclassifiedNumbers: ["3736", "6794"],
};
const mainPhone = "+966557093691";

export const company: CompanyConfig = {
  name: { ar: "شركة فودكوم للإعاشة", en: "Foodcom Catering" },
  nameKey: "companyName",
  siteUrl: "https://foodcom.sa",
  logo: { src: "/images/brand/foodcom-lockup.webp", width: 432, height: 159 },
  logoLabel: { ar: "فودكوم", latin: "FOODCOM" },
  contact: {
    email: "info@foodcom.sa",
    phone: mainPhone,
    address: mainAddress,
    locations: [{
      id: "makkah",
      name: "companyName",
      latitude: 21.3992598,
      longitude: 39.7402828,
      address: mainAddress,
      phone: mainPhone,
      directionsUrl: "https://maps.app.goo.gl/TK91DM7DcokAR8Dq9",
    }],
  },
  legal: {},
};
