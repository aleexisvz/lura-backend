#!/usr/bin/env bash
# Dumps the database, proves that the dump restores, and uploads it to a private R2 bucket.
# Runs daily from .github/workflows/backup.yml. Needs bash, curl and the PostgreSQL 18 client.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?Set the direct database URL (host without -pooler)}"
: "${BACKUP_RESTORE_URL:?Set the URL of an empty scratch database for the restore test}"
: "${BACKUP_S3_ENDPOINT:?}" "${BACKUP_S3_BUCKET:?}" "${BACKUP_S3_ACCESS_KEY:?}" "${BACKUP_S3_SECRET_KEY:?}"

# The restore test drops the existing tables, so it only accepts a database named as a test one.
restore_database="${BACKUP_RESTORE_URL%%\?*}"
if [[ "${restore_database##*/}" != *_test ]]; then
  echo "BACKUP_RESTORE_URL must point to a database whose name ends in _test" >&2
  exit 1
fi

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
dump="$workdir/lura.dump"

# Signed request to the bucket. The keys go through stdin so they never appear in the process list.
bucket_request() {
  local key="$1"
  shift
  printf 'user = "%s:%s"\n' "$BACKUP_S3_ACCESS_KEY" "$BACKUP_S3_SECRET_KEY" |
    curl --config - --silent --show-error --fail --retry 3 --max-time 300 \
      --aws-sigv4 "aws:amz:auto:s3" "$@" "${BACKUP_S3_ENDPOINT%/}/$BACKUP_S3_BUCKET/$key"
}

echo "Dumping the database"
# The first connection wakes a suspended Neon database, which can take a few seconds.
PGCONNECT_TIMEOUT=60 pg_dump --format=custom --no-owner --no-privileges \
  --schema=public --file="$dump" "$BACKUP_DATABASE_URL"

echo "Restoring the dump into the scratch database"
pg_restore --exit-on-error --clean --if-exists --no-owner --no-privileges \
  --dbname="$BACKUP_RESTORE_URL" "$dump"
for table in User Manga Volume Page; do
  has_rows="$(psql "$BACKUP_RESTORE_URL" -At -c "SELECT EXISTS (SELECT 1 FROM \"$table\")" | tr -d '\r')"
  if [ "$has_rows" != "t" ]; then
    echo "The restored table $table is empty: backup not uploaded" >&2
    exit 1
  fi
done

# One file per run, plus one per month that each run replaces. The bucket's lifecycle rules delete the old ones.
size="$(wc -c < "$dump" | tr -d ' ')"
for key in "daily/$(date -u +%Y-%m-%dT%H%M%SZ).dump" "monthly/$(date -u +%Y-%m).dump"; do
  echo "Uploading $key"
  bucket_request "$key" --upload-file "$dump" > /dev/null
  uploaded="$(bucket_request "$key" --head | tr -d '\r' | awk 'tolower($1) == "content-length:" { print $2 }')"
  if [ "$uploaded" != "$size" ]; then
    echo "The uploaded $key has the wrong size" >&2
    exit 1
  fi
done

echo "Backup finished"
