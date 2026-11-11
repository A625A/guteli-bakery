import { describe, expect, it } from 'vitest';
import {
  assertDisposableDatabaseUrl,
  libpqEnvironment,
  PostgresBackupDatabase,
} from '../../scripts/backup/postgres';

describe('isolated PostgreSQL restore destination', () => {
  it('requires authenticated TLS for every non-loopback backup source', () => {
    const remote =
      'postgresql://operator:synthetic-password@backup.example/guteli';
    for (const suffix of [
      '',
      '?sslmode=disable',
      '?sslmode=allow',
      '?sslmode=prefer',
      '?sslmode=require',
      '?sslmode=verify-ca',
    ]) {
      expect(() => libpqEnvironment(remote + suffix)).toThrow('TLS');
    }
    expect(libpqEnvironment(remote + '?sslmode=verify-full').PGSSLMODE).toBe(
      'verify-full',
    );
  });

  it('rejects query redirection and conflicting TLS options', () => {
    const remote = 'postgresql://operator@backup.example/guteli';
    for (const suffix of [
      '?sslmode=verify-full&host=other.example',
      '?sslmode=verify-full&hostaddr=192.0.2.1',
      '?sslmode=verify-full&sslmode=disable',
      '?sslmode=verify-full&uselibpqcompat=true',
      '?sslmode=verify-full&ssl=false',
    ]) {
      expect(() => libpqEnvironment(remote + suffix)).toThrow('OPTIONS');
    }
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(
        libpqEnvironment(`postgresql://operator@${host}:58987/guteli`).PGHOST,
      ).toBe(host.replace(/^\[|\]$/g, ''));
    }
  });

  it('validates transport before opening the JavaScript database connection', async () => {
    for (const [url, code] of [
      ['postgresql://operator@backup.example/guteli', 'TLS'],
      [
        'postgresql://operator@127.0.0.1:58987/guteli?host=other.example',
        'OPTIONS',
      ],
    ]) {
      const database = new PostgresBackupDatabase(url, {
        binDirectory: '/unused',
      });
      await expect(database.describe()).rejects.toThrow(code);
    }
  });

  it('passes the actual URI host, port and database to native clients without ambient PG redirection', () => {
    const env = libpqEnvironment(
      'postgresql://operator:synthetic-password@127.0.0.1:58987/guteli_restore_drill?sslmode=disable',
    );
    expect(env.PGHOST).toBe('127.0.0.1');
    expect(env.PGPORT).toBe('58987');
    expect(env.PGDATABASE).toBe('guteli_restore_drill');
    expect(env.PGPASSWORD).toBe('synthetic-password');
    expect(env.PGSSLMODE).toBe('disable');
    expect(() =>
      libpqEnvironment(
        'postgresql://operator@127.0.0.1:58987/guteli_restore_drill?host=elsewhere',
      ),
    ).toThrow('DATABASE_URL_OPTIONS');
  });
  it('accepts only an explicitly named disposable database on a nondefault loopback port', () => {
    expect(
      assertDisposableDatabaseUrl(
        'postgresql://operator@127.0.0.1:58987/guteli_restore_drill',
      ).pathname,
    ).toBe('/guteli_restore_drill');
    for (const value of [
      'postgresql://operator@production.example:58987/guteli_restore_drill',
      'postgresql://operator@127.0.0.1:5432/guteli_restore_drill',
      'postgresql://operator@127.0.0.1:58987/guteli',
      'postgresql://operator@127.0.0.1:58987/guteli_restore_drill?host=production.example',
      'postgresql://operator@localhost:58987/guteli_restore_drill',
    ])
      expect(() => assertDisposableDatabaseUrl(value)).toThrow('ISOLATED');
  });
});
