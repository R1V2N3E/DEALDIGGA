-- Custom migration: P1-02 scoring model cutover (docs/evaluation-framework.md §1.4).
-- Thesis weights migrate from the retired fit/sellability/confidence shape to
-- the canonical AQ/CP/SO dimension weights. Old weights do not map
-- semantically (confidence became the DataConfidence multiplier, StandOut has
-- no predecessor), so migrated theses get the framework §7.1 defaults.
UPDATE theses
SET weights_json = '{"aq":0.4,"cp":0.3,"so":0.3}'
WHERE json_extract(weights_json, '$.fit') IS NOT NULL
   OR json_extract(weights_json, '$.aq') IS NULL;
