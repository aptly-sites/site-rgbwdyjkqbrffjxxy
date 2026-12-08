import { HttpError } from './http.js';

const draftRetention = 30 * 24 * 60 * 60_000;
const ready = new WeakMap();

const tables = [
  `CREATE TABLE IF NOT EXISTS drafts (
    property_id TEXT PRIMARY KEY, step INTEGER NOT NULL, furthest INTEGER NOT NULL, revision INTEGER NOT NULL,
    answers TEXT NOT NULL, saved_at TEXT NOT NULL, saved_ms INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS draft_files (
    property_id TEXT NOT NULL, field TEXT NOT NULL, file_id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
    PRIMARY KEY (property_id, file_id))`,
  `CREATE TABLE IF NOT EXISTS submissions (
    property_id TEXT PRIMARY KEY, status TEXT NOT NULL, started_ms INTEGER NOT NULL,
    submitted_at TEXT, hoa_contact_id TEXT, follow_ups TEXT)`,
  `CREATE TABLE IF NOT EXISTS owner_intakes (
    board_id TEXT NOT NULL, contact_id TEXT NOT NULL, card_id TEXT, claimed_at INTEGER NOT NULL,
    PRIMARY KEY (board_id, contact_id))`,
  'CREATE TABLE IF NOT EXISTS limits (key TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS limits_key ON limits (key, at)',
  `CREATE TABLE IF NOT EXISTS challenges (
    id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
    request_id TEXT, contact_ids TEXT NOT NULL, email TEXT NOT NULL)`,
];

/** Returns the D1 binding, creating the tables the first time. The binding is named DB. */
export async function database(env) {
  if (!env.DB) throw new HttpError(503, 'The owner portal is not configured yet.');
  if (!ready.has(env.DB)) {
    ready.set(env.DB, env.DB.batch(tables.map(sql => env.DB.prepare(sql))).catch(error => {
      ready.delete(env.DB);
      throw error;
    }));
  }
  await ready.get(env.DB);
  return env.DB;
}

/** Allows at most `limit` hits per key in the window. One atomic statement, so parallel requests cannot all pass. */
export async function allow(env, key, limit, windowMs) {
  const db = await database(env);
  const now = Date.now();
  if (Math.random() < 0.05) await db.prepare('DELETE FROM limits WHERE at < ?').bind(now - 24 * 60 * 60_000).run();
  const result = await db.prepare(
    'INSERT INTO limits (key, at) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM limits WHERE key = ?1 AND at > ?3) < ?4',
  ).bind(key, now, now - windowMs, limit).run();
  return result.meta.changes === 1;
}

export async function getDraft(env, propertyId) {
  const db = await database(env);
  const row = await db.prepare('SELECT * FROM drafts WHERE property_id = ?').bind(propertyId).first();
  if (!row) return null;
  return {
    step: row.step, furthestStep: row.furthest, revision: row.revision, savedAt: row.saved_at,
    answers: JSON.parse(row.answers),
  };
}

/** Compare-and-swap on the revision. Returns false when another save won. */
export async function saveDraft(env, propertyId, revision, { step, furthestStep, answers }, { blockDuringSubmission = false } = {}) {
  const db = await database(env);
  const now = Date.now();
  const savedAt = new Date(now).toISOString();
  const values = [step, furthestStep, JSON.stringify(answers), savedAt, now];
  const guard = blockDuringSubmission
    ? " AND NOT EXISTS (SELECT 1 FROM submissions WHERE property_id = ? AND status IN ('pending', 'done'))"
    : '';
  const args = blockDuringSubmission ? [propertyId] : [];
  if (Math.random() < 0.05) await db.prepare('DELETE FROM drafts WHERE saved_ms < ?').bind(now - draftRetention).run();
  const statement = revision === 0
    ? db.prepare(`INSERT INTO drafts (step, furthest, answers, saved_at, saved_ms, revision, property_id)
        SELECT ?, ?, ?, ?, ?, 1, ? WHERE 1${guard} ON CONFLICT (property_id) DO NOTHING`).bind(...values, propertyId, ...args)
    : db.prepare(`UPDATE drafts SET step = ?, furthest = ?, answers = ?, saved_at = ?, saved_ms = ?,
        revision = revision + 1 WHERE property_id = ? AND revision = ?${guard}`).bind(...values, propertyId, revision, ...args);
  return (await statement.run()).meta.changes === 1;
}

export async function deleteDraft(env, propertyId) {
  const db = await database(env);
  await db.batch([
    db.prepare('DELETE FROM drafts WHERE property_id = ?').bind(propertyId),
    db.prepare('DELETE FROM draft_files WHERE property_id = ?').bind(propertyId),
  ]);
}

/** Uploads are kept apart from the draft so attaching a file never changes the draft revision. */
export async function draftFiles(env, propertyId) {
  const db = await database(env);
  const { results } = await db.prepare('SELECT field, file_id, name, size FROM draft_files WHERE property_id = ? ORDER BY rowid').bind(propertyId).all();
  const files = {};
  for (const row of results) (files[row.field] ??= []).push({ id: row.file_id, name: row.name, size: row.size });
  return files;
}

export async function addDraftFile(env, propertyId, field, file, { multiple, limit }) {
  const db = await database(env);
  if (!multiple) await db.prepare('DELETE FROM draft_files WHERE property_id = ? AND field = ?').bind(propertyId, field).run();
  const result = await db.prepare(`INSERT INTO draft_files (property_id, field, file_id, name, size)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM draft_files WHERE property_id = ?1 AND field = ?2) < ?6`)
    .bind(propertyId, field, file.id, file.name, file.size, limit).run();
  return result.meta.changes === 1;
}

export async function removeDraftFile(env, propertyId, fileId) {
  const db = await database(env);
  await db.prepare('DELETE FROM draft_files WHERE property_id = ? AND file_id = ?').bind(propertyId, fileId).run();
}

export async function getSubmission(env, propertyId) {
  const db = await database(env);
  const row = await db.prepare('SELECT * FROM submissions WHERE property_id = ?').bind(propertyId).first();
  return row && {
    status: row.status, startedMs: row.started_ms, submittedAt: row.submitted_at,
    hoaContactId: row.hoa_contact_id, followUps: row.follow_ups ? JSON.parse(row.follow_ups) : [],
  };
}

/** Claims the submit for this property. A claim older than `staleMs` can be taken over, so a crashed submit can retry. */
export async function claimSubmission(env, propertyId, staleMs = 120_000) {
  const db = await database(env);
  const now = Date.now();
  const result = await db.prepare(`INSERT INTO submissions (property_id, status, started_ms) VALUES (?1, 'pending', ?2)
      ON CONFLICT (property_id) DO UPDATE SET status = 'pending', started_ms = ?2
      WHERE submissions.status = 'failed' OR (submissions.status = 'pending' AND submissions.started_ms < ?3)`)
    .bind(propertyId, now, now - staleMs).run();
  return result.meta.changes === 1;
}

export async function failSubmission(env, propertyId) {
  const db = await database(env);
  await db.prepare("UPDATE submissions SET status = 'failed' WHERE property_id = ? AND status = 'pending'").bind(propertyId).run();
}

export async function recordHoaContact(env, propertyId, contactId) {
  const db = await database(env);
  await db.prepare('UPDATE submissions SET hoa_contact_id = ? WHERE property_id = ?').bind(contactId, propertyId).run();
}

export async function finishSubmission(env, propertyId, submittedAt, followUps) {
  const db = await database(env);
  await db.prepare("UPDATE submissions SET status = 'done', submitted_at = ?, follow_ups = ? WHERE property_id = ?")
    .bind(submittedAt, JSON.stringify(followUps), propertyId).run();
}

/** A corrections round trip reopens a property the owner already submitted. */
export async function reopenSubmission(env, propertyId) {
  const db = await database(env);
  await db.prepare("DELETE FROM submissions WHERE property_id = ? AND status = 'done'").bind(propertyId).run();
}

/**
 * Sign-in state lives here, not in anything the browser can read, so a token cannot reveal whether an
 * address belongs to an owner. The browser only ever holds the random `id`.
 */
export async function createChallenge(env, id, email, expires) {
  const db = await database(env);
  const now = Date.now();
  if (Math.random() < 0.05) await db.prepare('DELETE FROM challenges WHERE created < ?').bind(now - 24 * 60 * 60_000).run();
  await db.prepare('INSERT INTO challenges (id, attempts, created, expires, request_id, contact_ids, email) VALUES (?, 0, ?, ?, NULL, ?, ?)')
    .bind(id, now, expires, '[]', email).run();
}

export async function fillChallenge(env, id, requestId, contactIds) {
  const db = await database(env);
  await db.prepare('UPDATE challenges SET request_id = ?, contact_ids = ? WHERE id = ?').bind(requestId, JSON.stringify(contactIds), id).run();
}

export async function resendableChallenge(env, id, since) {
  const db = await database(env);
  return db.prepare('SELECT email, created FROM challenges WHERE id = ? AND attempts < 99 AND created > ?')
    .bind(id, since).first();
}

export async function replaceChallenge(env, previousId, id, now, expires, since) {
  const db = await database(env);
  const [created] = await db.batch([
    db.prepare(`INSERT INTO challenges (id, attempts, created, expires, request_id, contact_ids, email)
       SELECT ?, 0, ?, ?, NULL, '[]', email FROM challenges
       WHERE id = ? AND attempts < 99 AND created > ?`).bind(id, now, expires, previousId, since),
    db.prepare('UPDATE challenges SET attempts = 99 WHERE id = ? AND EXISTS (SELECT 1 FROM challenges WHERE id = ?)')
      .bind(previousId, id),
  ]);
  return created.meta.changes === 1;
}

/** Spends one attempt. Returns the challenge, or null when it is unknown, expired, used up or already closed. */
export async function spendChallengeAttempt(env, id, limit = 5) {
  const db = await database(env);
  const now = Date.now();
  const result = await db.prepare('UPDATE challenges SET attempts = attempts + 1 WHERE id = ?1 AND attempts < ?2 AND expires > ?3')
    .bind(id, limit, now).run();
  if (result.meta.changes !== 1) return null;
  const row = await db.prepare('SELECT * FROM challenges WHERE id = ?').bind(id).first();
  return { id: row.id, requestId: row.request_id, contactIds: JSON.parse(row.contact_ids), email: row.email };
}

export async function closeChallenge(env, id) {
  const db = await database(env);
  await db.prepare('UPDATE challenges SET attempts = 99 WHERE id = ?').bind(id).run();
}

export async function ownerIntakeRecord(env, boardId, contactId) {
  const db = await database(env);
  return db.prepare('SELECT card_id, claimed_at FROM owner_intakes WHERE board_id = ? AND contact_id = ?')
    .bind(boardId, contactId).first();
}

export async function claimOwnerIntake(env, boardId, contactId) {
  const db = await database(env);
  const now = Date.now();
  const result = await db.prepare(
    `INSERT INTO owner_intakes (board_id, contact_id, claimed_at) VALUES (?, ?, ?)
     ON CONFLICT (board_id, contact_id) DO UPDATE SET claimed_at = excluded.claimed_at
     WHERE owner_intakes.card_id IS NULL AND owner_intakes.claimed_at < ?`,
  ).bind(boardId, contactId, now, now - 120_000).run();
  return result.meta.changes === 1;
}

export async function recordOwnerIntake(env, boardId, contactId, cardId) {
  const db = await database(env);
  await db.prepare(
    'UPDATE owner_intakes SET card_id = ? WHERE board_id = ? AND contact_id = ? AND card_id IS NULL',
  ).bind(cardId, boardId, contactId).run();
}
