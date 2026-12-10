interface CompanyConfig {
  name: { ar: string; en: string };
  nameKey: "companyName";
  siteUrl: `https://${string}`;
  logo: { src: string; width: number; height: number };
  logoLabel: { ar: string; latin: string };
  contact: {
    email: string;
    address?: {
      label: "footerAddress";
      postalCode: string;
      unclassifiedNumbers: readonly string[];
    };
  };
  legal: {
    privacyPolicy?: `/${string}`;
  };
  social?: readonly { name: string; url: string }[];
}

export const company: CompanyConfig = {
  name: { ar: "شركة فودكوم للإعاشة", en: "Foodcom Catering" },
  nameKey: "companyName",
  siteUrl: "https://foodcom.sa",
  logo: { src: "/images/brand/foodcom-lockup.webp", width: 432, height: 159 },
  logoLabel: { ar: "فودكوم", latin: "FOODCOM" },
  contact: {
    email: "info@foodcom.sa",
    address: {
      label: "footerAddress",
      postalCode: "24343",
      unclassifiedNumbers: ["3736", "6794"],
    },
  },
  legal: {},
};
