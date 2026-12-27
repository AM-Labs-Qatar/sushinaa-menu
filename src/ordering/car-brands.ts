import type { Lang } from "@/i18n/localize";

export type CarBrand = {
  id: string;
  name: string;
  ar: string;
  sprite: number;
  y: number;
};
// Logos are displayed from the owner's supplied references; no third-party requests.
export const CAR_BRANDS: readonly CarBrand[] = [
  { id: "212", name: "212", ar: "٢١٢", sprite: 1, y: 553 },
  { id: "acura", name: "Acura", ar: "أكيورا", sprite: 1, y: 710 },
  { id: "alfa-romeo", name: "Alfa Romeo", ar: "ألفا روميو", sprite: 1, y: 867 },
  {
    id: "aston-martin",
    name: "Aston Martin",
    ar: "أستون مارتن",
    sprite: 1,
    y: 1023,
  },
  { id: "audi", name: "Audi", ar: "أودي", sprite: 1, y: 1179 },
  { id: "avatr", name: "Avatar", ar: "أفاتار", sprite: 0, y: 0 },
  { id: "baic", name: "Baic", ar: "بايك", sprite: 2, y: 225 },
  { id: "baw", name: "BAW", ar: "باو", sprite: 0, y: 0 },
  { id: "bentley", name: "Bentley", ar: "بنتلي", sprite: 2, y: 379 },
  { id: "bestune", name: "Bestune", ar: "بيستون", sprite: 2, y: 535 },
  { id: "bmw", name: "BMW", ar: "بي إم دبليو", sprite: 1, y: 1649 },
  { id: "bugatti", name: "Bugatti", ar: "بوغاتي", sprite: 2, y: 691 },
  { id: "byd", name: "BYD", ar: "بي واي دي", sprite: 1, y: 1804 },
  { id: "cadillac", name: "Cadillac", ar: "كاديلاك", sprite: 2, y: 846 },
  { id: "camel", name: "Camel", ar: "جمل", sprite: 2, y: 1001 },
  { id: "changan", name: "Changan", ar: "شانجان", sprite: 2, y: 1157 },
  { id: "chery", name: "Chery", ar: "شيري", sprite: 2, y: 1312 },
  { id: "chevrolet", name: "Chevrolet", ar: "شيفروليه", sprite: 2, y: 1467 },
  { id: "chrysler", name: "Chrysler", ar: "كرايسلر", sprite: 2, y: 1622 },
  { id: "daihatsu", name: "Daihatsu", ar: "دايهاتسو", sprite: 2, y: 1934 },
  { id: "deepal", name: "Deepal", ar: "ديبال", sprite: 3, y: 232 },
  { id: "denza", name: "Denza", ar: "دينزا", sprite: 3, y: 386 },
  { id: "dodge", name: "Dodge", ar: "دودج", sprite: 3, y: 543 },
  { id: "dongfeng", name: "Dongfeng", ar: "دونغ فينغ", sprite: 2, y: 1777 },
  { id: "exeed", name: "Exeed", ar: "إكسيد", sprite: 3, y: 697 },
  { id: "ferrari", name: "Ferrari", ar: "فيراري", sprite: 3, y: 853 },
  { id: "fiat", name: "Fiat", ar: "فيات", sprite: 3, y: 1008 },
  { id: "ford", name: "Ford", ar: "فورد", sprite: 3, y: 1164 },
  { id: "forthing", name: "Forthing", ar: "فورثينغ", sprite: 3, y: 1319 },
  { id: "gac", name: "GAC", ar: "جي إيه سي", sprite: 3, y: 1475 },
  { id: "geely", name: "Geely", ar: "جيلي", sprite: 4, y: 259 },
  { id: "genesis", name: "Genesis", ar: "جينيسيس", sprite: 4, y: 414 },
  { id: "gmc", name: "GMC", ar: "جي إم سي", sprite: 3, y: 1630 },
  { id: "gwm-tank", name: "GWM Tank", ar: "جريت وول تانك", sprite: 3, y: 1786 },
  { id: "haval", name: "Haval", ar: "هافال", sprite: 4, y: 571 },
  { id: "honda", name: "Honda", ar: "هوندا", sprite: 4, y: 725 },
  { id: "hongqi", name: "Hongqi", ar: "هونشي", sprite: 4, y: 881 },
  { id: "hummer", name: "Hummer", ar: "هامر", sprite: 4, y: 1036 },
  { id: "hyundai", name: "Hyundai", ar: "هيونداي", sprite: 4, y: 1191 },
  { id: "icar", name: "ICAR", ar: "آي كار", sprite: 4, y: 1347 },
  { id: "icaur", name: "ICAUR", ar: "آيكاور", sprite: 4, y: 1501 },
  { id: "im", name: "IM", ar: "آي إم", sprite: 4, y: 1657 },
  { id: "ineos", name: "INEOS", ar: "إينيوس", sprite: 4, y: 1813 },
  { id: "infiniti", name: "Infiniti", ar: "إنفينيتي", sprite: 5, y: 262 },
  { id: "jac", name: "JAC", ar: "جاك", sprite: 5, y: 417 },
  { id: "jaecoo", name: "Jaecoo", ar: "جايكو", sprite: 5, y: 572 },
  { id: "jaguar", name: "Jaguar", ar: "جاكوار", sprite: 5, y: 728 },
  { id: "jeep", name: "Jeep", ar: "جيب", sprite: 5, y: 883 },
  { id: "jetour", name: "Jetour", ar: "جيتور", sprite: 5, y: 1039 },
  { id: "kaiyi", name: "Kaiyi", ar: "كايي", sprite: 5, y: 1193 },
  { id: "kia", name: "Kia", ar: "كيا", sprite: 5, y: 1349 },
  {
    id: "lamborghini",
    name: "Lamborghini",
    ar: "لامبورغيني",
    sprite: 5,
    y: 1505,
  },
  { id: "land-rover", name: "Land Rover", ar: "لاند روفر", sprite: 5, y: 1660 },
  { id: "leopard", name: "Leopard", ar: "ليوبارد", sprite: 5, y: 1816 },
  { id: "lexus", name: "Lexus", ar: "لكزس", sprite: 6, y: 245 },
  { id: "li-auto", name: "Li Auto", ar: "لي أوتو", sprite: 6, y: 399 },
  { id: "lincoln", name: "Lincoln", ar: "لينكون", sprite: 6, y: 554 },
  { id: "lucid", name: "Lucid", ar: "لوسيد", sprite: 6, y: 709 },
  {
    id: "mahy-khoory",
    name: "MAHY KHOORY",
    ar: "ماهي خوري",
    sprite: 6,
    y: 864,
  },
  { id: "maserati", name: "Maserati", ar: "مازيراتي", sprite: 6, y: 1177 },
  { id: "mazda", name: "Mazda", ar: "مازدا", sprite: 6, y: 1331 },
  { id: "mclaren", name: "McLaren", ar: "ماكلارين", sprite: 6, y: 1487 },
  { id: "mercedes", name: "Mercedes", ar: "مرسيدس", sprite: 6, y: 1643 },
  { id: "mg", name: "MG", ar: "إم جي", sprite: 6, y: 1021 },
  { id: "mini", name: "Mini", ar: "ميني", sprite: 6, y: 1796 },
  { id: "mitsubishi", name: "Mitsubishi", ar: "ميتسوبيشي", sprite: 7, y: 265 },
  { id: "mustang", name: "Mustang", ar: "موستانج", sprite: 7, y: 420 },
  { id: "nio", name: "NIO", ar: "نيو", sprite: 7, y: 575 },
  { id: "nissan", name: "Nissan", ar: "نيسان", sprite: 7, y: 730 },
  { id: "omoda", name: "Omoda", ar: "أومودا", sprite: 7, y: 886 },
  { id: "opel", name: "Opel", ar: "أوبل", sprite: 7, y: 1040 },
  { id: "other", name: "Other", ar: "أخرى", sprite: 7, y: 1196 },
  { id: "peugeot", name: "Peugeot", ar: "بيجو", sprite: 7, y: 1352 },
  { id: "polestar", name: "Polestar", ar: "بولستار", sprite: 0, y: 0 },
  { id: "porsche", name: "Porsche", ar: "بورشه", sprite: 7, y: 1663 },
  { id: "ram", name: "RAM", ar: "رام", sprite: 7, y: 1818 },
  {
    id: "range-rover",
    name: "Range Rover",
    ar: "رينج روفر",
    sprite: 8,
    y: 433,
  },
  { id: "renault", name: "Renault", ar: "رينو", sprite: 8, y: 588 },
  { id: "roewe", name: "Roewe", ar: "رووي", sprite: 8, y: 744 },
  {
    id: "rolls-royce",
    name: "Rolls Royce",
    ar: "رولز رويس",
    sprite: 8,
    y: 899,
  },
  { id: "rox", name: "ROX", ar: "روكس", sprite: 8, y: 277 },
  { id: "saab", name: "Saab", ar: "ساب", sprite: 8, y: 1053 },
  { id: "seres", name: "Seres", ar: "سيريس", sprite: 8, y: 1209 },
  { id: "shaheen", name: "Shaheen", ar: "شاهين", sprite: 0, y: 0 },
  { id: "skoda", name: "Skoda", ar: "سكودا", sprite: 8, y: 1520 },
  { id: "smart", name: "Smart", ar: "سمارت", sprite: 8, y: 1675 },
  { id: "soueast", name: "Soueast", ar: "ساو إيست", sprite: 0, y: 0 },
  { id: "suzuki", name: "Suzuki", ar: "سوزوكي", sprite: 9, y: 252 },
  { id: "tank", name: "Tank", ar: "تانك", sprite: 9, y: 409 },
  { id: "tesla", name: "Tesla", ar: "تسلا", sprite: 9, y: 565 },
  { id: "toyota", name: "Toyota", ar: "تويوتا", sprite: 9, y: 718 },
  { id: "volkswagen", name: "Volkswagen", ar: "فولكس فاغن", sprite: 9, y: 875 },
  { id: "volvo", name: "Volvo", ar: "فولفو", sprite: 9, y: 1030 },
  { id: "voyah", name: "Voyah", ar: "فويا", sprite: 0, y: 0 },
  { id: "wey", name: "WEY", ar: "وي", sprite: 9, y: 1343 },
  { id: "xiaomi", name: "Xiaomi", ar: "شاومي", sprite: 9, y: 1499 },
  { id: "xpeng", name: "Xpeng", ar: "إكس بينغ", sprite: 0, y: 0 },
  { id: "zeekr", name: "Zeekr", ar: "زيكر", sprite: 9, y: 1808 },
];

export function findCarBrand(id: unknown) {
  return typeof id === "string"
    ? CAR_BRANDS.find((brand) => brand.id === id)
    : undefined;
}
export function carBrandName(id: unknown, lang: Lang = "en") {
  const brand = findCarBrand(id);
  return brand ? (lang === "ar" ? brand.ar : brand.name) : "";
}
const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/[\s._-]/g, "")
    .replace(/[٠-٩]/g, (n) => String(n.charCodeAt(0) - 1632));
export function searchCarBrands(query: string) {
  const q = normalize(query.trim());
  return CAR_BRANDS.filter((brand) =>
    [
      brand.name,
      brand.ar,
      brand.id,
      ...(brand.id === "avatr" ? ["Avatr"] : []),
      ...(brand.id === "mercedes" ? ["Mercedes Benz"] : []),
    ].some((name) => normalize(name).includes(q)),
  );
}
