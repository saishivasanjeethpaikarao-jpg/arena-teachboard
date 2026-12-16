import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDataDir, getUserById, updateUserProfile, upsertUser } from './db.js';

const COOKIE_NAME = 'arena_tb_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const USER_CACHE_TTL_MS = 60 * 1000; // 1 minute in-memory cache
const USER_CACHE_MAX = 5000;
const userCache = new Map();

async function getCachedUser(uid) {
  if (!uid) return null;
  const cached = userCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }
  const user = await getUserById(uid);
  if (user) {
    if (userCache.size >= USER_CACHE_MAX) {
      const oldestKey = userCache.keys().next().value;
      if (oldestKey) userCache.delete(oldestKey);
    }
    userCache.set(uid, { user, expiresAt: Date.now() + USER_CACHE_TTL_MS });
  }
  return user;
}

function invalidateUserCache(uid) {
  if (uid) userCache.delete(uid);
}

function getSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const secretPath = path.join(getDataDir(), '.session_secret');
  if (fs.existsSync(secretPath)) {
    return fs.readFileSync(secretPath, 'utf8').trim();
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, generated, 'utf8');
  return generated;
}

const SESSION_SECRET = getSessionSecret();

function signPayload(payloadObj) {
  const data = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(data)
    .digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

export function setSessionCookie(res, userId) {
  const token = signPayload({
    uid: userId,
    exp: Date.now() + SESSION_TTL_MS,
  });
  const isProd = process.env.NODE_ENV === 'production';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000
    )}${isProd ? '; Secure' : ''}`
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

export async function attachUser(req, _res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    const payload = verifyToken(token);
    if (payload?.uid) {
      req.user = await getCachedUser(payload.uid);
    } else {
      req.user = null;
    }
  } catch {
    req.user = null;
  }
  next();
}

export function isGoogleOAuthConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

export function getSupabasePublicConfig() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const anonKey =
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
  return {
    supabaseConfigured: Boolean(url && anonKey),
    supabaseUrl: url || null,
    supabaseAnonKey: anonKey || null,
  };
}

function getRequestOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

export function registerAuthRoutes(app) {
  // Current session info
  app.get('/api/auth/me', (req, res) => {
    const sb = getSupabasePublicConfig();
    res.json({
      user: req.user,
      googleConfigured: isGoogleOAuthConfigured(),
      ...sb,
    });
  });

  // Exchange Supabase Google OAuth access_token for a signed httpOnly session cookie
  app.post('/api/auth/supabase', async (req, res) => {
    const accessToken = String(req.body?.accessToken || '').trim();
    const { supabaseUrl, supabaseAnonKey } = getSupabasePublicConfig();

    if (!accessToken || !supabaseUrl || !supabaseAnonKey) {
      return res.status(400).json({ error: 'Supabase Auth is not configured.' });
    }

    try {
      const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: supabaseAnonKey,
        },
      });
      if (!userRes.ok) {
        return res.status(401).json({ error: 'Invalid Supabase session token.' });
      }
      const profile = await userRes.json();
      if (!profile.id || !profile.email) {
        return res.status(401).json({ error: 'Google profile missing email.' });
      }

      const meta = profile.user_metadata || {};
      const user = await upsertUser({
        id: `sb-${profile.id}`,
        email: profile.email,
        name: meta.full_name || meta.name || profile.email.split('@')[0],
        avatarUrl: meta.avatar_url || meta.picture || null,
        provider: 'google',
      });

      setSessionCookie(res, user.id);
      invalidateUserCache(user.id);
      res.json({ user });
    } catch (err) {
      console.error('Supabase token verification error:', err);
      res.status(500).json({ error: 'Failed to verify Google login.' });
    }
  });

  // Google OAuth 2.0 start
  app.get('/auth/google', (req, res) => {
    if (!isGoogleOAuthConfigured()) {
      return res.redirect('/?authError=google_not_configured');
    }
    const redirectUri = `${getRequestOrigin(req)}/auth/google/callback`;
    const state = crypto.randomBytes(16).toString('hex');
    res.cookie('tb_oauth_state', state, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 10 * 60 * 1000, path: '/' });
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  // Google OAuth 2.0 callback
  app.get('/auth/google/callback', async (req, res) => {
    const code = req.query.code;
    const expectedState = String(req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('tb_oauth_state='))?.slice('tb_oauth_state='.length);
    if (!code || !isGoogleOAuthConfigured() || !expectedState || req.query.state !== expectedState) {
      return res.redirect('/?authError=google_auth_failed');
    }

    try {
      const redirectUri = `${getRequestOrigin(req)}/auth/google/callback`;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(code),
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        return res.redirect('/?authError=token_exchange_failed');
      }

      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      const profile = await userRes.json();
      if (!profile.sub || !profile.email) {
        return res.redirect('/?authError=profile_fetch_failed');
      }

      const user = await upsertUser({
        id: `google-${profile.sub}`,
        email: profile.email,
        name: profile.name || profile.email.split('@')[0],
        avatarUrl: profile.picture || null,
        provider: 'google',
      });

      setSessionCookie(res, user.id);
      invalidateUserCache(user.id);
      res.redirect('/');
    } catch (err) {
      console.error('Google OAuth callback error:', err);
      res.redirect('/?authError=google_auth_failed');
    }
  });

  // Local / Demo teacher sign-in when Google OAuth keys aren't set
  app.post('/api/auth/demo', async (req, res) => {
    // Demo login is only for local/dev without Google. Never in production
    // or when real Google auth is configured (impersonation risk).
    if (process.env.NODE_ENV === 'production' || isGoogleOAuthConfigured()) {
      if (process.env.ALLOW_DEMO_AUTH !== '1') {
        return res.status(404).json({ error: 'Not found' });
      }
    }
    try {
      const email = String(req.body?.email || 'teacher@arenaai.in')
        .trim()
        .toLowerCase();
      const name = String(req.body?.name || email.split('@')[0] || 'Teacher').trim();
      const id = `local-${crypto.createHash('sha256').update(email).digest('hex').slice(0, 16)}`;

      const user = await upsertUser({
        id,
        email,
        name,
        avatarUrl: null,
        provider: 'local',
      });

      setSessionCookie(res, user.id);
      invalidateUserCache(user.id);
      res.json({ user });
    } catch (err) {
      console.error('Demo auth error:', err);
      res.status(500).json({ error: 'Sign-in failed' });
    }
  });

  app.patch('/api/auth/profile', async (req, res) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Sign in required' });
    }
    const rawName = String(req.body?.name || '').trim();
    if (!rawName || rawName.length < 2 || rawName.length > 60) {
      return res.status(400).json({ error: 'Display name must be between 2 and 60 characters.' });
    }
    try {
      const updated = await updateUserProfile({ id: req.user.id, name: rawName });
      invalidateUserCache(req.user.id);
      req.user = updated;
      res.json({ user: updated });
    } catch (err) {
      console.error('Profile update error:', err);
      res.status(500).json({ error: 'Could not update profile.' });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });
}
