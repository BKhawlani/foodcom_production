import type { Locale } from "../config/locales.ts";

export const portalLocales = ["ar", "en"] as const;

export const portalLanguages: ReadonlyArray<{ locale: Locale; label: string }> = [
  { locale: "ar", label: "العربية" },
  { locale: "en", label: "English" },
];

export const portalCopy = {
  ar: {
    title: "الوظائف في فودكوم", description: "اكتشف فرص العمل المتاحة وانضم إلى فريق فودكوم.",
    identity: "التوظيف", languages: "اختيار اللغة", login: "تسجيل الدخول", corporate: "موقع فودكوم الرسمي",
    search: "ابحث بالمسمى الوظيفي", searchPlaceholder: "مثال: مدير مطبخ", locationFilter: "الموقع", allLocations: "جميع المواقع",
    viewDetails: "عرض التفاصيل", closeDetails: "إغلاق تفاصيل الوظيفة", apply: "التقديم لهذه الوظيفة",
    noFilteredJobs: "لا توجد وظائف تطابق معايير البحث.", retry: "إعادة المحاولة",
    entryTitle: "بوابة التقديم قريباً", entryBody: "لم يتم تفعيل تسجيل الدخول والتقديم بعد. يمكنك متابعة تصفح الوظائف والعودة لاحقاً.",
    entrySaved: "حُفظ اختيارك لهذه الجلسة للمتابعة عند إتاحة التقديم.", entryNotSaved: "تعذر حفظ اختيارك في هذه الجلسة. يمكنك إعادة اختيار الوظيفة لاحقاً.",
    loginBody: "ستتوفر خدمة دخول المرشحين في المرحلة القادمة. يمكنك الآن تصفح الوظائف المتاحة.",
    generalBody: "سيصبح التقديم العام متاحاً عند إطلاق بوابة المرشحين. لم يتم إرسال أي طلب.", close: "إغلاق",
    sessionUnavailable: "تعذر التحقق من جلسة الدخول. حاول مجدداً.",
  },
  en: {
    title: "Careers at Foodcom", description: "Explore open opportunities and build your career with Foodcom.",
    identity: "Careers", languages: "Choose language", login: "Log in", corporate: "Foodcom corporate website",
    search: "Search job titles", searchPlaceholder: "For example, Kitchen Manager", locationFilter: "Location", allLocations: "All locations",
    viewDetails: "View details", closeDetails: "Close job details", apply: "Apply for this position",
    noFilteredJobs: "No vacancies match your search.", retry: "Try again",
    entryTitle: "Applications are coming soon", entryBody: "Candidate sign-in and applications are not available yet. You can continue browsing and return later.",
    entrySaved: "Your selection is saved for this session so it can be continued when applications open.", entryNotSaved: "Your selection could not be saved in this session. You can choose the vacancy again later.",
    loginBody: "Candidate sign-in will be available in the next phase. You can browse open roles now.",
    generalBody: "General applications will be available when the Candidate Portal launches. Nothing has been submitted.", close: "Close",
    sessionUnavailable: "Your session could not be verified. Please try again.",
  },
  tr: {
    title: "Foodcom’da kariyer", description: "Açık pozisyonları keşfedin ve Foodcom’da kariyerinize yön verin.",
    identity: "Kariyer", languages: "Dil seçin", login: "Giriş yap", corporate: "Foodcom kurumsal web sitesi",
    search: "Pozisyon adına göre ara", searchPlaceholder: "Örneğin, Mutfak Müdürü", locationFilter: "Konum", allLocations: "Tüm konumlar",
    viewDetails: "Detayları görüntüle", closeDetails: "Pozisyon detaylarını kapat", apply: "Bu pozisyona başvur",
    noFilteredJobs: "Aramanızla eşleşen açık pozisyon yok.", retry: "Yeniden dene",
    entryTitle: "Başvurular yakında açılacak", entryBody: "Aday girişi ve başvurular henüz kullanılamıyor. Pozisyonları inceleyip daha sonra tekrar dönebilirsiniz.",
    entrySaved: "Başvurular açıldığında devam edebilmeniz için seçiminiz bu oturumda saklandı.", entryNotSaved: "Seçiminiz bu oturumda saklanamadı. Pozisyonu daha sonra yeniden seçebilirsiniz.",
    loginBody: "Aday girişi bir sonraki aşamada kullanılabilir olacak. Açık pozisyonları şimdi inceleyebilirsiniz.",
    generalBody: "Genel başvurular Aday Portalı açıldığında kullanılabilir olacak. Herhangi bir başvuru gönderilmedi.", close: "Kapat",
    sessionUnavailable: "Oturumunuz doğrulanamadı. Lütfen tekrar deneyin.",
  },
  id: {
    title: "Karier di Foodcom", description: "Jelajahi lowongan yang tersedia dan bangun karier bersama Foodcom.",
    identity: "Karier", languages: "Pilih bahasa", login: "Masuk", corporate: "Situs resmi Foodcom",
    search: "Cari berdasarkan nama posisi", searchPlaceholder: "Contoh: Manajer Dapur", locationFilter: "Lokasi", allLocations: "Semua lokasi",
    viewDetails: "Lihat detail", closeDetails: "Tutup detail posisi", apply: "Lamar posisi ini",
    noFilteredJobs: "Tidak ada lowongan yang cocok dengan pencarian Anda.", retry: "Coba lagi",
    entryTitle: "Lamaran segera tersedia", entryBody: "Masuk kandidat dan pengajuan lamaran belum tersedia. Anda dapat melihat lowongan dan kembali nanti.",
    entrySaved: "Pilihan Anda disimpan untuk sesi ini agar dapat dilanjutkan saat lamaran dibuka.", entryNotSaved: "Pilihan Anda tidak dapat disimpan dalam sesi ini. Anda dapat memilih posisi kembali nanti.",
    loginBody: "Masuk kandidat tersedia pada tahap berikutnya. Anda dapat melihat lowongan sekarang.",
    generalBody: "Lamaran umum tersedia saat Portal Kandidat diluncurkan. Tidak ada lamaran yang dikirim.", close: "Tutup",
    sessionUnavailable: "Sesi Anda tidak dapat diverifikasi. Silakan coba lagi.",
  },
} as const satisfies Record<Locale, {
  title: string; description: string; identity: string; languages: string; login: string; corporate: string;
  search: string; searchPlaceholder: string; locationFilter: string; allLocations: string; viewDetails: string;
  closeDetails: string; apply: string; noFilteredJobs: string; retry: string; entryTitle: string; entryBody: string;
  entrySaved: string; entryNotSaved: string; loginBody: string; generalBody: string; close: string; sessionUnavailable: string;
}>;
