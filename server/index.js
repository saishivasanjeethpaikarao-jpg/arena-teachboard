import express from 'express';
import compression from 'compression';
import http from 'http';
import { Server } from 'socket.io';
import multer from 'multer';
import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { PDFDocument, rgb } from 'pdf-lib';
import { convertPptxToPdf } from './pptxToPdf.js';
import {
  deleteLibraryItemByOwner,
  deleteRoomByOwner,
  getLibraryItemById,
  insertLibraryItem,
  insertRoom,
  listLibraryItemsByOwner,
  listRoomsByOwner,
  loadRoomFileBuffer,
  loadRoomFromDb,
  saveRoomFile,
  saveRoomMetadataAndStrokes,
  updateRoomTitleByOwner,
} from './db.js';
import { attachUser, registerAuthRoutes } from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  maxHttpBufferSize: 1e6,
  pingTimeout: 25000,
  pingInterval: 15000,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 0, fieldSize: 1024 },
});

const PORT = process.env.PORT || 3000;
const LIBRARY_QUOTA_BYTES =
  Math.max(50, Number(process.env.LIBRARY_QUOTA_MB) || 500) * 1024 * 1024;
const MAX_CACHED_FILE_BYTES = 250 * 1024 * 1024;
const ROOM_IDLE_EVICT_MS = 15 * 60 * 1000;
const MAX_CONCURRENT_HEAVY_OPS = 4;

// Async route wrapper so transient DB/storage errors never crash Node
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// Lightweight sliding-window API rate limiter (protects server under 1000+ bursts)
const rateBuckets = new Map();
function createRateLimiter({ windowMs, maxRequests, keyPrefix, message, keyFn }) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${keyFn ? keyFn(req, ip) : ip}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.windowStart > windowMs) {
      if (rateBuckets.size > 10000) {
        for (const [k, v] of rateBuckets) {
          if (now - v.windowStart > windowMs) rateBuckets.delete(k);
          if (rateBuckets.size <= 5000) break;
        }
      }
      bucket = { windowStart: now, count: 1 };
      rateBuckets.set(key, bucket);
      return next();
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return res.status(429).json({
        error: message || 'Too many requests. Please wait a few seconds and try again.',
        code: 'RATE_LIMITED',
      });
    }
    return next();
  };
}

const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 400,
  keyPrefix: 'api',
  message: 'Too many requests right now. Please pause for a moment and retry.',
});

// Semaphore to prevent concurrent heavy PDF/PPTX conversions from causing OOM
let activeHeavyOps = 0;
function acquireHeavySlot(res) {
  if (activeHeavyOps >= MAX_CONCURRENT_HEAVY_OPS) {
    res.status(503).json({
      error: 'Server is busy processing other decks. Please retry in a few seconds.',
      code: 'SERVER_BUSY',
    });
    return false;
  }
  activeHeavyOps += 1;
  return true;
}

// In-memory active room cache backed by Supabase / SQLite persistence
const rooms = new Map();
const pendingSaveTimers = new Map();
const inFlightRoomLoads = new Map();
const inFlightFileLoads = new Map();

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function scheduleRoomSave(room) {
  room.lastAccessedAt = Date.now();
  const existing = pendingSaveTimers.get(room.code);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    pendingSaveTimers.delete(room.code);
    saveRoomMetadataAndStrokes(room).catch((err) =>
      console.error('Background room save error:', err)
    );
  }, 800);
  pendingSaveTimers.set(room.code, timer);
}

async function getRoom(rawCode) {
  const code = String(rawCode || '').toUpperCase();
  if (!code) return null;
  if (rooms.has(code)) {
    const cached = rooms.get(code);
    cached.lastAccessedAt = Date.now();
    return cached;
  }

  if (inFlightRoomLoads.has(code)) {
    return inFlightRoomLoads.get(code);
  }

  const loadPromise = loadRoomFromDb(code)
    .then((fromDb) => {
      if (fromDb) {
        fromDb.lastAccessedAt = Date.now();
        rooms.set(code, fromDb);
        enforceMemoryBudget();
      }
      return fromDb;
    })
    .finally(() => {
      inFlightRoomLoads.delete(code);
    });

  inFlightRoomLoads.set(code, loadPromise);
  return loadPromise;
}

async function ensureRoomFileBuffer(room) {
  if (!room) return null;
  room.lastAccessedAt = Date.now();
  if (room.fileBuffer) return room.fileBuffer;
  if (!room.hasFile) return null;

  if (inFlightFileLoads.has(room.code)) {
    return inFlightFileLoads.get(room.code);
  }

  const promise = loadRoomFileBuffer(room.code, room.storagePath)
    .then((buf) => {
      if (buf) {
        room.fileBuffer = buf;
        room.hasFile = true;
        enforceMemoryBudget();
      }
      return buf;
    })
    .finally(() => {
      inFlightFileLoads.delete(room.code);
    });

  inFlightFileLoads.set(room.code, promise);
  return promise;
}

function enforceMemoryBudget() {
  let cachedBytes = 0;
  for (const r of rooms.values()) {
    if (r.fileBuffer) cachedBytes += r.fileBuffer.length;
  }
  if (cachedBytes <= MAX_CACHED_FILE_BYTES) return;

  // Prefer evicting fileBuffers from rooms with 0 connected clients oldest-first
  const sorted = [...rooms.values()].sort((a, b) => {
    const aActive = a.clients?.size ? 1 : 0;
    const bActive = b.clients?.size ? 1 : 0;
    if (aActive !== bActive) return aActive - bActive;
    return (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0);
  });

  for (const r of sorted) {
    if (cachedBytes <= MAX_CACHED_FILE_BYTES * 0.75) break;
    if (r.fileBuffer && !pendingSaveTimers.has(r.code)) {
      cachedBytes -= r.fileBuffer.length;
      r.fileBuffer = null;
    }
  }
}

// Sweep idle disconnected rooms periodically so RAM stays bounded over weeks
setInterval(() => {
  const cutoff = Date.now() - ROOM_IDLE_EVICT_MS;
  for (const [code, room] of rooms) {
    if ((room.clients?.size || 0) === 0 && (room.lastAccessedAt || 0) < cutoff) {
      if (!pendingSaveTimers.has(code)) {
        rooms.delete(code);
      }
    }
  }
  enforceMemoryBudget();
}, 60 * 1000).unref();

async function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  }
  return (await getRoom(code)) ? generateRoomCode() : code;
}

function getLanIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function getPresence(room) {
  let laptops = 0;
  let phones = 0;
  for (const role of room.clients.values()) {
    if (role === 'laptop') laptops++;
    else if (role === 'phone') phones++;
  }
  return { laptops, phones };
}

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  return next();
}
function serializeRoom(room) {
  return {
    code: room.code,
    title: room.title || 'Untitled Lesson',
    ownerId: room.ownerId || null,
    fileName: room.fileName,
    hasFile: Boolean(room.hasFile || room.fileBuffer),
    fileVersion: room.fileVersion,
    totalPages: room.totalPages,
    currentPage: room.currentPage,
    strokesByPage: room.strokesByPage,
    redoCountByPage: Object.fromEntries(
      Object.entries(room.redoByPage || {}).map(([k, v]) => [k, v.length])
    ),
    canvasSettings: room.canvasSettings,
    viewport: room.viewport || { zoom: 1, panX: 0, panY: 0 },
    presence: getPresence(room),
    present: Boolean(room.present),
    recordingState: room.recordingState || { status: 'idle', seconds: 0 },
    updatedAt: room.updatedAt,
  };
}

app.use(
  compression({
    filter: (req, res) => {
      if (req.path.endsWith('/file')) return false;
      return compression.filter(req, res);
    },
  })
);
app.use(express.json({ limit: '2mb' }));
app.use('/api', apiRateLimiter);
app.use(attachUser);
registerAuthRoutes(app);

// Privacy-friendly built-in analytics (in-memory counters, zero PII)
const analyticsCounters = {
  page_view: 0,
  room_created: 0,
  file_uploaded: 0,
  pdf_exported: 0,
  phone_joined: 0,
  byPath: {},
};

app.post('/api/analytics/event', (req, res) => {
  const event = String(req.body?.event || '');
  const reqPath = String(req.body?.path || '/').slice(0, 64);
  if (['page_view','room_created','file_uploaded','pdf_exported','phone_joined'].includes(event)) {
    analyticsCounters[event] += 1;
  }
  if (event === 'page_view') {
    if (
      Object.prototype.hasOwnProperty.call(analyticsCounters.byPath, reqPath) ||
      Object.keys(analyticsCounters.byPath).length < 250
    ) {
      analyticsCounters.byPath[reqPath] = (analyticsCounters.byPath[reqPath] || 0) + 1;
    }
  }
  res.status(204).end();
});

app.get('/api/analytics/summary', (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  res.json({
    ...analyticsCounters,
    activeRooms: rooms.size,
  });
});

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, version: '2.18.0', activeRooms: rooms.size });
});

// Optional AI lecture plan. The API key lives ONLY in server env
// (TEACHBOARD_AI_API_KEY, OpenAI-compatible TEACHBOARD_AI_BASE_URL +
// TEACHBOARD_AI_MODEL). When unset, returns 501 and the client falls
// back to its honestly-labelled slide-text auto plan. Never expose the
// key to the browser.
const lecturePlanLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyPrefix: 'lecture-plan',
  message: 'Lecture plan is being generated too often. Please wait a minute.',
  // Per signed-in user (attachUser runs before this route), IP fallback.
  keyFn: (req, ip) => (req.user?.id ? `user:${req.user.id}` : `ip:${ip}`),
});
const lecturePlanCache = new Map(); // slide-hash -> {points, at}
app.post('/api/lecture-plan', lecturePlanLimiter, asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const apiKey = process.env.TEACHBOARD_AI_API_KEY;
  if (!apiKey) {
    return res.status(501).json({ error: 'AI lecture plan is not configured on the server', code: 'AI_NOT_CONFIGURED' });
  }
  const slides = Array.isArray(req.body?.slides) ? req.body.slides.slice(0, 120) : [];
  if (slides.length === 0) {
    return res.status(400).json({ error: 'No slide text supplied' });
  }
  const slideText = slides
    .map((s) => `Slide ${Number(s?.page) || '?'}:\n${String(s?.text || '').slice(0, 900)}`)
    .join('\n\n')
    .slice(0, 60000);
  const baseUrl = (process.env.TEACHBOARD_AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.TEACHBOARD_AI_MODEL || 'gpt-4o-mini';
  const { createHash } = await import('node:crypto');
  const cacheKey = createHash('sha256').update(model + slideText).digest('hex');
  const cached = lecturePlanCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 24 * 3600 * 1000) {
    return res.json({ points: cached.points, source: 'ai', cached: true });
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const aiRes = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: Math.min(16000, Math.max(800, slides.length * 450)),
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              `You write a PRO teacher lecture script. Return JSON only: {"points":["..."]}. Exactly ${slides.length} points, one per slide in order. Each point is a multi-line word-by-word speakable script in simple Hindi (Roman or Devanagari matching slide) mixed with slide terms, structure: hook question, [Rukiye] pause cue, short kahani covering EVERY fact on that slide only, memory hook one line, exam trap only from slide numbers/names, student doubt check question, recap, transition to next slide. Mark 2-3 emphasis words per slide with **word**. Question slides: question, all four options, correct answer ONLY if slide gives it else say answer not given in PPT never guess, explanation for all four options only from slide facts. NEVER invent facts, examples, dates or names not in slide text. Each point under 1800 characters.`,
          },
          { role: 'user', content: slideText },
        ],
      }),
    });
    if (!aiRes.ok) {
      return res.status(502).json({ error: 'AI lecture plan provider failed' });
    }
    const data = await aiRes.json();
    const content = data?.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(content);
    const points = Array.isArray(parsed.points)
      ? parsed.points.map((p) => String(p).trim().slice(0, 2500))
      : [];
    // One cue per slide is the contract; a wrong count or empty cue
    // would desync the cue from the slide, so reject and let the
    // client fall back to its slide-text plan.
    if (points.length !== slides.length || points.some((point) => !point)) {
      return res.status(502).json({ error: 'AI lecture plan did not match the slide count' });
    }
    lecturePlanCache.set(cacheKey, { points, at: Date.now() });
    return res.json({ points, source: 'ai' });
  } catch {
    return res.status(502).json({ error: 'AI lecture plan could not be generated' });
  } finally {
    clearTimeout(timeout);
  }
}));

// Network info for local Wi-Fi QR codes
app.get('/api/network-info', (_req, res) => {
  res.json({
    lanIps: getLanIps(),
    port: Number(PORT),
  });
});

// Helper to convert PNG/JPG image buffer to a 1-page 16:9 PDF
async function convertImageToPdf(imgBuffer, ext) {
  const pdfDoc = await PDFDocument.create();
  const img =
    ext === '.png' ? await pdfDoc.embedPng(imgBuffer) : await pdfDoc.embedJpg(imgBuffer);
  const page = pdfDoc.addPage([Math.max(img.width, 640), Math.max(img.height, 360)]);
  const { width, height } = page.getSize();
  const scale = Math.min(width / img.width, height / img.height);
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  page.drawImage(img, {
    x: (width - drawW) / 2,
    y: (height - drawH) / 2,
    width: drawW,
    height: drawH,
  });
  return Buffer.from(await pdfDoc.save());
}

// List saved rooms for signed-in teacher
app.get('/api/my-rooms', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in to view your saved rooms.' });
  }
  const list = await listRoomsByOwner(req.user.id);
  res.json({ rooms: list });
}));

// Library endpoints
app.get('/api/library', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in to view your Library.' });
  }
  const items = await listLibraryItemsByOwner(req.user.id);
  const totalBytes = items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
  res.json({ items, totalBytes, quotaBytes: LIBRARY_QUOTA_BYTES });
}));

app.post('/api/library/upload', requireUser, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in to upload files to your Library.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const ext = path.extname(req.file.originalname).toLowerCase();
  const isPdf = ext === '.pdf' || req.file.mimetype === 'application/pdf';
  const isPptx = ext === '.pptx';
  const isImage = ext === '.png' || ext === '.jpg' || ext === '.jpeg';

  if (ext === '.ppt') {
    return res.status(400).json({
      error: 'Legacy .ppt files are not supported. Save as .pptx or export as PDF first.',
    });
  }
  if (!isPdf && !isPptx && !isImage) {
    return res.status(400).json({
      error: 'Supported Library formats: PDF (.pdf), PowerPoint (.pptx), and Images (.png, .jpg).',
    });
  }

  if (!acquireHeavySlot(res)) return;
  let pdfBuffer = req.file.buffer;
  let totalPages = 1;
  let kind = 'pdf';

  try {
    if (isPptx) {
      kind = 'pptx';
      pdfBuffer = await convertPptxToPdf(req.file.buffer);
    } else if (isImage) {
      kind = 'image';
      pdfBuffer = await convertImageToPdf(req.file.buffer, ext);
    }
    const parsed = await PDFDocument.load(pdfBuffer);
    totalPages = parsed.getPageCount();
    if (totalPages < 1 || totalPages > 500) throw new Error('PDF must have 1-500 pages');
  } catch (err) {
    return res.status(400).json({
      error: `Could not process this file (${err.message || 'invalid file'}).`,
    });
  } finally {
    activeHeavyOps = Math.max(0, activeHeavyOps - 1);
  }

  // Enforce Library quota cleanly
  const existingItems = await listLibraryItemsByOwner(req.user.id);
  const currentBytes = existingItems.reduce((sum, it) => sum + (it.sizeBytes || 0), 0);
  if (currentBytes + pdfBuffer.length > LIBRARY_QUOTA_BYTES) {
    const quotaMb = Math.round(LIBRARY_QUOTA_BYTES / (1024 * 1024));
    return res.status(413).json({
      error: `Library storage limit reached (${quotaMb} MB max). Delete old files to free up space.`,
      code: 'QUOTA_EXCEEDED',
    });
  }

  const item = await insertLibraryItem({
    id: crypto.randomUUID(),
    ownerId: req.user.id,
    name: req.file.originalname,
    kind,
    mimeType: 'application/pdf',
    sizeBytes: pdfBuffer.length,
    totalPages,
    fileBlob: pdfBuffer,
  });

  res.status(201).json({ item, quotaBytes: LIBRARY_QUOTA_BYTES });
}));

app.get('/api/library/:id/file', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const item = await getLibraryItemById(req.params.id);
  if (!item || !item.file_blob || item.owner_id !== req.user.id) {
    return res.status(404).json({ error: 'Library file not found' });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(item.name)}"`);
  res.send(Buffer.from(item.file_blob));
}));

app.delete('/api/library/:id', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const ok = await deleteLibraryItemByOwner(req.params.id, req.user.id);
  if (!ok) {
    return res.status(404).json({ error: 'Library item not found' });
  }
  res.json({ ok: true });
}));

// Create a new room (mandatory teacher login)
app.post('/api/rooms', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Please sign in with Google to create a teaching room.' });
  }
  const code = await generateRoomCode();
  let title =
    typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, 80)
      : 'Untitled Lesson';
  const ownerId = req.user.id;
  const libraryItemId = req.body?.libraryItemId;

  let libItem = null;
  if (libraryItemId && req.user) {
    const candidate = await getLibraryItemById(libraryItemId);
    if (candidate && candidate.owner_id === req.user.id) {
      libItem = candidate;
      if (title === 'Untitled Lesson') {
        title = candidate.name.replace(/\.(pdf|pptx|png|jpe?g)$/i, '');
      }
    }
  }

  await insertRoom({ code, ownerId, title });
  const room = await getRoom(code);

  // Apply optional teacher default canvas preferences if provided
  const prefs = req.body?.canvasSettings;
  if (prefs && typeof prefs === 'object') {
    const validPatterns = ['plain', 'grid', 'dots', 'ruled', 'graph', 'blackboard'];
    room.canvasSettings = {
      ...room.canvasSettings,
      ...(validPatterns.includes(prefs.pattern) ? { pattern: prefs.pattern } : {}),
      ...(prefs.layoutMode === 'single' || prefs.layoutMode === 'continuous'
        ? { layoutMode: prefs.layoutMode }
        : {}),
    };
    await saveRoomMetadataAndStrokes(room);
  }

  if (libItem && libItem.file_blob) {
    room.fileName = libItem.name;
    room.fileBuffer = Buffer.from(libItem.file_blob);
    room.hasFile = true;
    room.fileVersion = 1;
    room.totalPages = libItem.total_pages || 1;
    room.currentPage = 1;
    await saveRoomFile(room);
    enforceMemoryBudget();
  }

  res.status(201).json(serializeRoom(room));
}));

// Load a Library file into an existing room
app.post('/api/rooms/:code/use-library/:id', asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  if (room.ownerId && room.ownerId !== req.user.id) {
    return res.status(403).json({ error: 'Only the room owner can do this.' });
  }
  const libItem = await getLibraryItemById(req.params.id);
  if (!libItem || libItem.owner_id !== req.user.id || !libItem.file_blob) {
    return res.status(404).json({ error: 'Library file not found' });
  }

  room.fileName = libItem.name;
  if (!room.title || room.title === 'Untitled Lesson') {
    room.title = libItem.name.replace(/\.(pdf|pptx|png|jpe?g)$/i, '');
  }
  room.fileBuffer = Buffer.from(libItem.file_blob);
  room.hasFile = true;
  room.fileVersion += 1;
  room.currentPage = 1;
  room.totalPages = libItem.total_pages || 1;
  room.strokesByPage = {};
  room.redoByPage = {};

  await saveRoomFile(room);
  enforceMemoryBudget();
  const state = serializeRoom(room);
  io.to(room.code).emit('file-updated', state);
  res.json(state);
}));

// Get room metadata
app.get('/api/rooms/:code', asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  res.json(serializeRoom(room));
}));

// Rename a saved room
app.patch('/api/rooms/:code', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const code = req.params.code.toUpperCase();
  const title = String(req.body?.title || '').trim();
  if (!title) {
    return res.status(400).json({ error: 'Title is required' });
  }
  const ok = await updateRoomTitleByOwner(code, req.user.id, title);
  if (!ok) {
    return res.status(404).json({ error: 'Room not found or not owned by you' });
  }
  const room = await getRoom(code);
  if (room) {
    room.title = title;
    io.to(code).emit('room-state', serializeRoom(room));
  }
  res.json({ ok: true, title });
}));

// Delete a saved room
app.delete('/api/rooms/:code', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const code = req.params.code.toUpperCase();
  const pending = pendingSaveTimers.get(code);
  if (pending) {
    clearTimeout(pending);
    pendingSaveTimers.delete(code);
  }
  const ok = await deleteRoomByOwner(code, req.user.id);
  if (!ok) {
    return res.status(404).json({ error: 'Room not found or not owned by you' });
  }
  rooms.delete(code);
  res.json({ ok: true });
}));

// Upload a PDF or PPTX file to a room (requires signed-in teacher)
app.post('/api/rooms/:code/upload', requireUser, upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in with Google to upload files.' });
  }
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  if (room.ownerId && room.ownerId !== req.user.id) {
    return res.status(403).json({ error: 'Only the room owner can do this.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const ext = path.extname(req.file.originalname).toLowerCase();
  const isPdf = ext === '.pdf' || req.file.mimetype === 'application/pdf';
  const isPptx =
    ext === '.pptx' ||
    req.file.mimetype ===
      'application/vnd.openxmlformats-officedocument.presentationml.presentation';

  if (ext === '.ppt') {
    return res.status(400).json({
      error:
        'Legacy .ppt files are not supported directly. Please save as .pptx or export as PDF first.',
    });
  }

  if (!isPdf && !isPptx) {
    return res.status(400).json({
      error: 'Unsupported file type. Please upload a PDF (.pdf) or PowerPoint (.pptx) file.',
    });
  }

  if (!acquireHeavySlot(res)) return;
  let pdfBuffer = req.file.buffer;
  let totalPages = 0;

  try {
    if (isPptx) {
      try {
        pdfBuffer = await convertPptxToPdf(req.file.buffer);
      } catch (err) {
        return res.status(400).json({
          error: `Could not read this PPTX file (${err.message}). Try exporting it as a PDF first.`,
        });
      }
    }

    try {
      const parsed = await PDFDocument.load(pdfBuffer);
      totalPages = parsed.getPageCount();
      if (totalPages < 1 || totalPages > 500) return res.status(400).json({ error: 'PDF must have 1-500 pages.' });
    } catch {
      return res.status(400).json({ error: 'Invalid or corrupted PDF file.' });
    }
  } finally {
    activeHeavyOps = Math.max(0, activeHeavyOps - 1);
  }

  room.fileName = req.file.originalname;
  if (!room.title || room.title === 'Untitled Lesson') {
    room.title = req.file.originalname.replace(/\.(pdf|pptx)$/i, '');
  }
  room.fileBuffer = pdfBuffer;
  room.hasFile = true;
  room.fileVersion += 1;
  room.currentPage = 1;
  room.totalPages = totalPages;
  room.strokesByPage = {};
  room.redoByPage = {};

  await saveRoomFile(room);
  enforceMemoryBudget();

  // Auto-save uploaded file to signed-in teacher's Library if within quota
  if (req.user) {
    try {
      const existingItems = await listLibraryItemsByOwner(req.user.id);
      const currentBytes = existingItems.reduce((sum, it) => sum + (it.sizeBytes || 0), 0);
      if (currentBytes + pdfBuffer.length <= LIBRARY_QUOTA_BYTES) {
        await insertLibraryItem({
          id: crypto.randomUUID(),
          ownerId: req.user.id,
          name: req.file.originalname,
          kind: isPptx ? 'pptx' : 'pdf',
          mimeType: 'application/pdf',
          sizeBytes: pdfBuffer.length,
          totalPages,
          fileBlob: pdfBuffer,
        });
      }
    } catch {
      // Non-fatal if library auto-save fails
    }
  }

  const state = serializeRoom(room);
  io.to(room.code).emit('file-updated', state);
  res.json(state);
}));

// Add a blank whiteboard slide to the room (works from both laptop and connected phone)
app.post('/api/rooms/:code/blank-page', asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  try {
    const existingBuf = await ensureRoomFileBuffer(room);
    if (room.hasFile && !existingBuf) {
      return res.status(503).json({ error: 'Deck temporarily unavailable, please retry.' });
    }
    if ((room.totalPages || 0) >= 500) {
      return res.status(400).json({ error: 'Slide limit reached (500).' });
    }
    const pdfDoc = existingBuf
      ? await PDFDocument.load(existingBuf)
      : await PDFDocument.create();

    const page = pdfDoc.addPage([960, 540]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: 960,
      height: 540,
      color: rgb(1, 1, 1),
    });

    const outBytes = await pdfDoc.save();
    room.fileBuffer = Buffer.from(outBytes);
    room.hasFile = true;
    if (!room.fileName) {
      room.fileName = 'whiteboard-notes.pdf';
    }
    room.fileVersion += 1;
    room.totalPages = pdfDoc.getPageCount();
    room.currentPage = room.totalPages;

    await saveRoomFile(room);
    enforceMemoryBudget();

    const state = serializeRoom(room);
    io.to(room.code).emit('file-updated', state);
    res.json(state);
  } catch (err) {
    console.error('Blank page error:', err);
    res.status(500).json({ error: 'Failed to add blank slide.' });
  }
}));

// Delete a specific slide/page from a room (PDF, PPTX, or blank slide)
app.delete('/api/rooms/:code/pages/:pageNumber', asyncHandler(async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in with Google to delete slides.' });
  }
  const room = await getRoom(req.params.code);
  if (room?.ownerId && room.ownerId !== req.user.id) {
    return res.status(403).json({ error: 'Only the room owner can do this.' });
  }
  const existingBuf = await ensureRoomFileBuffer(room);
  if (!room || !existingBuf) {
    return res.status(404).json({ error: 'Room or file not found' });
  }

  const targetPage = Number(req.params.pageNumber);
  if (!Number.isInteger(targetPage) || targetPage < 1) {
    return res.status(400).json({ error: 'Invalid page number' });
  }

  try {
    const pdfDoc = await PDFDocument.load(existingBuf);
    const pageCount = pdfDoc.getPageCount();
    if (targetPage > pageCount) {
      return res.status(400).json({ error: 'Page number out of range' });
    }

    if (pageCount === 1) {
      room.fileBuffer = null;
      room.hasFile = false;
      room.fileName = null;
      room.fileVersion += 1;
      room.totalPages = 0;
      room.currentPage = 1;
      room.strokesByPage = {};
      room.redoByPage = {};
    } else {
      pdfDoc.removePage(targetPage - 1);
      const outBytes = await pdfDoc.save();
      room.fileBuffer = Buffer.from(outBytes);
      room.hasFile = true;
      room.fileVersion += 1;
      room.totalPages = pdfDoc.getPageCount();
      room.currentPage = Math.min(room.currentPage, room.totalPages);

      const nextStrokes = {};
      for (const [key, list] of Object.entries(room.strokesByPage || {})) {
        const num = Number(key);
        if (num < targetPage) {
          nextStrokes[String(num)] = list;
        } else if (num > targetPage) {
          nextStrokes[String(num - 1)] = list;
        }
      }
      room.strokesByPage = nextStrokes;
      const nextRedo = {};
      for (const [key, list] of Object.entries(room.redoByPage || {})) {
        const num = Number(key);
        if (num < targetPage) nextRedo[String(num)] = list;
        else if (num > targetPage) nextRedo[String(num - 1)] = list;
      }
      room.redoByPage = nextRedo;
    }

    await saveRoomFile(room);
    enforceMemoryBudget();
    const state = serializeRoom(room);
    io.to(room.code).emit('file-updated', state);
    res.json(state);
  } catch (err) {
    console.error('Delete page error:', err);
    res.status(500).json({ error: 'Failed to delete slide.' });
  }
}));

// Change current slide via HTTP (guarantees slide sync even during socket reconnects)
app.post('/api/rooms/:code/page', asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  const nextPage = Math.max(1, Number(req.body?.page) || 1);
  room.currentPage = room.totalPages > 0 ? Math.min(nextPage, room.totalPages) : nextPage;
  scheduleRoomSave(room);
  io.to(room.code).emit('page-changed', { page: room.currentPage });
  res.json({ page: room.currentPage });
}));

// Serve the uploaded PDF for a room (supports Range requests for fast multi-page streaming)
app.get('/api/rooms/:code/file', asyncHandler(async (req, res) => {
  const room = await getRoom(req.params.code);
  const buf = await ensureRoomFileBuffer(room);
  if (!room || !buf) {
    return res.status(404).json({ error: 'File not found' });
  }
  const total = buf.length;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Cache-Control',
    'private, max-age=3600'
  );

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = parseInt(match[1], 10);
      const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
      if (start >= 0 && start < total && end >= start) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', end - start + 1);
        return res.send(buf.subarray(start, end + 1));
      }
    }
  }

  res.setHeader('Content-Length', total);
  res.send(buf);
}));

// Socket.IO real-time sync
function validPage(room, page) {
  const n = Number(page);
  if (!Number.isInteger(n) || n < 1 || n > Math.max(1, room.totalPages || 1)) return null;
  return n;
}
function validStroke(stroke) {
  if (!stroke || typeof stroke !== 'object') return null;
  const id = String(stroke.id || '').slice(0, 64);
  if (!id || !['pen','highlighter','eraser'].includes(stroke.tool)) return null;
  if (!Array.isArray(stroke.points) || stroke.points.length === 0 || stroke.points.length > 5000) return null;
  const points = [];
  for (const pt of stroke.points) {
    const x = Number(pt?.x); const y = Number(pt?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.5 || x > 1.5 || y < -0.5 || y > 1.5) return null;
    points.push({ x, y });
  }
  return {
    id,
    tool: stroke.tool,
    color: /^#[0-9a-fA-F]{3,8}$/.test(String(stroke.color || '')) ? stroke.color : '#111111',
    size: Math.max(0.0005, Math.min(0.2, Number(stroke.size) || 0.004)),
    ...(stroke.opacity !== undefined ? { opacity: Math.max(0.05, Math.min(1, Number(stroke.opacity) || 1)) } : {}),
    points,
  };
}
io.on('connection', (socket) => {
  let joinedCode = null;
  const joinedRoom = async (code) => {
    if (!joinedCode || String(code || '').toUpperCase() !== joinedCode) return null;
    return getRoom(joinedCode);
  };

  socket.on('join-room', async (payload) => {
    try {
    const { code, role } = payload || {};
    const room = await getRoom(code);
    if (!room) {
      socket.emit('room-error', { message: 'Room not found. Check the room code and try again.' });
      return;
    }
    if (joinedCode && joinedCode !== room.code && rooms.has(joinedCode)) {
      const prev = rooms.get(joinedCode);
      prev.clients.delete(socket.id);
      socket.leave(joinedCode);
      io.to(joinedCode).emit('presence-update', getPresence(prev));
    }
    joinedCode = room.code;
    socket.data.role = role === 'phone' ? 'phone' : 'laptop';
    socket.join(room.code);
    room.clients.set(socket.id, socket.data.role);
    socket.emit('room-state', serializeRoom(room));
    if (room.recordingState) socket.emit('recording-state', { state: room.recordingState });
    if (room.present) socket.emit('present-toggled', { present: true });
    io.to(room.code).emit('presence-update', getPresence(room));
    } catch (err) { console.error('join-room error', err); }
  });

  socket.on('set-total-pages', async ({ code, totalPages }) => {
    const room = await joinedRoom(code);
    if (!room) return;
    if (typeof totalPages === 'number' && totalPages > 0 && totalPages <= 500 && room.totalPages !== totalPages) {
      room.totalPages = totalPages;
      scheduleRoomSave(room);
      io.to(room.code).emit('pages-updated', { totalPages });
    }
  });

  socket.on('change-page', async ({ code, page: rawPage }) => {
    let page = rawPage;
    const room = await joinedRoom(code);
    if (!room) return;
    const nextPage = Math.max(1, Number(page) || 1);
    room.currentPage = room.totalPages > 0 ? Math.min(nextPage, room.totalPages) : nextPage;
    scheduleRoomSave(room);
    io.to(room.code).emit('page-changed', { page: room.currentPage });
  });

  socket.on('stroke-start', async (payload) => {
    let { code, page } = payload || {};
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    const stroke = validStroke(payload?.stroke);
    if (!room || !p || !stroke) return;
    socket.to(room.code).emit('stroke-start', { page: p, stroke });
  });

  socket.on('stroke-points', async (payload) => {
    const { code, page, strokeId, points } = payload || {};
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    if (!room || !p || !strokeId || !Array.isArray(points) || points.length > 500) return;
    const clean = points.filter((pt) => Number.isFinite(Number(pt?.x)) && Number.isFinite(Number(pt?.y))).map((pt) => ({ x: Number(pt.x), y: Number(pt.y) }));
    socket.to(room.code).emit('stroke-points', { page: p, strokeId: String(strokeId).slice(0,64), points: clean });
  });

  socket.on('stroke-end', async (payload) => {
    let { code, page } = payload || {};
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    const stroke = validStroke(payload?.stroke);
    if (!room || !p || !stroke) return;
    page = p;
    const pageKey = String(page);
    if (!room.strokesByPage[pageKey]) {
      room.strokesByPage[pageKey] = [];
    }
    if (room.strokesByPage[pageKey].length < 5000 && !room.strokesByPage[pageKey].some((s) => s.id === stroke.id)) {
      room.strokesByPage[pageKey].push(stroke);
      if (room.redoByPage && room.redoByPage[pageKey]) {
        room.redoByPage[pageKey] = [];
      }
      scheduleRoomSave(room);
    }
    socket.to(room.code).emit('stroke-end', { page, stroke });
  });

  socket.on('stroke-cancel', async ({ code, strokeId }) => {
    const room = await joinedRoom(code);
    if (!room || !strokeId) return;
    socket.to(room.code).emit('stroke-cancel', { strokeId });
  });

  socket.on('toggle-present', async ({ code, present }) => {
    const room = await joinedRoom(code);
    if (!room) return;
    room.present = Boolean(present);
    io.to(room.code).emit('present-toggled', { present: room.present });
  });

  socket.on('recording-state', async ({ code, state }) => {
    const room = await joinedRoom(code);
    if (!room || socket.data.role !== 'laptop' || !state || !['idle', 'recording', 'paused'].includes(state.status)) return;
    room.recordingState = { status: state.status, seconds: Math.max(0, Math.floor(Number(state.seconds) || 0)) };
    socket.to(room.code).emit('recording-state', { state: room.recordingState });
  });

  socket.on('recording-command', async ({ code, action, id }) => {
    const room = await joinedRoom(code);
    if (!room || socket.data.role !== 'phone' || !['pause', 'resume'].includes(action)) return;
    socket.to(room.code).emit('recording-command', { action, id: Number(id) || Date.now() });
  });

  socket.on('laser-move', async ({ code, page, point }) => {
    const room = await joinedRoom(code);
    if (!room) return;
    socket.to(room.code).emit('laser-move', { page, point });
  });

  socket.on('laser-end', async ({ code }) => {
    const room = await joinedRoom(code);
    if (!room) return;
    socket.to(room.code).emit('laser-end');
  });

  socket.on('update-canvas-settings', async ({ code, canvasSettings }) => {
    const room = await joinedRoom(code);
    if (!room || !canvasSettings) return;
    const clean = {};
    if (['plain','grid','dots','ruled','graph','blackboard'].includes(canvasSettings.pattern)) clean.pattern = canvasSettings.pattern;
    if (Number.isFinite(Number(canvasSettings.spacing))) clean.spacing = Math.max(8, Math.min(128, Number(canvasSettings.spacing)));
    if (typeof canvasSettings.boardColor === 'string' && canvasSettings.boardColor.length <= 32) clean.boardColor = canvasSettings.boardColor;
    if (Number.isFinite(Number(canvasSettings.docScale))) clean.docScale = Math.max(0.5, Math.min(1, Number(canvasSettings.docScale)));
    if (['single','continuous'].includes(canvasSettings.layoutMode)) clean.layoutMode = canvasSettings.layoutMode;
    room.canvasSettings = { ...room.canvasSettings, ...clean };
    scheduleRoomSave(room);
    io.to(room.code).emit('canvas-settings-updated', {
      canvasSettings: room.canvasSettings,
    });
  });

  socket.on('viewport-update', async ({ code, viewport }) => {
    const room = await joinedRoom(code);
    if (!room || !viewport) return;
    const zoom = Math.max(0.5, Math.min(2.5, Number(viewport.zoom) || 1));
    const maxPan = 0.35 + 0.5 * zoom;
    const clampPan = (v) => Math.max(-maxPan, Math.min(maxPan, Number(v) || 0));
    room.viewport = { zoom, panX: clampPan(viewport.panX), panY: clampPan(viewport.panY) };
    socket.to(room.code).emit('viewport-updated', { viewport: room.viewport });
  });

  socket.on('undo-stroke', async ({ code, page: rawPage }) => {
    let page = rawPage;
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    if (!room || !p) return;
    page = p;
    const pageKey = String(page);
    const list = room.strokesByPage[pageKey] || [];
    if (list.length > 0) {
      const removed = list.pop();
      room.strokesByPage[pageKey] = list;
      if (!room.redoByPage) room.redoByPage = {};
      if (!room.redoByPage[pageKey]) room.redoByPage[pageKey] = [];
      room.redoByPage[pageKey].push(removed);
      scheduleRoomSave(room);
    }
    io.to(room.code).emit('strokes-replaced', {
      page,
      strokes: list,
      redoCount: room.redoByPage?.[pageKey]?.length || 0,
    });
  });

  socket.on('redo-stroke', async ({ code, page: rawPage }) => {
    let page = rawPage;
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    if (!room || !p) return;
    page = p;
    const pageKey = String(page);
    const redoList = room.redoByPage?.[pageKey] || [];
    const list = room.strokesByPage[pageKey] || [];
    if (redoList.length > 0) {
      const restored = redoList.pop();
      list.push(restored);
      room.strokesByPage[pageKey] = list;
      scheduleRoomSave(room);
    }
    io.to(room.code).emit('strokes-replaced', {
      page,
      strokes: list,
      redoCount: redoList.length,
    });
  });

  socket.on('clear-page', async ({ code, page: rawPage }) => {
    let page = rawPage;
    const room = await joinedRoom(code);
    const p = room && validPage(room, page);
    if (!room || !p) return;
    page = p;
    const pageKey = String(page);
    room.strokesByPage[pageKey] = [];
    if (room.redoByPage) room.redoByPage[pageKey] = [];
    scheduleRoomSave(room);
    io.to(room.code).emit('strokes-replaced', { page, strokes: [], redoCount: 0 });
  });

  socket.on('disconnect', () => {
    if (joinedCode && rooms.has(joinedCode)) {
      const room = rooms.get(joinedCode);
      const role = room.clients.get(socket.id);
      room.clients.delete(socket.id);
      socket.to(joinedCode).emit('laser-end');
      if (role === 'laptop' && ![...room.clients.values()].includes('laptop')) {
        room.recordingState = { status: 'idle', seconds: 0 };
        io.to(joinedCode).emit('recording-state', { state: room.recordingState });
      }
      io.to(joinedCode).emit('presence-update', getPresence(room));
    }
  });
});

// Serve built frontend in production / preview mode with aggressive asset edge caching
if (fs.existsSync(distDir)) {
  const assetsDir = path.join(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    app.use(
      '/assets',
      express.static(assetsDir, {
        maxAge: '1y',
        immutable: true,
      })
    );
  }
  app.use(
    express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
  app.all('/api/*', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// JSON error handler (e.g. multer file size limits or transient DB failures)
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      error: 'File is too large. Maximum supported PDF size is 50 MB.',
    });
  }
  if (err) {
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) {
      console.error('Unhandled request error:', err);
    }
    return res.status(status).json({
      error: err.message || 'Server encountered an unexpected error. Please try again.',
    });
  }
  res.status(500).json({ error: 'Internal server error' });
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection prevented crash:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception prevented crash:', err);
});

async function flushAllPendingSaves() {
  for (const [code, timer] of pendingSaveTimers) {
    clearTimeout(timer);
    pendingSaveTimers.delete(code);
    const room = rooms.get(code);
    if (room) {
      await saveRoomMetadataAndStrokes(room).catch(() => {});
    }
  }
}

process.once('SIGTERM', async () => {
  await flushAllPendingSaves();
  server.close(() => process.exit(0));
});

process.once('SIGINT', async () => {
  await flushAllPendingSaves();
  process.exit(0);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Arena Teach Board server running at http://localhost:${PORT}`);
  const ips = getLanIps();
  if (ips.length > 0) {
    console.log(`LAN access: http://${ips[0]}:${PORT}`);
  }
});
