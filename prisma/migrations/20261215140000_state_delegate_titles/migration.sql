-- Maryland, Virginia and West Virginia have a House of Delegates: its members are State Delegates.
-- The legislature import now uses that title; this renames the offices already on record.
-- "State Representative (Seat 2)" becomes "State Delegate (Seat 2)". Offices a staff member
-- overrode keep their name.
UPDATE offices o
SET name = 'State Delegate' || substr(o.name, length('State Representative') + 1),
    updated_at = now()
FROM jurisdictions j
WHERE j.id = o.jurisdiction_id
  AND j.type = 'STATE_HOUSE_DISTRICT'
  AND j.state IN ('MD', 'VA', 'WV')
  AND o.name LIKE 'State Representative%'
  AND o.override_active = false;
