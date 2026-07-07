import type { ReactNode } from "react";
import type { Provenance } from "@/lib/types";
import type { CompanyRow } from "@/db/mappers";
import { humanizeKey } from "@/lib/web-facts";
import { countryName, formatDate, formatNumber } from "@/lib/format";
import { ExternalRef, SourceTag } from "@/components/source-tag";
import { Card, CardHeader } from "@/components/ui";

/**
 * Registry record (R-04 scope 1): every identity field with its value and a
 * per-field SourceTag from the stored provenance map. Missing values render
 * as an em dash (§4.5), never dropped. Provenance entries for fields this
 * card does not know (future connectors) are listed generically at the end
 * so provenance stays reachable for every stored field.
 */

function Row({
  label,
  value,
  prov,
  mono,
}: {
  label: string;
  value: ReactNode;
  prov?: Provenance;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 py-1.5">
      <dt className="w-24 shrink-0 text-[11px] text-ink-faint">{label}</dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 text-right">
        <span className={mono ? "tnum break-all font-mono text-xs text-ink-dim" : "tnum min-w-0 text-xs text-ink-dim"}>
          {value ?? "—"}
        </span>
        {prov ? (
          <SourceTag
            source={prov.source}
            fetchedAt={prov.fetchedAt}
            refValue={prov.ref}
            method={prov.method}
            align="right"
          />
        ) : null}
      </dd>
    </div>
  );
}

const KNOWN_FIELDS = new Set([
  "name",
  "registryId",
  "lei",
  "legalForm",
  "status",
  "incorporated",
  "industry",
  "employees",
  "address",
  "website",
  "email",
  "phone",
  "ownership",
  "description",
]);

export function RegistryRecordCard({
  company,
  provenance,
  ownershipText,
}: {
  company: CompanyRow;
  provenance: Record<string, Provenance>;
  ownershipText?: string;
}) {
  const p = (field: string): Provenance | undefined => provenance[field];

  const employees =
    company.employeesCount !== null
      ? `${formatNumber(company.employeesCount)}${company.employeesYear ? ` (${company.employeesYear})` : ""}`
      : company.employeesMin !== null && company.employeesMax !== null
        ? `${formatNumber(company.employeesMin)}–${formatNumber(company.employeesMax)} (registry band)`
        : null;

  const address =
    [company.addressLine, [company.postalCode, company.city].filter(Boolean).join(" "), company.region]
      .filter(Boolean)
      .join(", ") || null;

  const unknownFields = Object.entries(provenance).filter(([field]) => !KNOWN_FIELDS.has(field));

  return (
    <Card>
      <CardHeader title="Registry record" subtitle="Every field with its source and retrieval date" />
      <dl className="divide-y divide-edge pb-1.5 pt-1.5">
        <Row label="Legal name" value={company.name} prov={p("name")} />
        <Row label="Registry ID" value={company.registryId ?? company.registryKey} prov={p("registryId")} mono />
        {company.lei ? <Row label="LEI" value={company.lei} prov={p("lei")} mono /> : null}
        <Row label="Legal form" value={company.legalForm} prov={p("legalForm")} />
        <Row label="Status" value={company.status} prov={p("status")} />
        <Row
          label="Founded"
          value={company.incorporated ? formatDate(company.incorporated) : null}
          prov={p("incorporated")}
        />
        <Row
          label="Industry"
          value={
            company.industryLabel || company.industryCode ? (
              <>
                {company.industryLabel}
                {company.industryCode ? (
                  <span className="tnum ml-1 font-mono text-[11px] text-ink-faint">
                    {company.industrySystem ?? ""} {company.industryCode}
                  </span>
                ) : null}
              </>
            ) : null
          }
          prov={p("industry")}
        />
        <Row label="Employees" value={employees} prov={p("employees")} />
        <Row
          label="Address"
          value={address ? `${address}, ${countryName(company.country)}` : countryName(company.country)}
          prov={p("address")}
        />
        <Row
          label="Website"
          value={
            company.website ? (
              <ExternalRef href={/^https?:/.test(company.website) ? company.website : `https://${company.website}`}>
                {company.website}
              </ExternalRef>
            ) : null
          }
          prov={p("website")}
        />
        <Row label="Email" value={company.email} prov={p("email")} />
        <Row label="Phone" value={company.phone} prov={p("phone")} mono />
        <Row label="Ownership" value={ownershipText ?? "Unknown — enrich to check"} prov={p("ownership")} />
        {company.description ? (
          <Row label="Description" value={company.description} prov={p("description")} />
        ) : null}
        {unknownFields.map(([field, prov]) => {
          // Future connector fields: show the row value generically when the
          // column exists on the record; provenance stays reachable either way.
          const raw = (company as unknown as Record<string, unknown>)[field];
          const value =
            raw === null || raw === undefined
              ? null
              : typeof raw === "object"
                ? JSON.stringify(raw)
                : String(raw);
          return <Row key={field} label={humanizeKey(field)} value={value} prov={prov} />;
        })}
      </dl>
    </Card>
  );
}
