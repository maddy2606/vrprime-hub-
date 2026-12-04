// Local database tests: a THROWAWAY PostgreSQL on this PC, reached through psql. Fake rows only.
// The host is fixed to 127.0.0.1, so nothing here can ever reach the live database.
//
//   VRP_TEST_PG_PORT   port of the throwaway server (default 54341)
//   VRP_TEST_PG_USER   its superuser (default postgres)
//   VRP_TEST_PSQL      path of psql (default: PostgreSQL 17 on Windows)
//   VRP_TEST_REBUILD   set to 1 to rebuild the schema template even when the migrations did not change
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = join(HERE, "..", "..", "migrations");
const PSQL = process.env.VRP_TEST_PSQL ?? "C:/Program Files/PostgreSQL/17/bin/psql.exe";
const PORT = process.env.VRP_TEST_PG_PORT ?? "54341";
const USER = process.env.VRP_TEST_PG_USER ?? "postgres";
const BASE = ["-X", "-h", "127.0.0.1", "-p", PORT, "-U", USER, "-At", "-q", "-v", "ON_ERROR_STOP=1"];
export const TEMPLATE = "vrp_local_template"; // stubs + every repo migration, no rows added by the tests

function psql(db, text) {
  try {
    return execFileSync(PSQL, [...BASE, "-d", db, "-f", "-"], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const err = new Error(String(e.stderr || e.message).trim().split("\n").slice(0, 3).join(" | "));
    err.sql = true;
    throw err;
  }
}

/** The repo's migration files in order. */
export function migrationFiles() {
  return readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
}

// pg_cron and pg_net do not exist on plain PostgreSQL: their "create extension" lines are dropped (stubs stand in).
const localSql = (file) => readFileSync(join(MIGRATIONS, file), "utf8").replace(/^.*create extension[^;]*(pg_cron|pg_net)[^;]*;.*$/gim, "");

/**
 * Builds the schema template from the stubs and every migration, unless it already matches the files. `upTo` stops
 * before that file name (used to build the schema as it was before one migration). Returns the template's name.
 */
export function buildTemplate(name = TEMPLATE, upTo = null) {
  const files = migrationFiles().filter((f) => !upTo || f < upTo);
  const stubs = readFileSync(join(HERE, "stubs.sql"), "utf8");
  const hash = createHash("sha256");
  hash.update(stubs);
  for (const f of files) hash.update(f).update(readFileSync(join(MIGRATIONS, f)));
  const want = hash.digest("hex");
  if (process.env.VRP_TEST_REBUILD !== "1") {
    const have = psql("postgres", `select coalesce(shobj_description(oid, 'pg_database'), '') from pg_database where datname = '${name}';`).trim();
    if (have === want) return name;
  }
  psql("postgres", `drop database if exists ${name} with (force);\ncreate database ${name};`);
  psql(name, stubs);
  for (const f of files) {
    try {
      psql(name, localSql(f));
    } catch (e) {
      throw new Error(`migration ${f} failed locally: ${e.message}`);
    }
  }
  psql("postgres", `comment on database ${name} is '${want}';`);
  return name;
}

/** A fresh database with the app's full schema. */
export function freshDb(name, template = TEMPLATE) {
  psql("postgres", `drop database if exists ${name} with (force);\ncreate database ${name} template ${template};`);
  return name;
}
export function dropDb(name) {
  psql("postgres", `drop database if exists ${name} with (force);`);
}

/** Runs statements; nothing is returned. */
export function exec(db, text) {
  psql(db, text);
}

/** Runs statements and returns the LAST output line parsed as JSON (end with a select that yields one json value). */
export function q(db, text) {
  const out = psql(db, text).trim().split(/\r?\n/).filter(Boolean);
  const last = out[out.length - 1];
  if (last === undefined) return null;
  if (last === "t") return true;
  if (last === "f") return false;
  return JSON.parse(last);
}

/** A JSON value as a SQL literal. */
export const J = (value) => `$j$${JSON.stringify(value)}$j$::jsonb`;
/** A text value as a SQL literal. */
export const T = (value) => (value === null || value === undefined ? "null" : `$t$${String(value)}$t$`);

/** SQL prefix that makes the rest of the script run as a signed-in app user (role authenticated + JWT claims). */
export const asUser = (uid) => `select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', false);\nset role authenticated;\n`;
/** SQL prefix for a visitor who is not signed in. */
export const asAnon = `select set_config('request.jwt.claims', '{"role":"anon"}', false);\nset role anon;\n`;
/** SQL prefix for the service key (Edge Functions). */
export const asService = `select set_config('request.jwt.claims', '{"role":"service_role"}', false);\nset role service_role;\n`;

/** Creates a signed-up user with a profile. Returns the id. */
export function addUser(db, id, role, name = role) {
  exec(db, `insert into auth.users (id, email) values ('${id}', '${name}@example.test');
insert into public.profiles (id, name, role, active, must_change_password) values ('${id}', '${name}', '${role}', true, false)
on conflict (id) do update set role = excluded.role;`);
  return id;
}
