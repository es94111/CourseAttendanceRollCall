ALTER TYPE "AuditEventType" ADD VALUE 'log_retention_cleanup';

-- 保留寫入當時的操作者識別，避免刪除帳號的外鍵連動修改既有稽核紀錄。
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_actorId_fkey";

CREATE INDEX "audit_logs_createdAt_id_idx" ON "audit_logs"("createdAt", "id");
CREATE INDEX "error_events_createdAt_id_idx" ON "error_events"("createdAt", "id");

CREATE FUNCTION enforce_log_retention() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cutoff timestamp;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 以資料庫時間決定保留起點，禁止呼叫端以回填日期繞過保留期限。
    NEW."createdAt" := clock_timestamp() AT TIME ZONE 'UTC';
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    cutoff := (statement_timestamp() AT TIME ZONE 'UTC') -
      CASE TG_TABLE_NAME
        WHEN 'audit_logs' THEN INTERVAL '2 years'
        WHEN 'error_events' THEN INTERVAL '90 days'
      END;
    IF OLD."createdAt" <= cutoff THEN
      RETURN OLD;
    END IF;
  END IF;

  RAISE EXCEPTION 'Log integrity policy rejects % on %', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER audit_logs_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION enforce_log_retention();
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION enforce_log_retention();
CREATE TRIGGER error_events_integrity
  BEFORE INSERT OR UPDATE OR DELETE ON "error_events"
  FOR EACH ROW EXECUTE FUNCTION enforce_log_retention();
CREATE TRIGGER error_events_no_truncate
  BEFORE TRUNCATE ON "error_events"
  FOR EACH STATEMENT EXECUTE FUNCTION enforce_log_retention();

ALTER TABLE "audit_logs" ENABLE ALWAYS TRIGGER audit_logs_integrity;
ALTER TABLE "audit_logs" ENABLE ALWAYS TRIGGER audit_logs_no_truncate;
ALTER TABLE "error_events" ENABLE ALWAYS TRIGGER error_events_integrity;
ALTER TABLE "error_events" ENABLE ALWAYS TRIGGER error_events_no_truncate;
