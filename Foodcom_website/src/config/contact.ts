const base = "/images/contact";

export const contactHero = {
  desktop: {
    src: `${base}/hero-desktop-1920.webp`,
    srcset: `${base}/hero-desktop-1200.webp 1200w, ${base}/hero-desktop-1920.webp 1920w`,
    sizes: "max(100vw, clamp(34.5rem, 102svh, 63rem))",
    width: 1920,
    height: 1280,
  },
  mobile: {
    srcset: `${base}/hero-mobile-560.webp 560w, ${base}/hero-mobile-800.webp 800w`,
    sizes: "max(100vw, clamp(18.4rem, 54.4svh, 33.6rem))",
    width: 800,
    height: 1000,
  },
};
