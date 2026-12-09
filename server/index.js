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
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  maxHttpBufferSize: 10e6,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max
});

const PORT = process.env.PORT || 3000;

// In-memory active room cache backed by Supabase / SQLite persistence
const rooms = new Map();
const pendingSaveTimers = new Map();

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function scheduleRoomSave(room) {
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
  if (rooms.has(code)) return rooms.get(code);

  const fromDb = await loadRoomFromDb(code);
  if (fromDb) {
    rooms.set(code, fromDb);
    return fromDb;
  }
  return null;
}

async function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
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

function serializeRoom(room) {
  return {
    code: room.code,
    title: room.title || 'Untitled Lesson',
    ownerId: room.ownerId || null,
    fileName: room.fileName,
    hasFile: Boolean(room.fileBuffer),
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
app.use(express.json());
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
  if (Object.prototype.hasOwnProperty.call(analyticsCounters, event)) {
    analyticsCounters[event] += 1;
  }
  if (event === 'page_view') {
    analyticsCounters.byPath[reqPath] = (analyticsCounters.byPath[reqPath] || 0) + 1;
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
  res.json({ ok: true, version: '2.6.1', activeRooms: rooms.size });
});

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
app.get('/api/my-rooms', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in to view your saved rooms.' });
  }
  const list = await listRoomsByOwner(req.user.id);
  res.json({ rooms: list });
});

// Library endpoints
app.get('/api/library', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in to view your Library.' });
  }
  const items = await listLibraryItemsByOwner(req.user.id);
  const totalBytes = items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
  res.json({ items, totalBytes });
});

app.post('/api/library/upload', upload.single('file'), async (req, res) => {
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
  } catch (err) {
    return res.status(400).json({
      error: `Could not process this file (${err.message || 'invalid file'}).`,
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

  res.status(201).json({ item });
});

app.get('/api/library/:id/file', async (req, res) => {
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
});

app.delete('/api/library/:id', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const ok = await deleteLibraryItemByOwner(req.params.id, req.user.id);
  if (!ok) {
    return res.status(404).json({ error: 'Library item not found' });
  }
  res.json({ ok: true });
});

// Create a new room (mandatory teacher login)
app.post('/api/rooms', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Please sign in with Google to create a teaching room.' });
  }
  const code = await generateRoomCode();
  let title =
    typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim()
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

  if (libItem) {
    room.fileName = libItem.name;
    room.fileBuffer = Buffer.from(libItem.file_blob);
    room.fileVersion = 1;
    room.totalPages = libItem.total_pages || 1;
    room.currentPage = 1;
    await saveRoomFile(room);
  }

  res.status(201).json(serializeRoom(room));
});

// Load a Library file into an existing room
app.post('/api/rooms/:code/use-library/:id', async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const libItem = await getLibraryItemById(req.params.id);
  if (!libItem || libItem.owner_id !== req.user.id) {
    return res.status(404).json({ error: 'Library file not found' });
  }

  room.fileName = libItem.name;
  if (!room.title || room.title === 'Untitled Lesson') {
    room.title = libItem.name.replace(/\.(pdf|pptx|png|jpe?g)$/i, '');
  }
  room.fileBuffer = Buffer.from(libItem.file_blob);
  room.fileVersion += 1;
  room.currentPage = 1;
  room.totalPages = libItem.total_pages || 1;
  room.strokesByPage = {};

  await saveRoomFile(room);
  const state = serializeRoom(room);
  io.to(room.code).emit('file-updated', state);
  res.json(state);
});

// Get room metadata
app.get('/api/rooms/:code', async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  res.json(serializeRoom(room));
});

// Rename a saved room
app.patch('/api/rooms/:code', async (req, res) => {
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
});

// Delete a saved room
app.delete('/api/rooms/:code', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in required' });
  }
  const code = req.params.code.toUpperCase();
  const ok = await deleteRoomByOwner(code, req.user.id);
  if (!ok) {
    return res.status(404).json({ error: 'Room not found or not owned by you' });
  }
  rooms.delete(code);
  res.json({ ok: true });
});

// Upload a PDF or PPTX file to a room (requires signed-in teacher)
app.post('/api/rooms/:code/upload', upload.single('file'), async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in with Google to upload files.' });
  }
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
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

  let pdfBuffer = req.file.buffer;
  let totalPages = 0;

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
  } catch {
    return res.status(400).json({ error: 'Invalid or corrupted PDF file.' });
  }

  room.fileName = req.file.originalname;
  if (!room.title || room.title === 'Untitled Lesson') {
    room.title = req.file.originalname.replace(/\.(pdf|pptx)$/i, '');
  }
  room.fileBuffer = pdfBuffer;
  room.fileVersion += 1;
  room.currentPage = 1;
  room.totalPages = totalPages;
  room.strokesByPage = {};

  await saveRoomFile(room);

  // Auto-save uploaded file to signed-in teacher's Library
  if (req.user) {
    try {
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
    } catch {
      // Non-fatal if library auto-save fails
    }
  }

  const state = serializeRoom(room);
  io.to(room.code).emit('file-updated', state);
  res.json(state);
});

// Add a blank whiteboard slide to the room (works from both laptop and connected phone)
app.post('/api/rooms/:code/blank-page', async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  try {
    const pdfDoc = room.fileBuffer
      ? await PDFDocument.load(room.fileBuffer)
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
    if (!room.fileName) {
      room.fileName = 'whiteboard-notes.pdf';
    }
    room.fileVersion += 1;
    room.totalPages = pdfDoc.getPageCount();
    room.currentPage = room.totalPages;

    await saveRoomFile(room);

    const state = serializeRoom(room);
    io.to(room.code).emit('file-updated', state);
    res.json(state);
  } catch (err) {
    console.error('Blank page error:', err);
    res.status(500).json({ error: 'Failed to add blank slide.' });
  }
});

// Delete a specific slide/page from a room (PDF, PPTX, or blank slide)
app.delete('/api/rooms/:code/pages/:pageNumber', async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Sign in with Google to delete slides.' });
  }
  const room = await getRoom(req.params.code);
  if (!room || !room.fileBuffer) {
    return res.status(404).json({ error: 'Room or file not found' });
  }

  const targetPage = Number(req.params.pageNumber);
  if (!Number.isInteger(targetPage) || targetPage < 1) {
    return res.status(400).json({ error: 'Invalid page number' });
  }

  try {
    const pdfDoc = await PDFDocument.load(room.fileBuffer);
    const pageCount = pdfDoc.getPageCount();
    if (targetPage > pageCount) {
      return res.status(400).json({ error: 'Page number out of range' });
    }

    if (pageCount === 1) {
      room.fileBuffer = null;
      room.fileName = null;
      room.fileVersion += 1;
      room.totalPages = 0;
      room.currentPage = 1;
      room.strokesByPage = {};
    } else {
      pdfDoc.removePage(targetPage - 1);
      const outBytes = await pdfDoc.save();
      room.fileBuffer = Buffer.from(outBytes);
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
    }

    await saveRoomFile(room);
    const state = serializeRoom(room);
    io.to(room.code).emit('file-updated', state);
    res.json(state);
  } catch (err) {
    console.error('Delete page error:', err);
    res.status(500).json({ error: 'Failed to delete slide.' });
  }
});

// Change current slide via HTTP (guarantees slide sync even during socket reconnects)
app.post('/api/rooms/:code/page', async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  const nextPage = Math.max(1, Number(req.body?.page) || 1);
  room.currentPage = room.totalPages > 0 ? Math.min(nextPage, room.totalPages) : nextPage;
  scheduleRoomSave(room);
  io.to(room.code).emit('page-changed', { page: room.currentPage });
  res.json({ page: room.currentPage });
});

// Serve the uploaded PDF for a room (supports Range requests for fast multi-page streaming)
app.get('/api/rooms/:code/file', async (req, res) => {
  const room = await getRoom(req.params.code);
  if (!room || !room.fileBuffer) {
    return res.status(404).json({ error: 'File not found' });
  }
  const buf = room.fileBuffer;
  const total = buf.length;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Cache-Control',
    req.query.v ? 'public, max-age=31536000, immutable' : 'private, max-age=3600'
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
});

// Socket.IO real-time sync
io.on('connection', (socket) => {
  let joinedCode = null;

  socket.on('join-room', async ({ code, role }) => {
    const room = await getRoom(code);
    if (!room) {
      socket.emit('room-error', { message: 'Room not found. Check the room code and try again.' });
      return;
    }

    joinedCode = room.code;
    socket.join(room.code);
    room.clients.set(socket.id, role === 'phone' ? 'phone' : 'laptop');

    socket.emit('room-state', serializeRoom(room));
    io.to(room.code).emit('presence-update', getPresence(room));
  });

  socket.on('set-total-pages', async ({ code, totalPages }) => {
    const room = await getRoom(code);
    if (!room) return;
    if (typeof totalPages === 'number' && totalPages > 0 && room.totalPages !== totalPages) {
      room.totalPages = totalPages;
      scheduleRoomSave(room);
      io.to(room.code).emit('pages-updated', { totalPages });
    }
  });

  socket.on('change-page', async ({ code, page }) => {
    const room = await getRoom(code);
    if (!room) return;
    const nextPage = Math.max(1, Number(page) || 1);
    room.currentPage = room.totalPages > 0 ? Math.min(nextPage, room.totalPages) : nextPage;
    scheduleRoomSave(room);
    io.to(room.code).emit('page-changed', { page: room.currentPage });
  });

  socket.on('stroke-start', async ({ code, page, stroke }) => {
    const room = await getRoom(code);
    if (!room) return;
    socket.to(room.code).emit('stroke-start', { page, stroke });
  });

  socket.on('stroke-points', async ({ code, page, strokeId, points }) => {
    const room = await getRoom(code);
    if (!room) return;
    socket.to(room.code).emit('stroke-points', { page, strokeId, points });
  });

  socket.on('stroke-end', async ({ code, page, stroke }) => {
    const room = await getRoom(code);
    if (!room) return;
    const pageKey = String(page);
    if (!room.strokesByPage[pageKey]) {
      room.strokesByPage[pageKey] = [];
    }
    if (!room.strokesByPage[pageKey].some((s) => s.id === stroke.id)) {
      room.strokesByPage[pageKey].push(stroke);
      if (room.redoByPage && room.redoByPage[pageKey]) {
        room.redoByPage[pageKey] = [];
      }
      scheduleRoomSave(room);
    }
    socket.to(room.code).emit('stroke-end', { page, stroke });
  });

  socket.on('toggle-present', async ({ code, present }) => {
    const room = await getRoom(code);
    if (!room) return;
    io.to(room.code).emit('present-toggled', { present: Boolean(present) });
  });

  socket.on('laser-move', async ({ code, page, point }) => {
    const room = await getRoom(code);
    if (!room) return;
    socket.to(room.code).emit('laser-move', { page, point });
  });

  socket.on('laser-end', async ({ code }) => {
    const room = await getRoom(code);
    if (!room) return;
    socket.to(room.code).emit('laser-end');
  });

  socket.on('update-canvas-settings', async ({ code, canvasSettings }) => {
    const room = await getRoom(code);
    if (!room || !canvasSettings) return;
    room.canvasSettings = { ...room.canvasSettings, ...canvasSettings };
    scheduleRoomSave(room);
    io.to(room.code).emit('canvas-settings-updated', {
      canvasSettings: room.canvasSettings,
    });
  });

  socket.on('viewport-update', async ({ code, viewport }) => {
    const room = await getRoom(code);
    if (!room || !viewport) return;
    room.viewport = {
      zoom: Math.max(0.5, Math.min(2.5, Number(viewport.zoom) || 1)),
      panX: Number(viewport.panX) || 0,
      panY: Number(viewport.panY) || 0,
    };
    socket.to(room.code).emit('viewport-updated', { viewport: room.viewport });
  });

  socket.on('undo-stroke', async ({ code, page }) => {
    const room = await getRoom(code);
    if (!room) return;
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

  socket.on('redo-stroke', async ({ code, page }) => {
    const room = await getRoom(code);
    if (!room) return;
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

  socket.on('clear-page', async ({ code, page }) => {
    const room = await getRoom(code);
    if (!room) return;
    const pageKey = String(page);
    room.strokesByPage[pageKey] = [];
    if (room.redoByPage) room.redoByPage[pageKey] = [];
    scheduleRoomSave(room);
    io.to(room.code).emit('strokes-replaced', { page, strokes: [], redoCount: 0 });
  });

  socket.on('disconnect', () => {
    if (joinedCode && rooms.has(joinedCode)) {
      const room = rooms.get(joinedCode);
      room.clients.delete(socket.id);
      io.to(joinedCode).emit('presence-update', getPresence(room));
    }
  });
});

// Serve built frontend in production / preview mode
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// JSON error handler (e.g. multer file size limits)
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      error: 'File is too large. Maximum supported PDF size is 50 MB.',
    });
  }
  if (err) {
    return res.status(400).json({ error: err.message || 'Upload error' });
  }
  res.status(500).json({ error: 'Internal server error' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Arena Teach Board server running at http://localhost:${PORT}`);
  const ips = getLanIps();
  if (ips.length > 0) {
    console.log(`LAN access: http://${ips[0]}:${PORT}`);
  }
});
