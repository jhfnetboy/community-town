import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS applications (
  id                TEXT PRIMARY KEY,
  community_name    TEXT NOT NULL,
  contact           TEXT NOT NULL,
  purpose           TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  lookup_code_hash  TEXT NOT NULL,
  api_key_hash      TEXT UNIQUE,
  reject_reason     TEXT,
  created_at        TEXT NOT NULL,
  decided_at        TEXT
);

CREATE TABLE IF NOT EXISTS towns (
  id                 TEXT PRIMARY KEY,
  application_id     TEXT NOT NULL UNIQUE REFERENCES applications(id),  -- 一个密钥只能建一个镇
  template           TEXT NOT NULL,
  name               TEXT NOT NULL,
  welcome            TEXT NOT NULL,
  notice             TEXT NOT NULL,
  learning_url       TEXT NOT NULL,
  play_base_url      TEXT NOT NULL,
  pages_host         TEXT,
  last_deployed_at   TEXT,
  revision           INTEGER NOT NULL DEFAULT 1,  -- 任何会改变生成结果的变更都 +1
  deployed_revision  INTEGER,                     -- 上次部署时的 revision；不等于 revision 即「有未部署的变更」
  created_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doors (
  id            TEXT PRIMARY KEY,
  from_town_id  TEXT NOT NULL REFERENCES towns(id),
  from_slot     INTEGER NOT NULL,
  to_town_id    TEXT NOT NULL REFERENCES towns(id),
  to_slot       INTEGER,                           -- 对方同意时才定
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | rejected | removed
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
`;

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  return db;
}
