# Independent backup and isolated recovery

Design approved in the parent task: PostgreSQL custom dump and private Netlify
Blobs travel together in an authenticated AES-256-GCM archive. The independent
32-byte key is a private file outside the archive. Source access is read only.
The source snapshot is taken after acquiring the shared application catalog
lock; list/ETag checks detect independent object changes. No application worker
is started during recovery.

- [x] Write failing synthetic adapter tests for encrypted round trip, tampering,
      missing images, unsafe paths, nonempty destinations and explicit restore mode.
- [x] Implement streaming package/encryption, manifest and Blob adapter support.
- [x] Add PostgreSQL exported snapshot, schema/data fingerprints and guarded
      pg_restore into an explicitly named empty local disposable database.
- [x] Exercise actual PostgreSQL 17 with synthetic migrations/fixtures and
      independent in-memory Blobs; compare restored data and image bytes.
- [x] Document commands, independent key storage, retention, partial failures,
      recovery acceptance, remaining live-provider validation and source references.

No production mutation, migrations, role changes, credential changes, real
notifications, destructive cleanup or restore over existing data is authorized.
