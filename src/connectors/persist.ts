import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { nowIso, schema } from "@/db";
import type { NormalizedCompany, Provenance } from "@/lib/types";
import { naceLabel } from "@/lib/nace";

/**
 * Ingestion: NormalizedCompany -> DB rows, with per-field provenance in
 * companies.prov_json and light cross-source entity resolution (a GLEIF
 * record and a national-register record for the same company get merged).
 */

function normName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(gmbh|ag|as|asa|sas|sarl|sa|aps|a\/s|kg|co|ohg|ug|e\.k|srl|bv|ab|oy)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface PersistResult {
  companyId: number;
  created: boolean;
  mergedInto?: string;
}

export function persistCompany(db: DB, nc: NormalizedCompany): PersistResult {
  const existingByKey = db
    .select()
    .from(schema.companies)
    .where(eq(schema.companies.registryKey, nc.registryKey))
    .get();

  // Cross-source resolution: same country + same normalized name.
  let target = existingByKey;
  if (!target) {
    const candidates = db
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.country, nc.country))
      .all();
    const wanted = normName(nc.name.value);
    if (wanted.length > 3) {
      target = candidates.find((c) => normName(c.name) === wanted);
    }
  }

  const prov: Record<string, Provenance> = target ? safeParse(target.provJson) : {};
  const now = nowIso();

  const fields: Record<string, unknown> = {};
  const setField = (column: string, provKey: string, value: unknown, p?: Provenance) => {
    if (value === undefined || value === null || value === "") return;
    fields[column] = value;
    if (p) prov[provKey] = p;
  };

  setField("name", "name", nc.name.value, nc.name.prov);
  setField("registryId", "registryId", nc.registryId?.value, nc.registryId?.prov);
  setField("lei", "lei", nc.lei?.value, nc.lei?.prov);
  setField("legalForm", "legalForm", nc.legalForm?.value, nc.legalForm?.prov);
  setField("status", "status", nc.status?.value, nc.status?.prov);
  setField("addressLine", "address", nc.address?.value.line, nc.address?.prov);
  setField("postalCode", "address", nc.address?.value.postalCode, nc.address?.prov);
  setField("city", "address", nc.address?.value.city, nc.address?.prov);
  setField("region", "address", nc.address?.value.region, nc.address?.prov);
  setField("industryCode", "industry", nc.industry?.value.code, nc.industry?.prov);
  setField("industrySystem", "industry", nc.industry?.value.system, nc.industry?.prov);
  setField(
    "industryLabel",
    "industry",
    nc.industry?.value.label ?? naceLabel(nc.industry?.value.code),
    nc.industry?.prov,
  );
  setField("incorporated", "incorporated", nc.incorporated?.value, nc.incorporated?.prov);
  setField("employeesCount", "employees", nc.employees?.value.count, nc.employees?.prov);
  setField("employeesMin", "employees", nc.employees?.value.min, nc.employees?.prov);
  setField("employeesMax", "employees", nc.employees?.value.max, nc.employees?.prov);
  setField("employeesYear", "employees", nc.employees?.value.year, nc.employees?.prov);
  setField("website", "website", nc.website?.value, nc.website?.prov);
  setField("email", "email", nc.email?.value, nc.email?.prov);
  setField("phone", "phone", nc.phone?.value, nc.phone?.prov);
  setField("description", "description", nc.description?.value, nc.description?.prov);
  setField("registryUrl", "registryUrl", nc.registryUrl);
  if (nc.ownership) {
    if (nc.ownership.value.inGroup !== undefined) {
      setField("inGroup", "ownership", nc.ownership.value.inGroup, nc.ownership.prov);
    }
    if (nc.ownership.value.ownedByNaturalPersons !== undefined) {
      setField(
        "ownedByNaturalPersons",
        "ownership",
        nc.ownership.value.ownedByNaturalPersons,
        nc.ownership.prov,
      );
    }
    setField("parentName", "ownership", nc.ownership.value.parentName, nc.ownership.prov);
  }
  if (nc.webSignal) {
    setField("webOk", "webSignal", nc.webSignal.ok);
    setField("webHttpStatus", "webSignal", nc.webSignal.httpStatus);
    setField("webTitle", "webSignal", nc.webSignal.title);
    setField("webCopyrightYear", "webSignal", nc.webSignal.copyrightYear);
    setField("webLastModified", "webSignal", nc.webSignal.lastModified);
    setField("webFetchedAt", "webSignal", nc.webSignal.fetchedAt);
  }

  let companyId: number;
  let created = false;
  let mergedInto: string | undefined;

  if (target) {
    companyId = target.id;
    mergedInto = target.registryKey !== nc.registryKey ? target.registryKey : undefined;
    db.update(schema.companies)
      .set({ ...fields, provJson: JSON.stringify(prov), lastSyncedAt: now })
      .where(eq(schema.companies.id, target.id))
      .run();
  } else {
    created = true;
    const inserted = db
      .insert(schema.companies)
      .values({
        registryKey: nc.registryKey,
        country: nc.country,
        name: nc.name.value,
        ...fields,
        provJson: JSON.stringify(prov),
        firstSeenAt: now,
        lastSyncedAt: now,
      })
      .returning({ id: schema.companies.id })
      .get();
    companyId = inserted.id;
  }

  if (nc.officers && nc.officers.list.length > 0) {
    const src = nc.officers.prov.source;
    db.delete(schema.officers)
      .where(and(eq(schema.officers.companyId, companyId), eq(schema.officers.source, src)))
      .run();
    for (const o of nc.officers.list) {
      db.insert(schema.officers)
        .values({
          companyId,
          name: o.name,
          role: o.role,
          roleCode: o.roleCode,
          birthDate: o.birthDate,
          active: o.active,
          source: src,
          ref: nc.officers.prov.ref,
          fetchedAt: nc.officers.prov.fetchedAt,
        })
        .run();
    }
  }

  if (nc.financials && nc.financials.years.length > 0) {
    const src = nc.financials.prov.source;
    for (const fy of nc.financials.years) {
      db.insert(schema.financials)
        .values({
          companyId,
          year: fy.year,
          currency: fy.currency,
          revenue: fy.revenue,
          ebitda: fy.ebitda,
          ebit: fy.ebit,
          netIncome: fy.netIncome,
          equity: fy.equity,
          totalAssets: fy.totalAssets,
          debt: fy.debt,
          source: src,
          ref: nc.financials.prov.ref,
          fetchedAt: nc.financials.prov.fetchedAt,
        })
        .onConflictDoUpdate({
          target: [schema.financials.companyId, schema.financials.year, schema.financials.source],
          set: {
            currency: fy.currency,
            revenue: fy.revenue,
            ebitda: fy.ebitda,
            ebit: fy.ebit,
            netIncome: fy.netIncome,
            equity: fy.equity,
            totalAssets: fy.totalAssets,
            debt: fy.debt,
            ref: nc.financials.prov.ref,
            fetchedAt: nc.financials.prov.fetchedAt,
          },
        })
        .run();
    }
  }

  return { companyId, created, mergedInto };
}

function safeParse(raw: string): Record<string, Provenance> {
  try {
    return JSON.parse(raw) as Record<string, Provenance>;
  } catch {
    return {};
  }
}

export function touchCompany(db: DB, companyId: number): void {
  db.update(schema.companies)
    .set({ lastSyncedAt: nowIso() })
    .where(eq(schema.companies.id, companyId))
    .run();
}

export function companyCount(db: DB): number {
  const row = db.select({ n: sql<number>`count(*)` }).from(schema.companies).get();
  return row?.n ?? 0;
}
