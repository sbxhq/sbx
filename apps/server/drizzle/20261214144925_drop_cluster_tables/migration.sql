-- Effect Cluster kept its messages, replies, runners, shards and locks in tables of its own
-- (cluster_messages, cluster_replies, cluster_migrations, …), created at runtime rather than by a
-- migration. The outbox replaces them; what they held is not carried over.
DO $$
DECLARE
  cluster_table text;
BEGIN
  FOR cluster_table IN
    SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'cluster\_%'
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS %I CASCADE', cluster_table);
  END LOOP;
END
$$;
