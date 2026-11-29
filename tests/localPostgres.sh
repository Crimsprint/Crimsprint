# Shared bootstrap for two-connection tests. Source from the repository root.
container=$(docker run --detach --rm --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
logs=$(mktemp -d)
trap 'docker stop "$container" >/dev/null; rm -f "$logs/first" "$logs/second"; rmdir "$logs"' EXIT
psql_local() { docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"; }

# The entrypoint switches from an initialization server to the final server.
for ((i = 0; i < 100; i++)); do
  if docker logs "$container" 2>&1 | grep -q 'PostgreSQL init process complete' &&
     docker exec "$container" pg_isready -q -U postgres; then break; fi
  sleep 0.1
done
cat tests/authStub.sql supabase/migrations/*.sql supabase/seed.sql | psql_local >/dev/null
