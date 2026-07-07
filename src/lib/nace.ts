/**
 * Minimal NACE Rev.2 helpers: division labels for display, curated industry
 * packs for the thesis builder, and division -> benchmark-section mapping
 * used by the financial estimator.
 */

export const NACE_DIVISIONS: Record<string, string> = {
  "10": "Food products",
  "16": "Wood products",
  "22": "Rubber & plastic products",
  "23": "Non-metallic mineral products",
  "24": "Basic metals",
  "25": "Fabricated metal products",
  "26": "Electronics & optics",
  "27": "Electrical equipment",
  "28": "Machinery & equipment",
  "29": "Motor vehicles & parts",
  "31": "Furniture",
  "32": "Other manufacturing",
  "33": "Repair & installation of machinery",
  "38": "Waste collection & recovery",
  "41": "Construction of buildings",
  "42": "Civil engineering",
  "43": "Specialised construction",
  "45": "Vehicle trade & repair",
  "46": "Wholesale trade",
  "47": "Retail trade",
  "49": "Land transport & logistics",
  "52": "Warehousing & transport support",
  "55": "Accommodation",
  "56": "Food & beverage service",
  "58": "Publishing",
  "62": "IT services & software",
  "63": "Information services",
  "68": "Real estate",
  "69": "Legal & accounting",
  "70": "Head offices & consulting",
  "71": "Engineering & technical services",
  "72": "R&D",
  "73": "Advertising & market research",
  "74": "Other professional services",
  "77": "Rental & leasing",
  "78": "Employment services",
  "80": "Security services",
  "81": "Facility & cleaning services",
  "82": "Business support services",
  "86": "Health care",
  "87": "Residential care",
  "88": "Social work",
  "95": "Repair of goods",
  "96": "Personal services",
};

export interface IndustryPack {
  id: string;
  label: string;
  naceCodes: string[];
  keywords: string[];
}

/** Curated buy-box presets for classic succession-heavy SME niches. */
export const INDUSTRY_PACKS: IndustryPack[] = [
  {
    id: "hvac-plumbing",
    label: "HVAC & plumbing",
    naceCodes: ["43.22"],
    keywords: ["plumbing", "heating", "hvac", "sanitär", "chauffage", "rørlegger"],
  },
  {
    id: "electrical",
    label: "Electrical installation",
    naceCodes: ["43.21"],
    keywords: ["electrical installation", "elektro", "électricité", "elektriker"],
  },
  {
    id: "metal-fabrication",
    label: "Metal fabrication & machining",
    naceCodes: ["25.5", "25.6", "25.9"],
    keywords: ["metal fabrication", "machining", "metallbau", "cnc", "mécanique"],
  },
  {
    id: "machinery",
    label: "Machinery & equipment",
    naceCodes: ["28.2", "28.9", "33.1", "33.2"],
    keywords: ["machinery", "maschinenbau", "equipment manufacturer"],
  },
  {
    id: "logistics",
    label: "Road freight & logistics",
    naceCodes: ["49.41", "52.29"],
    keywords: ["freight", "logistics", "spedition", "transport routier"],
  },
  {
    id: "wholesale-industrial",
    label: "Industrial wholesale",
    naceCodes: ["46.6", "46.7"],
    keywords: ["wholesale", "großhandel", "distribution"],
  },
  {
    id: "facility-cleaning",
    label: "Facility & cleaning services",
    naceCodes: ["81.2", "81.1"],
    keywords: ["cleaning", "facility services", "gebäudereinigung", "nettoyage"],
  },
  {
    id: "it-services",
    label: "IT services & software",
    naceCodes: ["62.01", "62.02", "62.03"],
    keywords: ["software", "it services", "managed services", "logiciel"],
  },
  {
    id: "healthcare-care",
    label: "Care & health services",
    naceCodes: ["86.9", "87.1", "88.1"],
    keywords: ["care", "pflege", "health services", "soins"],
  },
  {
    id: "security",
    label: "Security services",
    naceCodes: ["80.1"],
    keywords: ["security services", "sicherheitsdienst", "sécurité"],
  },
];

export function naceLabel(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const division = code.replace(/[^0-9]/g, "").slice(0, 2);
  return NACE_DIVISIONS[division];
}
