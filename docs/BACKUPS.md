# Site backups

A backup is the whole site in one zip: every table of the PostgreSQL database, every file the site keeps in its storage
bucket, its configuration, a manifest and checksums (D-108, since 2026-11-28). Admin → Backups makes, lists,
downloads, verifies, restores and deletes them. Settings → System → Backups holds the schedule, retention, a size
limit, encryption and the bucket. The CrewAI flow `backup_flow` makes them on a CrewAI schedule. On jithendar.com that
schedule is `website-full-backup`, daily at 02:00 Asia/Kolkata.

The lab tool cache's files are not in a backup: they are public downloads pinned by sha256, kept as a second copy in
the bucket under `lab-tool-cache/` (outside `jithendar/`). A backup holds only the cache's manifest,
`deployment/lab-tool-cache.json` (D-236); after a restore the cache refills from that copy.

To move posts and pages to another site, or read them with ordinary tools, use the content export instead
(Tools → Export & import, [CONTENT_EXPORT.md](CONTENT_EXPORT.md)): Markdown or JSON files, imported as drafts.

Code: `src/lib/backup/` (format, catalog, store, archive, create, verify, restore, service, callbacks),
`src/lib/backups.ts` (settings, and backups of format 1), `src/app/admin/backups/`, `src/app/api/admin/backup/`, the
agent's `seo-agent/app/flows/backup.py`. Tests: `tests/backup-*.test.ts`, `seo-agent/tests/test_backup_flow.py`.

## A complete backup, or metadata only?

| | Full site backup (format 2) | Database only (format 2) | Content only (format 1, before 2026-11-28) |
|---|---|---|---|
| Database | every table (about 140 tables; the policies below) | every table | 12 content tables |
| Files in the bucket | yes, every file under `jithendar/` | no | no (records only, the files stayed in the bucket) |
| Settings, AI & SEO, CrewAI, Practice, invoices… | yes | yes | no |
| Configuration (site.json, config/, metadata) | yes | yes | no |
| Manifest, checksums, signature | yes | yes | no |
| Recovers the site on its own | **yes** (with the deployment's secrets) | with the bucket's files still there | no |

Format 1 named 12 tables in a list (`TABLES` in `lib/backups.ts`) and wrote `backup.json` and `README.txt`. Every
table added after that list was written was missing from it: sign-in methods, Python practice, invoices, all SEO,
news and CrewAI data, and every setting except Appearance. The files themselves were never in it. Format-1 archives
are still listed, downloaded and restored (label "Content only (old format)"), with the rules they were made for.

## What is in the zip

`jithendar-com-backup-2026-11-28-203000-full.zip`. The name says the site, the time (UTC) and the type: `full`,
`database`, or `prerestore` (the safety backup a restore makes first). Everything sits in one folder of the same name:

```text
jithendar-com-backup-2026-11-28-203000-full/
├── README.txt                      what this is and how to restore it (never encrypted)
├── manifest.json                   what the archive holds, the checksum of SHA256SUMS, the site's signature
├── database/
│   ├── schema.json                 tables, columns, keys, foreign keys, policies and row counts at backup time
│   └── tables/<table>.jsonl        every row of the table, one JSON object per line (PostgreSQL to_jsonb)
├── uploads/
│   └── jithendar/www/media/…       every file of the bucket under jithendar/, at its bucket key
├── uploads-index.jsonl             per file: key, size, SHA-256, content type, cache control
├── application/
│   ├── settings.json               every settings row (secrets redacted) and Appearance, readable
│   ├── metadata.json               application version (commit), schema version, Node, site
│   └── site-files/                 site.json and config/*.json as the site ran with them
├── deployment/
│   ├── environment.json            safe values (SITE_URL, APP_ENV …); every other variable by name only
│   ├── kubernetes.json             namespace and pod seen, what is stateful (no volumes: the pods keep nothing)
│   └── restore-requirements.json   schema version, PostgreSQL version, the secrets a recovery needs
└── checksums/
    └── SHA256SUMS                  SHA-256 of every file above (of the content, not of its zip bytes)
```

- **Database.** All tables are read inside one `REPEATABLE READ, READ ONLY` transaction, so the export is one
  consistent snapshot: rows that point at each other always match. Each table is read through a cursor, 1,000 rows
  at a time. The tables come from the PostgreSQL catalog of the schema, not from a list. A table a migration or the
  SEO agent adds is in every backup from the day it exists.
- **Files.** Everything under `jithendar/` in the media bucket is included: the media library, featured and cover
  images, avatars, documents, site images, invoice PDFs and report PDFs. Two prefixes are left out: the backups
  themselves (`jithendar/backups/`) and unaccepted AI images, which expire after a day (`jithendar/www/tmp/`). The
  manifest warns when the database points at a file the bucket does not have. Files are stored without compression,
  because images and videos are already compressed.
- **Not in any backup, on purpose** (manifest `database.excludedTables`, each with its reason):
  - Credentials: `session`, `verification`, `api_key`, `preview`, `seo_mcp_codes`, `seo_mcp_tokens`.
  - State of the running deployment: `job`, `backup_run`, `schema_migrations`, `rate_limit`, `seo_job_locks`,
    `practice_execution_job`.
  - A cache: `seo_llm_cache`.
- **Never leaves the database:** `account.password`, `access_token`, `refresh_token` and `id_token`. Every credential
  the site stores sealed with `SETTINGS_ENCRYPTION_KEY` is replaced by `{"$secret": "redacted"}` wherever it is (the
  manifest counts them). This covers storage, email, Gemini, AI providers, the CrewAI repository token and Practice AI.
- **Encryption** (Settings → System → Backups, on by default). Every file except README.txt is AES-256 encrypted
  inside the zip (WinZip AES) with a key derived from `SETTINGS_ENCRYPTION_KEY`. Nobody types or keeps a passphrase.
- **Signature.** The manifest is signed (HMAC-SHA256, key derived from `SETTINGS_ENCRYPTION_KEY`) and names the
  SHA-256 of SHA256SUMS. SHA256SUMS in turn names every file's SHA-256. An archive changed after it was made, or made by
  another site, does not verify.

## Where backups are stored

In the backup bucket: the media bucket, or a separate private bucket set in Settings → System → Backups (recommended).
They sit under `jithendar/backups/`, and each archive has a sidecar `<name>.json` holding the manifest, the archive's
size and its SHA-256. The bucket is Cloudflare R2, Amazon S3 or any S3-compatible service, reached with the media
storage account (Settings → Media & storage, or `R2_*`/`S3_*` in the Secret).

The archive never touches a pod's disk. The pods have a read-only root and a 64 MiB `/tmp`, and none of their storage
lasts. The zip is streamed to the bucket as a multipart upload in parts of 16 MiB, so one part is in memory at a time,
and an archive can reach about 150 GB. The object only appears once the upload completes, so a half-written archive
never exists. An attempt cut off by a pod stopping leaves an unfinished upload; the next backup aborts it (only one
backup operation runs at a time). Object storage lives outside the cluster, so the backups survive pod restarts and
outlive the cluster itself. A PersistentVolume would do neither: the site runs 2 to 8 replicas, and a volume dies with
its cluster.

Backups are never under `public/` or any URL of the site. Download is the admin route `/api/admin/backup?file=…`
(admins only, never a demo account).

## Making a backup

- **By hand:** Admin → Backups → Full site or Database only → Back up now. The backup is queued and starts within 15
  seconds. The page shows its phase and progress, and Cancel stops it at its next step. What the click does depends on
  the site (D-115, `lib/backup/manual.ts`):
  - **With the SEO agent** it starts the CrewAI flow `backup_flow` (the one the schedule runs, under your name) and
    opens the run's page, which follows the backup line by line. Admin → Backups shows the progress bar, and its Cancel
    is what stops the backup: Cancel on the run's page stops only the flow that follows it. The flow emails its report
    to the SEO report recipients when email is set up. If the flow is still running from an earlier backup, nothing new
    is started and the page says so.
  - **If the agent does not start the flow** (unreachable, the flow switched off, an error), the backup is queued
    directly and the page says why. A backup is never refused because CrewAI is down.
  - **Without the SEO agent** the backup is queued directly.
- **From an AI assistant:** the admin MCP server's `start_backup` (scope `cms:write`, D-375) is the same Back up now,
  saved in the admin's name "via MCP". While a backup operation waits or runs, it starts nothing and returns that one;
  at most 3 new backups an hour. `list_backups` and `get_backup` (scope `cms:read`) follow it. Restoring, verifying,
  cancelling and deleting stay in the admin (docs/seo/MCP.md).
- **On a schedule:** see Scheduling below.
- **Before every restore:** a database backup (type `prerestore`) is made first, automatically.

Each backup runs as a job of the Postgres job queue (`job` kind `backup`), on the worker's own backup loop (every 15 s,
`lib/scheduler.ts`), on whichever replica claims it. It never runs in a request, and it never holds back publishing or
the other jobs. These are the steps (`lib/backup/create.ts`):

1. List the files, measure the database, and refuse to start if the backup would pass the size limit.
2. Export the database snapshot.
3. Add the files.
4. Add configuration and metadata.
5. Write SHA256SUMS and the signed manifest.
6. Complete the upload.
7. Read the whole archive back and verify it: structure, signature, every file's checksum, and the archive's own
   SHA-256. A backup that fails is deleted.
8. Write the sidecar, apply retention, and record the result.

A backup counts as made only after step 7. A storage or network error is tried again (up to 3 attempts, with the job
queue's backoff). The record keeps the reason of each failure, never a secret or database contents.

Every operation is a row of `backup_run`: `operation` is backup, verify or restore; `status` goes pending → running →
completed, failed or cancelled. The row also keeps progress, attempts, the archive name, size and SHA-256, and a
summary. Admin → Backups → Recent activity lists them. Backup, download, verify, restore, delete, cancel and every
settings change are written to the audit log.

## Downloading

Admin → Backups → Download, or the backup's Details page. You always get a zip that any tool opens:

- An encrypted archive is decrypted on the way. It is streamed entry by entry from the bucket, so it never fills
  memory, whatever its size.
- An unencrypted one is passed through as stored.

The download holds personal data (accounts, comments, messages, invoices): keep it private. Check it on your computer:

```sh
unzip jithendar-com-backup-2026-11-28-203000-full.zip
cd jithendar-com-backup-2026-11-28-203000-full
sha256sum -c checksums/SHA256SUMS   # every line must say OK
```

## Verifying

Admin → Backups → Verify (or the Details page) queues a verification. It reads the archive back and checks:

- that every entry is a file this format writes;
- the signature;
- that SHA256SUMS matches the manifest;
- that every file is listed and present, and has the right checksum;
- the archive's SHA-256 against its sidecar.

The result shows as Verified or Verification failed, with the problems on the Details page. A restore runs the same
verification first.

## Restoring

Admin → Backups → the backup → Restore…. The page shows first:

- whether this site signed the archive;
- whether it fits this site (same site; its last migration applied here);
- what will change and what stays.

You choose the database, the files, or both, and type `RESTORE`. The restore runs as a background job
(`lib/backup/restore.ts`):

1. **Verify everything.** An archive that fails is never restored. An archive that is not signed by this site is
   restored only if you tick "Restore it although this site did not sign it", and then nobody gets a staff role from it.
2. **Check compatibility:** same site id; the backup's last migration is applied here (a backup from a newer version
   is refused); the PostgreSQL version.
3. **Make a safety backup** of the current database (`…-prerestore.zip`, listed with the others). Restoring it undoes
   the restore.
4. **Files.** Every file of the archive that the bucket no longer has, or has with another size, is put back at its
   key, with its content type and cache control. Nothing in the bucket is deleted or overwritten.
5. **Database, in one transaction** (all or nothing). Tables go parents first, in the order their foreign keys require:
   - replaced tables: every row deleted, then the backup's rows inserted;
   - `user` and `account`: merged. Missing accounts are added (without a password: they use Forgot password or social
     sign-in). They get their role back only from a signed archive. An existing account is never changed;
   - `audit_log` and `privacy_request` (the record of personal-data exports and erasures, D-139): only gain entries.
     An account erased after the backup was made comes back with the restore: Users → Privacy requests flags it, and
     the erasure must be run again (docs/PRIVACY.md);
   - sealed credentials: the backup's placeholders take the value the site holds now at the same place. A credential
     set only after the backup was made stays; one the site no longer has must be entered again;
   - account ids are remapped by email when an account exists now under another id;
   - comment replies get their parent once every comment is in;
   - sequences are moved past the restored ids;
   - every replaced table must end with exactly the backup's row count, or nothing is committed.
6. **Clear the caches.** Every replica drops what it cached (content, categories, settings, integrations, practice,
   redirects, pages). The result, with counts per table, is on the activity row and in the audit log (severity critical).

**Downtime.** Visitors keep seeing the current site until the database transaction commits: a PostgreSQL DELETE does
not block readers. Saving in the admin may wait while it runs. Scheduled publishing and background jobs pause on every
replica. The SEO agent's own flows are not paused: one that writes during the restore may fail and is retried by its
schedule. This is not zero-downtime for writes.

**If a restore fails** nothing in the database changed: the transaction rolls back. Files already put back stay, but
they are only files that were missing. The activity row says why. Fix the cause and restore again. To undo a restore
that succeeded, restore its safety backup (the activity row and audit entry name it). A restore whose pod stopped
part-way is marked failed and is never restarted on its own.

**Not restored by design:** sessions (everyone signs in again), API keys (issue new ones, for example for
`content.yml`), MCP tokens (clients sign in again), the job queue, and the backup history of the deployment.
`site.json` and `config/` come from the site repository's ConfigMap: the archive keeps a copy for reference only.

## Scheduling

There is one scheduler for backups, never two:

- **CrewAI schedule (jithendar.com).** AI & SEO → Schedules → `website-full-backup` runs `backup_flow` with cron
  `0 2 * * *` in time zone `Asia/Kolkata`, from `crewconfig/schedules.yaml` in the site's repository (D-101, format 3
  since D-120: restored on every deploy). The cron runs in the schedule's own time zone, never the node's. Enable, disable, change
  or Run it there. Every run is in Flow runs, with a line per phase and a backup report.
- **Built-in schedule.** Settings → System → Backups: off, daily or weekly at an hour (UTC), full site or database only.
  It stands down while any enabled CrewAI schedule runs `backup_flow` (the settings page says so), so a site without
  the SEO agent still has scheduled backups.

Both go through the same job, so overlapping backups cannot happen: while a backup, verification or restore is queued or
running, the flow's run is skipped (outcome "skipped") and the built-in schedule waits for its next tick. Every replica
ticks; one claims each run under an advisory lock. A run survives the pod that started it: its job lock runs out and
another replica takes it.

### The backup flow (`backup_flow`)

`seo-agent/app/flows/backup.py`; label "Website backup". It has no crew and calls no model: the web app's backup service
does all the work, and the flow only orchestrates, monitors and reports.

1. **start:** `POST /internal/seo-agent/backups/start` queues the backup. A run a person started (Back up now, or Run
   in AI & SEO) is recorded as a manual backup under their name; a scheduled one as the flow's.
2. **wait:** `GET /backups/runs/{id}` every 15 s, with one log line per phase. The run fails as stalled if a running
   backup stops reporting for 10 minutes (its heartbeat comes every 30 s), or if it does not start within 30 minutes.
3. **report:** the result holds the status, time, archive, size, location, database, media and validation status,
   duration, retention, storage use and any error. `POST /backups/notify` emails it to the SEO report recipients when
   email is set up.

Inputs: `type` (full | database) and `notify` (always | failures | never). The run succeeds only when the web app
reports the backup completed and verified. The report holds names, counts, sizes and states: never contents or a
credential (the web app builds it from its own record).

## Retention

After each successful backup the newest **N of each type** are kept (Settings → System → Backups → Keep the newest; full
site, database only and before a restore are counted apart). If "Delete backups older than" is set, older ones go too.
Two backups are never removed: the newest of each type, and one being verified or restored. Format-1 backups are never
removed automatically; delete them by hand. Admin → Backups shows how many are stored and their total size.

"Largest backup allowed (MB)" refuses to start a backup expected to be larger (database size plus files) and stops one
whose archive passes it; empty means no limit. The pods' disks are never used, so local disk space is never what limits
a backup. Bucket quotas, if the provider has any, are the provider's.

## Recovering the site on a fresh deployment

1. **Restore the deployment's secrets from where they are kept**, never from a backup. Use the same values as before;
   `deployment/restore-requirements.json` lists them:
   - `SETTINGS_ENCRYPTION_KEY` (Secret `jithendar-com-env`). Without the same key, encrypted archives cannot be opened,
     signatures do not verify (you would have to tick "not signed"), and every stored credential must be entered again;
   - `BETTER_AUTH_SECRET`, `ADMIN_BOOTSTRAP_TOKEN` (`jithendar-com-env`);
   - the database credentials (Secret `postgres-db-credentials`, written by Terraform in the miniKube repository);
   - the bucket credentials `R2_*` or `S3_*`;
   - `SEO_AGENT_CALLBACK_TOKEN` and `SEO_AGENT_TOKEN` (`jithendar-com-env`, `seo-agent-env`);
   - the optional Secrets `jithendar-com-crewconfig`, `jithendar-com-rag` and `seo-agent-rag`.
2. **Deploy the same version of the site or a newer one** (jithendar.com `deploy-kubernetes.yml`). The migrations
   create the empty schema.
3. **Sign in** as the bootstrap admin (`ADMIN_BOOTSTRAP_TOKEN`).
4. **Point Settings → Media & storage and Settings → System → Backups at the bucket** (with `R2_*` in the Secret,
   storage is already set). If the backups are in that bucket under `jithendar/backups/`, they are listed. Otherwise
   copy the archive there, for example `aws s3 cp <file>.zip s3://<bucket>/jithendar/backups/` with the R2 endpoint, or
   `rclone copy`. A downloaded copy works as well: it verifies with the same signature.
5. **Admin → Backups → the newest full backup → Restore…**, with database and files ticked.
6. **Afterwards:** people sign in again (sessions are not restored); staff set a password with Forgot password if they
   had one; issue new API keys (for example `JITHENDAR_API_KEY` for `content.yml`); MCP clients sign in again; enter
   any credential the restore reports as cleared.

## Recovery rehearsal

A rehearsal proves the newest backup can bring the site back on an empty database and an empty bucket, without
touching production.

**In code (every CI run).** `tests/backup-recovery-rehearsal.test.ts` makes a full backup of a small site, throws
away everything but the archive (a new database with migrations only, a bucket that holds only the archive and its
sidecar), restores through the same job the admin page uses, and checks that every table has the row count the
manifest recorded and that every restored file's SHA-256, read back from the bucket, matches its line in
`checksums/SHA256SUMS`. A second test runs the rehearsal report below (`src/lib/backup/rehearsal-report.ts`) on that
restore: it passes, then names a deleted file, a changed file and a lost row; `tests/backup-rehearsal-report.test.ts`
covers each rule of the comparison, a wrong key included.

**On the real archive (owner, in an isolated environment).** The archive is encrypted and signed with a key derived
from `SETTINGS_ENCRYPTION_KEY`, which only the cluster holds, so this runs in the cluster, in its own namespace
`restore-rehearsal`, with its own empty PostgreSQL and its own MinIO bucket. It never receives the production database
or bucket credentials, and a NetworkPolicy lets its pods reach only each other and DNS, so nothing there can write to
production, send email or call an outside service. Run from a workstation with `kubectl` (production context), `jq`,
`openssl`, the AWS CLI with a read-only R2 profile, and the MinIO client `mc`.

1. Namespace, isolation, database and bucket.

   ```sh
   NS=restore-rehearsal
   ARCHIVE=jithendar-com-backup-2026-12-16-054642-full.zip   # the archive to rehearse
   STARTED=$(date -u +%FT%TZ)                                # the start of the recovery time (RTO), for step 5
   kubectl create namespace $NS
   kubectl label namespace $NS istio-injection=disabled
   PGPW=$(openssl rand -hex 24); MINIOPW=$(openssl rand -hex 24)
   kubectl -n $NS create secret generic rehearsal-store \
     --from-literal=POSTGRES_PASSWORD=$PGPW \
     --from-literal=DATABASE_URL=postgres://rehearsal:$PGPW@postgres:5432/rehearsal \
     --from-literal=MINIO_ROOT_USER=rehearsal --from-literal=MINIO_ROOT_PASSWORD=$MINIOPW \
     --from-literal=S3_ACCESS_KEY_ID=rehearsal --from-literal=S3_SECRET_ACCESS_KEY=$MINIOPW
   # Only the three keys a restore needs, copied without writing them to disk.
   kubectl -n jithendar get secret jithendar-com-env -o json \
     | jq '{apiVersion:"v1",kind:"Secret",type:"Opaque",metadata:{name:"rehearsal-env",namespace:"restore-rehearsal"},
            data:(.data|{SETTINGS_ENCRYPTION_KEY,BETTER_AUTH_SECRET,ADMIN_BOOTSTRAP_TOKEN})}' \
     | kubectl apply -f -
   kubectl -n jithendar get configmap jithendar-com-site -o json \
     | jq '{apiVersion:"v1",kind:"ConfigMap",metadata:{name:"jithendar-com-site",namespace:"restore-rehearsal"},data:.data}' \
     | kubectl apply -f -
   # The image production runs now, by digest.
   IMAGE=$(kubectl -n jithendar get pods -l app=jithendar-com \
     -o jsonpath='{.items[0].status.containerStatuses[?(@.name=="web")].imageID}' | sed 's|^docker-pullable://||')
   echo "$IMAGE"
   ```

2. Apply the rehearsal (PostgreSQL, MinIO and the site, all on throwaway volumes).

   ```sh
   cat <<EOF | kubectl -n $NS apply -f -
   apiVersion: networking.k8s.io/v1
   kind: NetworkPolicy
   metadata: { name: isolate }
   spec:
     podSelector: {}
     policyTypes: [Ingress, Egress]
     ingress: [ { from: [ { podSelector: {} } ] } ]
     egress:
     - to: [ { podSelector: {} } ]
     - to: [ { namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: kube-system } } } ]
       ports: [ { port: 53, protocol: UDP }, { port: 53, protocol: TCP } ]
   ---
   apiVersion: v1
   kind: Pod
   metadata: { name: postgres, labels: { app: postgres } }
   spec:
     containers:
     - name: postgres
       image: postgres:17
       env:
       - { name: POSTGRES_USER, value: rehearsal }
       - { name: POSTGRES_DB, value: rehearsal }
       - { name: POSTGRES_PASSWORD, valueFrom: { secretKeyRef: { name: rehearsal-store, key: POSTGRES_PASSWORD } } }
       volumeMounts: [ { name: data, mountPath: /var/lib/postgresql/data } ]
     volumes: [ { name: data, emptyDir: { sizeLimit: 4Gi } } ]
   ---
   apiVersion: v1
   kind: Service
   metadata: { name: postgres }
   spec: { selector: { app: postgres }, ports: [ { port: 5432 } ] }
   ---
   apiVersion: v1
   kind: Pod
   metadata: { name: minio, labels: { app: minio } }
   spec:
     containers:
     - name: minio
       image: minio/minio:latest
       args: [server, /data]
       envFrom: [ { secretRef: { name: rehearsal-store } } ]
       volumeMounts: [ { name: data, mountPath: /data } ]
     volumes: [ { name: data, emptyDir: { sizeLimit: 8Gi } } ]
   ---
   apiVersion: v1
   kind: Service
   metadata: { name: minio }
   spec: { selector: { app: minio }, ports: [ { port: 9000 } ] }
   ---
   apiVersion: v1
   kind: Pod
   metadata: { name: site, labels: { app: site } }
   spec:
     securityContext: { runAsUser: 1000, runAsGroup: 1000, runAsNonRoot: true }
     containers:
     - name: web
       image: $IMAGE
       env:
       - { name: APP_ENV, value: rehearsal }          # not "production": plain-http sign-in, no search-engine pings
       - { name: SITE_URL, value: "http://localhost:3000" }
       - { name: WEB_ROLE, value: all }               # pages and the backup job loop in one pod
       - { name: S3_REGION, value: us-east-1 }
       - { name: S3_BUCKET, value: jithendar }
       - { name: S3_ENDPOINT, value: "http://minio:9000" }
       - { name: DATABASE_URL, valueFrom: { secretKeyRef: { name: rehearsal-store, key: DATABASE_URL } } }
       - { name: S3_ACCESS_KEY_ID, valueFrom: { secretKeyRef: { name: rehearsal-store, key: S3_ACCESS_KEY_ID } } }
       - { name: S3_SECRET_ACCESS_KEY, valueFrom: { secretKeyRef: { name: rehearsal-store, key: S3_SECRET_ACCESS_KEY } } }
       envFrom: [ { secretRef: { name: rehearsal-env } } ]
       ports: [ { containerPort: 3000 } ]
       volumeMounts:
       - { name: tmp, mountPath: /tmp }
       - { name: next-cache, mountPath: /app/.next/cache }
       - { name: empty, mountPath: /app/content }
       - { name: site, mountPath: /app/site }
     volumes:
     - { name: tmp, emptyDir: { sizeLimit: 64Mi } }
     - { name: next-cache, emptyDir: { sizeLimit: 256Mi } }
     - { name: empty, emptyDir: { sizeLimit: 1Mi } }
     - name: site
       configMap:
         name: jithendar-com-site
         items:
         - { key: site.json, path: site.json }
         - { key: config.gone.json, path: config/gone.json }
         - { key: config.hire-me-profile.json, path: config/hire-me-profile.json }
         - { key: config.redirects.json, path: config/redirects.json }
   EOF
   kubectl -n $NS wait --for=condition=Ready pod/postgres pod/minio --timeout=180s
   ```

   The site pod starts after PostgreSQL and runs the migrations on its empty database (`kubectl -n $NS logs site`
   shows "database ready"). If it stops on a missing variable, the log names it.

3. Copy the archive in, read-only on production. The archive and its sidecar go from R2 to the workstation, then
   into MinIO under the same key. Use an R2 API token with Object Read only (profile `r2-readonly` below); no
   production credential enters the namespace.

   ```sh
   R2=https://<account-id>.r2.cloudflarestorage.com
   aws s3 cp s3://jithendar/jithendar/backups/$ARCHIVE      . --endpoint-url $R2 --profile r2-readonly
   aws s3 cp s3://jithendar/jithendar/backups/$ARCHIVE.json . --endpoint-url $R2 --profile r2-readonly
   kubectl -n $NS port-forward pod/minio 9000:9000 &
   mc alias set rehearsal http://localhost:9000 rehearsal "$MINIOPW"
   mc mb rehearsal/jithendar
   mc cp $ARCHIVE $ARCHIVE.json rehearsal/jithendar/jithendar/backups/
   ```

4. Restore.

   ```sh
   kubectl -n $NS port-forward pod/site 3000:3000 &
   ```

   Open http://localhost:3000/setup, create the first admin with the bootstrap token (the same token as production;
   use your usual admin email so the `user` count matches). Settings → System & operations → Backups: turn the
   destination on with bucket `jithendar` (the MinIO bucket) and save. Then Admin → Backups: the archive is listed. Open it →
   Restore…, tick database and files, type RESTORE. When it finishes, its Details page must show Verified, signature
   valid, and no error.

5. Compare what came back with the archive (KAN-185, D-384). Download the plain copy of the archive from the
   rehearsal site (Admin → Backups → the archive → Download, saved as `plain-copy.zip`), then run the report from a
   checkout of moks-cms (`npm ci` once). It reads only: the database in one read-only transaction, the bucket by
   listing and reading, and refuses an R2 or S3 endpoint, so it can never read production's bucket by mistake.

   ```sh
   kubectl -n $NS port-forward pod/postgres 5432:5432 &
   REHEARSAL_S3_ACCESS_KEY_ID=rehearsal REHEARSAL_S3_SECRET_ACCESS_KEY="$MINIOPW" \
   npx tsx scripts/restore-rehearsal-report.ts \
     --archive plain-copy.zip \
     --database-url "postgres://rehearsal:$PGPW@localhost:5432/rehearsal" \
     --s3-endpoint http://localhost:9000 --bucket jithendar \
     --started-at "$STARTED" --out rehearsal-report
   ```

   It checks every entry of the plain copy against `checksums/SHA256SUMS` (a damaged download is reported, not
   compared), every table's row count against `manifest.json`, every restored file's SHA-256 against its
   `uploads/` line, and the restore job's own record in `backup_run` (completed, signed, verified). It writes
   `rehearsal-report/report.json` and `report.md` and exits 0 when everything matches, 1 when it found a problem,
   2 when it could not run.
   - Only `audit_log`, `backup_run` and `job` may have more rows (the restore writes to them), and `user` one more
     (the setup admin, when its email matched no archived admin). Fewer rows than the archive always fail.
   - A table the rehearsal site wrote to by itself while it ran fails until you say why:
     `--allow-growth <table>="<reason>"` (repeatable); the reason goes into the report.
   - A table the restore reported it does not restore (this version has no such table) is listed, not failed.
   - Files in the bucket that the archive does not list (written by the rehearsal site) are noted, not failed.
   - A restore refused because the rehearsal holds a different `SETTINGS_ENCRYPTION_KEY` (or one that ran as
     unsigned) fails with that reason: copy production's key again (step 1) and restore again.
   - RTO is the restore job's duration and, with `--started-at`, the time from step 1; RPO is how old the archive's
     database snapshot was when the restore started.

6. Record the evidence. Attach `rehearsal-report/report.md` and `report.json` to KAN-185, and copy the summary lines
   (archive, tables, files, RTO, RPO) into `docs/engineering/production-readiness-report.md`, section 8. The report
   holds counts, checksums and bucket keys, no rows.

   Without Node on the workstation, the same checks by hand:

   ```sh
   mkdir check && cd check && unzip -q ../plain-copy.zip && cd */
   jq -r '.database.perTable[] | "\(.name) \(.rows)"' manifest.json | sort > ../../expected.txt
   kubectl -n $NS exec postgres -- psql -U rehearsal -d rehearsal -Atc \
     "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'" \
     | while read t; do
         printf '%s %s\n' "$t" "$(kubectl -n $NS exec postgres -- psql -U rehearsal -d rehearsal -Atc "select count(*) from \"$t\"")"
       done | sort > ../../restored.txt
   cd ../.. && join expected.txt restored.txt | awk '$2 != $3 { print "DIFFERENT:", $0 }'
   mkdir -p check/restored/uploads
   mc mirror --quiet --exclude "jithendar/backups/*" rehearsal/jithendar check/restored/uploads
   cd check/restored && grep '  uploads/' ../*/checksums/SHA256SUMS | sha256sum -c --quiet && echo "all files match"; cd ../..
   ```

7. Clean up. Everything in the namespace is on throwaway volumes.

   ```sh
   kill %1 %2 %3                    # the three port-forwards
   kubectl delete namespace restore-rehearsal
   mc alias remove rehearsal
   rm -rf check expected.txt restored.txt plain-copy.zip $ARCHIVE $ARCHIVE.json   # the plain copy holds personal data
   ```

   Rollback of the whole rehearsal is this step: nothing outside the namespace was changed. Keep
   `rehearsal-report/` (no personal data) until the evidence is attached.

## Alerts

The web worker checks backup health once a minute (one replica per round, `src/lib/backup/health.ts`, D-357) and
emails the editorial alert recipients (the drafts digest and report recipients) through the site's email:

- **A backup failed:** each failed backup, verification or restore of the last 48 hours, once, with its error. A failed
  email is tried again on the next round.
- **No recent backup:** when backups are scheduled (the backup flow's schedule, or the built-in schedule) and none has
  completed for 36 hours on a daily schedule or 180 hours on a weekly one (`BACKUP_ALERT_MAX_AGE_HOURS` overrides
  both). Once per missing backup; the next successful one arms it again. Nothing is checked while backups are not
  scheduled or the storage bucket is off.
- **Lost runs:** a backup or restore whose job ended without finishing (its pod stopped on every attempt, for example
  during deployments) was left "running" forever. The check marks it failed with that reason, which also emails it.
  A restore interrupted this way changed nothing in the database (one transaction).

The same state is exported on `/api/metrics` as `moks_backup_last_success_timestamp_seconds`,
`moks_backup_last_failure_timestamp_seconds`, `moks_backup_overdue` and `moks_backup_check_timestamp_seconds`, with the
rules `BackupOverdue` and `BackupFailedRecently` in `docs/seo/prometheus-alerts.yml` for when Prometheus rules are
applied.

### Releases during a backup (D-375)

A full backup takes about 15 minutes. A release replaces the worker pod (`jithendar-com-worker`), which stops the old
one with SIGTERM. Before D-375 Next.js exited at once, the backup was cut, its job's lock ran out and the next attempt
started from the beginning; on 2026-12-15/16 three releases in one night used up all 3 attempts. Now the worker stops
gracefully (`src/lib/drain.ts`), when its Deployment sets `NEXT_MANUAL_SIG_HANDLE`:

- the old pod claims no new job and starts no new worker tick, finishes the job it holds (the backup, its lock still
  renewed, so the new pod does not take it), then exits;
- the new pod starts at the same time and takes everything else; the rollout does not wait for the old pod;
- the wait is capped by `WORKER_DRAIN_SECONDS` (default 1500, 25 minutes); keep `terminationGracePeriodSeconds` above
  it (jithendar.com sets 1800). Past the cap the old behaviour applies: the job goes back to the queue.

Logs: `worker draining` when the signal comes, `worker drained` with `outcome` idle or timeout when the pod exits.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Turn on the backup destination first" | Settings → System → Backups → Storage bucket: tick "Back up to the storage bucket", Save and test. |
| "Another backup operation is waiting to start / running" | One operation at a time. Wait, or Cancel it on Admin → Backups. |
| Stuck on "Waiting to start" | No replica runs the backup loop: check the pods (`kubectl -n jithendar get pods`) and Loki for `backup schedule tick failed`. |
| "Not started: the backup would be about …" | The size limit. Raise or clear "Largest backup allowed" in Settings → System → Backups. |
| "Attempt N failed (…); it will be tried again" | A storage or network error. It is retried up to 3 times; check the bucket and its credentials if it keeps failing. |
| "The archive failed verification and was deleted" | The bucket returned different bytes than were written. Check the storage service, then back up again. |
| Verification failed on an older backup | The object changed in the bucket (corruption, or someone replaced it). Use another backup; the Details page lists the problems. |
| "encrypted with a key this site does not have" | `SETTINGS_ENCRYPTION_KEY` is not the one the backup was made with. Restore the old key in the Secret. |
| "made by a newer version of the site" | Deploy that version (or newer) first, then restore. |
| Restore failed part-way | Nothing in the database changed (one transaction). Read the reason on the activity row; fix it and restore again. |
| The flow run failed as "stalled" | The backup's pod stopped. The job queue gives it to another replica on its own; the next scheduled run follows. |
| "Interrupted: the worker running it stopped on every attempt" | The pods restarted during the backup each time. Since D-375 a release waits for the backup; check that the worker Deployment sets `NEXT_MANUAL_SIG_HANDLE` and a grace period above `WORKER_DRAIN_SECONDS`, and look for `worker drained` with `outcome: timeout` (the backup took longer than the cap) or an out-of-memory kill. Back up again. |
| No report email | Email is not set up, or there are no SEO report recipients. The report is in the flow run either way. |

Logs (Loki, `service=jithendar-com`): `worker draining`, `worker drained`, `backup run lost`, `backup health check failed`, `backup requested`, `backup finished`, `backup operation failed`, `backup operation
will retry`, `old backups removed`, `scheduled backup queued`, `site restored from a backup`. Traces: `backup backup`,
`backup verify`, `backup restore`. The agent logs (`service=seo-agent`) have `backup_start`, `backup_progress` and
`backup_report`.

## Security

- Admins only, for every page, action, route and callback. A demo account can see the list, but cannot download, make,
  verify, restore, delete or cancel anything.
- Nothing from an archive is executed or written to the disk. Rows go to PostgreSQL as parameters
  (`jsonb_populate_recordset`). Files go to the bucket only under keys that pass `safeObjectKey`: inside `jithendar/`,
  never the backups or the expiring images, no `..`, no control characters.
- An archive with an entry outside its folder, a `..` or absolute path, a symbolic link, two entries of one name, or a
  file this format does not write is refused as a whole: ZIP Slip has no way in.
- The signature covers the manifest; the manifest covers SHA256SUMS; SHA256SUMS covers every file. Whoever can write
  to the bucket cannot make an archive this site accepts as signed. Accounts recreated from an unsigned archive are
  readers.
- Logs and records hold counts, names and states, never rows or secrets. Archive names are not secret; their contents
  are, so keep the bucket private.
