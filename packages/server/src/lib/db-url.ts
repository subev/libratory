export type DatabaseConnection = {
  connectionString: string;
  options: { host?: string };
};

/**
 * postgres.js ignores libpq's `host` query parameter when the URL has an
 * authority (and forwards every query parameter it does not recognise as a
 * server setting). Move `host` into the connection options and remove it from
 * the URL so standard libpq Unix-socket URLs work.
 */
export function prepareDatabaseConnection(raw: string): DatabaseConnection {
  const url = new URL(raw);
  const host = url.searchParams.get("host");
  if (!host) return { connectionString: raw, options: {} };

  url.searchParams.delete("host");
  return { connectionString: url.toString(), options: { host } };
}
