import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = path.resolve(__dirname, 'data');

fs.mkdirSync(dataDir, { recursive: true });

const BUCKET = 'teachboard-files';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const isSupabaseStorageEnabled = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

let supabaseAdmin = null;
if (isSupabaseStorageEnabled) {
  supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Ensure storage bucket exists on startup
  supabaseAdmin.storage
    .createBucket(BUCKET, { public: false })
    .catch(() => {});
  console.log('Persistence: Supabase Postgres + Storage enabled');
} else {
  console.log('Persistence: Local SQLite (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY for cloud)');
}

// Local SQLite fallback when Supabase Service Role is not configured
const dbPath = path.join(dataDir, 'teachboard.db');
export const db = isSupabaseStorageEnabled ? null : new DatabaseSync(dbPath);

if (db) {
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      avatar_url TEXT,
      provider TEXT NOT NULL DEFAULT 'google',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      owner_id TEXT,
      title TEXT NOT NULL DEFAULT 'Untitled Lesson',
      file_name TEXT,
      file_blob BLOB,
      file_version INTEGER NOT NULL DEFAULT 0,
      total_pages INTEGER NOT NULL DEFAULT 0,
      current_page INTEGER NOT NULL DEFAULT 1,
      strokes_json TEXT NOT NULL DEFAULT '{}',
      canvas_settings_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rooms_owner_updated
      ON rooms(owner_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS library_items (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      total_pages INTEGER NOT NULL DEFAULT 1,
      file_blob BLOB NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_library_owner_created
      ON library_items(owner_id, created_at DESC);
  `);

  try {
    db.exec(`ALTER TABLE rooms ADD COLUMN canvas_settings_json TEXT NOT NULL DEFAULT '{}'`);
  } catch {
    // Already exists
  }
}

const DEFAULT_CANVAS_SETTINGS = {
  pattern: 'grid',
  spacing: 32,
  boardColor: 'auto',
  docScale: 0.85,
  layoutMode: 'continuous',
};

export function getDataDir() {
  return dataDir;
}

export async function upsertUser({ id, email, name, avatarUrl, provider }) {
  const now = Date.now();
  if (supabaseAdmin) {
    const { error } = await supabaseAdmin.from('tb_users').upsert(
      {
        id,
        email,
        name,
        avatar_url: avatarUrl || null,
        provider: provider || 'google',
        created_at: now,
      },
      { onConflict: 'id' }
    );
    if (error) throw new Error(error.message);
    return await getUserById(id);
  }

  db.prepare(`
    INSERT INTO users (id, email, name, avatar_url, provider, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      avatar_url = excluded.avatar_url,
      provider = excluded.provider
  `).run(id, email, name, avatarUrl || null, provider || 'google', now);
  return await getUserById(id);
}

export async function getUserById(id) {
  if (!id) return null;
  if (supabaseAdmin) {
    const { data: row } = await supabaseAdmin
      .from('tb_users')
      .select('id, email, name, avatar_url, provider, created_at')
      .eq('id', id)
      .maybeSingle();
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      avatarUrl: row.avatar_url,
      provider: row.provider,
      createdAt: Number(row.created_at),
    };
  }

  const row = db
    .prepare('SELECT id, email, name, avatar_url, provider, created_at FROM users WHERE id = ?')
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    provider: row.provider,
    createdAt: row.created_at,
  };
}

export async function updateUserProfile({ id, name }) {
  if (!id || !name) return null;
  if (supabaseAdmin) {
    const { error } = await supabaseAdmin
      .from('tb_users')
      .update({ name })
      .eq('id', id);
    if (error) throw new Error(error.message);
    return await getUserById(id);
  }

  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  return await getUserById(id);
}

export async function insertRoom({ code, ownerId, title }) {
  const now = Date.now();
  if (supabaseAdmin) {
    const { error } = await supabaseAdmin.from('tb_rooms').insert({
      code,
      owner_id: ownerId || null,
      title: title || 'Untitled Lesson',
      file_version: 0,
      total_pages: 0,
      current_page: 1,
      strokes_json: {},
      canvas_settings_json: DEFAULT_CANVAS_SETTINGS,
      created_at: now,
      updated_at: now,
    });
    if (error) throw new Error(error.message);
    return;
  }

  db.prepare(`
    INSERT INTO rooms (code, owner_id, title, file_version, total_pages, current_page, strokes_json, canvas_settings_json, created_at, updated_at)
    VALUES (?, ?, ?, 0, 0, 1, '{}', ?, ?, ?)
  `).run(
    code,
    ownerId || null,
    title || 'Untitled Lesson',
    JSON.stringify(DEFAULT_CANVAS_SETTINGS),
    now,
    now
  );
}

export async function loadRoomFromDb(code) {
  if (supabaseAdmin) {
    const { data: row } = await supabaseAdmin
      .from('tb_rooms')
      .select('*')
      .eq('code', code)
      .maybeSingle();
    if (!row) return null;

    let fileBuffer = null;
    if (row.storage_path) {
      const { data: fileBlob } = await supabaseAdmin.storage
        .from(BUCKET)
        .download(row.storage_path);
      if (fileBlob) {
        fileBuffer = Buffer.from(await fileBlob.arrayBuffer());
      }
    }

    return {
      code: row.code,
      ownerId: row.owner_id,
      title: row.title || 'Untitled Lesson',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      fileName: row.file_name,
      storagePath: row.storage_path || null,
      hasFile: Boolean(row.storage_path || fileBuffer),
      fileBuffer,
      fileVersion: row.file_version || 0,
      totalPages: row.total_pages || 0,
      currentPage: row.current_page || 1,
      strokesByPage: row.strokes_json || {},
      canvasSettings: { ...DEFAULT_CANVAS_SETTINGS, ...(row.canvas_settings_json || {}) },
      clients: new Map(),
      lastAccessedAt: Date.now(),
    };
  }

  const row = db
    .prepare(`
      SELECT code, owner_id, title, file_name, file_blob, file_version,
             total_pages, current_page, strokes_json, canvas_settings_json, created_at, updated_at
      FROM rooms WHERE code = ?
    `)
    .get(code);
  if (!row) return null;

  let strokesByPage = {};
  try {
    strokesByPage = JSON.parse(row.strokes_json || '{}');
  } catch {
    strokesByPage = {};
  }

  let canvasSettings = { ...DEFAULT_CANVAS_SETTINGS };
  try {
    const parsed = JSON.parse(row.canvas_settings_json || '{}');
    if (parsed && parsed.pattern) {
      canvasSettings = { ...canvasSettings, ...parsed };
    }
  } catch {
    // Use defaults
  }

  const fileBuffer = row.file_blob ? Buffer.from(row.file_blob) : null;
  return {
    code: row.code,
    ownerId: row.owner_id,
    title: row.title || 'Untitled Lesson',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    fileName: row.file_name,
    hasFile: Boolean(fileBuffer),
    fileBuffer,
    fileVersion: row.file_version || 0,
    totalPages: row.total_pages || 0,
    currentPage: row.current_page || 1,
    strokesByPage,
    canvasSettings,
    clients: new Map(),
    lastAccessedAt: Date.now(),
  };
}

export async function loadRoomFileBuffer(code, storagePath) {
  if (supabaseAdmin) {
    const targetPath = storagePath || `rooms/${code}/deck.pdf`;
    const { data: fileBlob } = await supabaseAdmin.storage
      .from(BUCKET)
      .download(targetPath);
    if (!fileBlob) return null;
    return Buffer.from(await fileBlob.arrayBuffer());
  }

  const row = db.prepare('SELECT file_blob FROM rooms WHERE code = ?').get(code);
  return row && row.file_blob ? Buffer.from(row.file_blob) : null;
}

export async function saveRoomMetadataAndStrokes(room) {
  const now = Date.now();
  room.updatedAt = now;

  if (supabaseAdmin) {
    await supabaseAdmin
      .from('tb_rooms')
      .update({
        title: room.title || 'Untitled Lesson',
        total_pages: room.totalPages || 0,
        current_page: room.currentPage || 1,
        strokes_json: room.strokesByPage || {},
        canvas_settings_json: room.canvasSettings || DEFAULT_CANVAS_SETTINGS,
        updated_at: now,
      })
      .eq('code', room.code);
    return;
  }

  db.prepare(`
    UPDATE rooms
    SET title = ?, total_pages = ?, current_page = ?, strokes_json = ?, canvas_settings_json = ?, updated_at = ?
    WHERE code = ?
  `).run(
    room.title || 'Untitled Lesson',
    room.totalPages || 0,
    room.currentPage || 1,
    JSON.stringify(room.strokesByPage || {}),
    JSON.stringify(room.canvasSettings || DEFAULT_CANVAS_SETTINGS),
    now,
    room.code
  );
}

export async function saveRoomFile(room) {
  const now = Date.now();
  room.updatedAt = now;

  if (supabaseAdmin) {
    let storagePath = null;
    if (room.fileBuffer) {
      storagePath = `rooms/${room.code}/deck.pdf`;
      const { error: upErr } = await supabaseAdmin.storage
        .from(BUCKET)
        .upload(storagePath, room.fileBuffer, {
          contentType: 'application/pdf',
          upsert: true,
        });
      if (upErr) throw new Error(upErr.message);
    } else if (room.storagePath) {
      await supabaseAdmin.storage.from(BUCKET).remove([room.storagePath]).catch(() => {});
    }
    room.storagePath = storagePath;

    const { error } = await supabaseAdmin
      .from('tb_rooms')
      .update({
        title: room.title || 'Untitled Lesson',
        file_name: room.fileName,
        storage_path: storagePath,
        file_version: room.fileVersion,
        total_pages: room.totalPages,
        current_page: room.currentPage,
        strokes_json: room.strokesByPage || {},
        updated_at: now,
      })
      .eq('code', room.code);
    if (error) throw new Error(error.message);
    return;
  }

  db.prepare(`
    UPDATE rooms
    SET title = ?, file_name = ?, file_blob = ?, file_version = ?,
        total_pages = ?, current_page = ?, strokes_json = ?, updated_at = ?
    WHERE code = ?
  `).run(
    room.title || 'Untitled Lesson',
    room.fileName,
    room.fileBuffer,
    room.fileVersion,
    room.totalPages,
    room.currentPage,
    JSON.stringify(room.strokesByPage || {}),
    now,
    room.code
  );
}

export async function listRoomsByOwner(ownerId) {
  if (supabaseAdmin) {
    const { data: rows } = await supabaseAdmin
      .from('tb_rooms')
      .select(
        'code, title, file_name, storage_path, file_version, total_pages, current_page, strokes_json, created_at, updated_at'
      )
      .eq('owner_id', ownerId)
      .order('updated_at', { ascending: false });

    return (rows || []).map((row) => {
      let strokeCount = 0;
      for (const list of Object.values(row.strokes_json || {})) {
        if (Array.isArray(list)) strokeCount += list.length;
      }
      return {
        code: row.code,
        title: row.title || 'Untitled Lesson',
        fileName: row.file_name,
        hasFile: Boolean(row.storage_path || row.file_name),
        totalPages: row.total_pages || 0,
        currentPage: row.current_page || 1,
        strokeCount,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      };
    });
  }

  const rows = db
    .prepare(`
      SELECT code, title, file_name, file_version, total_pages, current_page,
             strokes_json, created_at, updated_at
      FROM rooms
      WHERE owner_id = ?
      ORDER BY updated_at DESC
    `)
    .all(ownerId);

  return rows.map((row) => {
    let strokeCount = 0;
    try {
      const parsed = JSON.parse(row.strokes_json || '{}');
      for (const list of Object.values(parsed)) {
        if (Array.isArray(list)) strokeCount += list.length;
      }
    } catch {
      strokeCount = 0;
    }

    return {
      code: row.code,
      title: row.title || 'Untitled Lesson',
      fileName: row.file_name,
      hasFile: Boolean(row.file_version > 0 || row.file_name),
      totalPages: row.total_pages || 0,
      currentPage: row.current_page || 1,
      strokeCount,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export async function deleteRoomByOwner(code, ownerId) {
  if (supabaseAdmin) {
    const { data: existing } = await supabaseAdmin
      .from('tb_rooms')
      .select('storage_path')
      .eq('code', code)
      .eq('owner_id', ownerId)
      .maybeSingle();
    if (!existing) return false;

    if (existing.storage_path) {
      await supabaseAdmin.storage.from(BUCKET).remove([existing.storage_path]).catch(() => {});
    }
    const { error } = await supabaseAdmin
      .from('tb_rooms')
      .delete()
      .eq('code', code)
      .eq('owner_id', ownerId);
    return !error;
  }

  const res = db
    .prepare('DELETE FROM rooms WHERE code = ? AND owner_id = ?')
    .run(code, ownerId);
  return res.changes > 0;
}

export async function updateRoomTitleByOwner(code, ownerId, title) {
  if (supabaseAdmin) {
    const { data, error } = await supabaseAdmin
      .from('tb_rooms')
      .update({ title, updated_at: Date.now() })
      .eq('code', code)
      .eq('owner_id', ownerId)
      .select('code');
    return !error && Boolean(data && data.length > 0);
  }

  const res = db
    .prepare('UPDATE rooms SET title = ?, updated_at = ? WHERE code = ? AND owner_id = ?')
    .run(title, Date.now(), code, ownerId);
  return res.changes > 0;
}

export async function insertLibraryItem({
  id,
  ownerId,
  name,
  kind,
  mimeType,
  sizeBytes,
  totalPages,
  fileBlob,
}) {
  const now = Date.now();
  if (supabaseAdmin) {
    const storagePath = `library/${ownerId}/${id}.pdf`;
    const { error: upErr } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(storagePath, fileBlob, {
        contentType: 'application/pdf',
        upsert: true,
      });
    if (upErr) throw new Error(upErr.message);

    const { error } = await supabaseAdmin.from('tb_library_items').insert({
      id,
      owner_id: ownerId,
      name,
      kind,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      total_pages: totalPages,
      storage_path: storagePath,
      created_at: now,
    });
    if (error) throw new Error(error.message);

    return {
      id,
      ownerId,
      name,
      kind,
      mimeType,
      sizeBytes,
      totalPages,
      createdAt: now,
    };
  }

  db.prepare(`
    INSERT INTO library_items (id, owner_id, name, kind, mime_type, size_bytes, total_pages, file_blob, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, ownerId, name, kind, mimeType, sizeBytes, totalPages, fileBlob, now);
  return {
    id,
    ownerId,
    name,
    kind,
    mimeType,
    sizeBytes,
    totalPages,
    createdAt: now,
  };
}

export async function listLibraryItemsByOwner(ownerId) {
  if (supabaseAdmin) {
    const { data: rows } = await supabaseAdmin
      .from('tb_library_items')
      .select('id, name, kind, mime_type, size_bytes, total_pages, created_at')
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: false });

    return (rows || []).map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      mimeType: r.mime_type,
      sizeBytes: r.size_bytes,
      totalPages: r.total_pages,
      createdAt: Number(r.created_at),
    }));
  }

  const rows = db
    .prepare(`
      SELECT id, name, kind, mime_type, size_bytes, total_pages, created_at
      FROM library_items
      WHERE owner_id = ?
      ORDER BY created_at DESC
    `)
    .all(ownerId);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    totalPages: r.total_pages,
    createdAt: r.created_at,
  }));
}

export async function getLibraryItemById(id) {
  if (supabaseAdmin) {
    const { data: row } = await supabaseAdmin
      .from('tb_library_items')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (!row) return null;

    let fileBlob = null;
    if (row.storage_path) {
      const { data: downloaded } = await supabaseAdmin.storage
        .from(BUCKET)
        .download(row.storage_path);
      if (downloaded) {
        fileBlob = Buffer.from(await downloaded.arrayBuffer());
      }
    }
    return {
      ...row,
      file_blob: fileBlob,
    };
  }

  return db
    .prepare(`
      SELECT id, owner_id, name, kind, mime_type, size_bytes, total_pages, file_blob, created_at
      FROM library_items WHERE id = ?
    `)
    .get(id);
}

export async function deleteLibraryItemByOwner(id, ownerId) {
  if (supabaseAdmin) {
    const { data: existing } = await supabaseAdmin
      .from('tb_library_items')
      .select('storage_path')
      .eq('id', id)
      .eq('owner_id', ownerId)
      .maybeSingle();
    if (!existing) return false;

    if (existing.storage_path) {
      await supabaseAdmin.storage.from(BUCKET).remove([existing.storage_path]).catch(() => {});
    }
    const { error } = await supabaseAdmin
      .from('tb_library_items')
      .delete()
      .eq('id', id)
      .eq('owner_id', ownerId);
    return !error;
  }

  const res = db
    .prepare('DELETE FROM library_items WHERE id = ? AND owner_id = ?')
    .run(id, ownerId);
  return res.changes > 0;
}
