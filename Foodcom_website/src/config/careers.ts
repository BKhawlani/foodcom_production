import type { JobOpening } from "../services/recruitment.ts";

export const careerHero = {
  desktop: {
    src: "/images/careers/careers-hero-desktop-1672.webp",
    srcset: "/images/careers/careers-hero-desktop-1200.webp 1200w, /images/careers/careers-hero-desktop-1672.webp 1672w",
    // With object-fit: cover, the image may be wider than the viewport at tablet aspect ratios.
    sizes: "max(100vw, clamp(40.88rem, 120.82svh, 74.63rem))",
    width: 1672,
    height: 941,
  },
  mobile: {
    srcset: "/images/careers/careers-hero-mobile-560.webp 560w, /images/careers/careers-hero-mobile-752.webp 752w",
    sizes: "max(100vw, clamp(18.4rem, 54.4svh, 33.6rem))",
    width: 752,
    height: 940,
  },
};

export const jobOpenings: readonly JobOpening[] = [];
