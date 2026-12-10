-- Geography GiST index for SpatialRepo.nearBoundary. That query runs
-- ST_DWithin(boundary::geography, point::geography, meters), and the geometry index
-- (jurisdictions_boundary_gist) cannot serve a geography expression, so every boundary of
-- the type was measured: seconds per lookup, past the role's 15s statement timeout on
-- large types. The expression and predicate must match the query for the planner to use it.
CREATE INDEX IF NOT EXISTS jurisdictions_boundary_geog_gist
  ON jurisdictions USING GIST ((boundary::geography))
  WHERE status = 'ACTIVE';
