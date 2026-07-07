import type { Connector } from "./types";
import { brregConnector } from "./brreg";
import { franceConnector } from "./france";
import { gleifConnector } from "./gleif";
import { cvrapiConnector } from "./cvrapi";
import { deHandelsregisterConnector } from "./de-handelsregister";

export const CONNECTORS: Connector[] = [
  brregConnector,
  franceConnector,
  gleifConnector,
  cvrapiConnector,
  deHandelsregisterConnector,
];

export function connectorById(id: string): Connector | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

export type { Connector, ConnectorSearchQuery, ConnectorSearchResult } from "./types";
