import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";
import { env } from "./env.ts";
import { prepareDatabaseConnection } from "./lib/db-url.ts";

const connection = prepareDatabaseConnection(env.DATABASE_URL);

const client = postgres(connection.connectionString, connection.options);
export const db = drizzle(client, { schema });
export { client };
