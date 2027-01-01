-- 0045 The activity log of a lab (P1-15d). REQ-CMP-02, security/68. Runs as labflow_owner.
-- Forward only.
--
-- Newest first, by time. Only an index: who may write to the log, and that nothing in it
-- ever changes, stays as it is. New months get it by themselves.
CREATE INDEX audit_events_time ON audit.audit_events (tenant_id, occurred_at DESC, id DESC);
