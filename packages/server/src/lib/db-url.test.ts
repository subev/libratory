import { describe, expect, it } from "vitest";

import { prepareDatabaseConnection } from "./db-url.ts";

describe("prepareDatabaseConnection", () => {
  it("leaves an ordinary TCP URL untouched", () => {
    const url = "postgres://libratory:secret@localhost:5432/libratory";
    expect(prepareDatabaseConnection(url)).toEqual({
      connectionString: url,
      options: {},
    });
  });

  it("moves a libpq host query parameter into the connection options", () => {
    expect(prepareDatabaseConnection("postgres://libratory@localhost/libratory?host=/run/postgresql")).toEqual({
      connectionString: "postgres://libratory@localhost/libratory",
      options: { host: "/run/postgresql" },
    });
  });

  it("keeps other query parameters when removing host", () => {
    expect(
      prepareDatabaseConnection("postgres://libratory@localhost/libratory?host=/run/postgresql&sslmode=require"),
    ).toEqual({
      connectionString: "postgres://libratory@localhost/libratory?sslmode=require",
      options: { host: "/run/postgresql" },
    });
  });

  it("accepts an empty authority with an encoded socket path", () => {
    expect(prepareDatabaseConnection("postgres:///libratory?host=%2Frun%2Fpostgresql")).toEqual({
      connectionString: "postgres:///libratory",
      options: { host: "/run/postgresql" },
    });
  });
});
