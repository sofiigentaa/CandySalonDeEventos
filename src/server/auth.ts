// Autenticación propia (sin Supabase):
// - Contraseña guardada con scrypt (sal aleatoria por usuario).
// - Ingreso con email y contraseña (sin segundo paso).
// - Si alguien olvida su contraseña, un administrador le genera una temporal.
// - Sesión en cookie httpOnly; en la base solo se guarda el hash del token.
import crypto from 'crypto';
import express from 'express';
import { createPool } from '../db/index.ts';
import { isMemoryMode } from '../db/eventsService.ts';

export interface AuthenticatedUser {
  id: string;
  email: string;
  isAdmin: boolean;
}

// Administradores: emails separados por coma en ADMIN_EMAILS (variable de entorno).
function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isAdminEmail(email: string): boolean {
  return adminEmails().has(email.trim().toLowerCase());
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const SESSION_COOKIE = 'candy_session';
const SESSION_DAYS = 30;

// ---------------------------------------------------------------------------
// Contraseñas
// ---------------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // Sin hash igual se calcula uno, para que el tiempo de respuesta no revele si el email existe.
  const [scheme, saltB64, keyB64] = (stored || 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$').split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(keyB64 || '', 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'));
  return Boolean(stored) && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function validateCredentials(body: any): { email: string; password: string } {
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new AuthError('Ingresá un email válido.');
  if (password.length < 8) throw new AuthError('La contraseña debe tener al menos 8 caracteres.');
  if (password.length > 200) throw new AuthError('La contraseña es demasiado larga.');
  return { email, password };
}

// Contraseña temporal que genera el administrador (sin caracteres que se confundan).
function temporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: 14 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}

// ---------------------------------------------------------------------------
// Almacenamiento: PostgreSQL o memoria (modo demo sin base)
// ---------------------------------------------------------------------------

interface UserRow {
  id: string;
  email: string;
  passwordHash: string | null;
}

interface TokenRow {
  userId: string;
  kind: 'session';
  expiresAt: number;
}

const memUsers = new Map<string, UserRow>(); // por email
const memTokens = new Map<string, TokenRow>(); // por hash del token

function mapUser(row: any): UserRow {
  return {
    id: row.uid,
    email: row.email,
    passwordHash: row.password_hash,
  };
}

let authTablesReady: Promise<void> | null = null;

export function ensureAuthTables(): Promise<void> {
  if (isMemoryMode()) return Promise.resolve();
  if (!authTablesReady) {
    authTablesReady = createPool()
      .query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
        -- Columnas del 2FA anterior: ya no se usan, se conservan para no perder compatibilidad.
        ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;
        CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
        CREATE TABLE IF NOT EXISTS auth_tokens (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens(user_id);
        ALTER TABLE auth_tokens ENABLE ROW LEVEL SECURITY;
        DELETE FROM auth_tokens WHERE expires_at < now() OR kind <> 'session';
      `)
      .then(() => undefined)
      .catch((error) => {
        authTablesReady = null;
        throw error;
      });
  }
  return authTablesReady;
}

async function findUserByEmail(email: string): Promise<UserRow | null> {
  if (isMemoryMode()) return memUsers.get(email) || null;
  const { rows } = await createPool().query('SELECT * FROM users WHERE lower(email) = $1 LIMIT 1', [email]);
  return rows[0] ? mapUser(rows[0]) : null;
}

async function findUserById(id: string): Promise<UserRow | null> {
  if (isMemoryMode()) return [...memUsers.values()].find((u) => u.id === id) || null;
  const { rows } = await createPool().query('SELECT * FROM users WHERE uid = $1 LIMIT 1', [id]);
  return rows[0] ? mapUser(rows[0]) : null;
}

// Crea la cuenta. Si el email ya existía de antes sin contraseña (cuentas de
// Supabase), se le asigna la contraseña y se conserva su id, y por lo tanto
// sus eventos, pagos y demás datos.
async function createUser(email: string, passwordHash: string): Promise<UserRow> {
  if (isMemoryMode()) {
    const existing = memUsers.get(email);
    if (existing?.passwordHash) throw new AuthError('Ya existe una cuenta con ese email. Iniciá sesión.', 409);
    const row: UserRow = { id: existing?.id || crypto.randomUUID(), email, passwordHash };
    memUsers.set(email, row);
    return row;
  }
  const { rows } = await createPool().query(
    `INSERT INTO users (uid, email, password_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT ((lower(email))) DO UPDATE
       SET password_hash = EXCLUDED.password_hash
       WHERE users.password_hash IS NULL
     RETURNING *`,
    [crypto.randomUUID(), email, passwordHash]
  );
  if (!rows[0]) throw new AuthError('Ya existe una cuenta con ese email. Iniciá sesión.', 409);
  return mapUser(rows[0]);
}

async function setPassword(user: UserRow, passwordHash: string) {
  user.passwordHash = passwordHash;
  if (isMemoryMode()) {
    memUsers.set(user.email, user);
    return;
  }
  await createPool().query('UPDATE users SET password_hash = $2 WHERE uid = $1', [user.id, passwordHash]);
}

interface UserSummary {
  id: string;
  email: string;
  createdAt: string | null;
}

async function listUsers(): Promise<UserSummary[]> {
  if (isMemoryMode()) {
    return [...memUsers.values()]
      .map((u) => ({ id: u.id, email: u.email, createdAt: null }))
      .sort((a, b) => a.email.localeCompare(b.email));
  }
  const { rows } = await createPool().query('SELECT uid, email, created_at FROM users ORDER BY lower(email)');
  return rows.map((row) => ({
    id: row.uid,
    email: row.email,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  }));
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

async function createToken(userId: string, kind: TokenRow['kind'], ttlMs: number): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + ttlMs;
  if (isMemoryMode()) {
    memTokens.set(hashToken(token), { userId, kind, expiresAt });
  } else {
    await createPool().query('INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)', [
      hashToken(token),
      userId,
      kind,
      new Date(expiresAt),
    ]);
  }
  return token;
}

async function readToken(token: string, kind: TokenRow['kind']): Promise<TokenRow | null> {
  const key = hashToken(token);
  if (isMemoryMode()) {
    const row = memTokens.get(key);
    return row && row.kind === kind && row.expiresAt > Date.now() ? row : null;
  }
  const { rows } = await createPool().query(
    'SELECT user_id, expires_at FROM auth_tokens WHERE token_hash = $1 AND kind = $2 AND expires_at > now()',
    [key, kind]
  );
  if (!rows[0]) return null;
  return { userId: rows[0].user_id, kind, expiresAt: new Date(rows[0].expires_at).getTime() };
}

async function deleteToken(token: string): Promise<void> {
  if (isMemoryMode()) {
    memTokens.delete(hashToken(token));
    return;
  }
  await createPool().query('DELETE FROM auth_tokens WHERE token_hash = $1', [hashToken(token)]);
}

async function deleteUserTokens(userId: string): Promise<void> {
  if (isMemoryMode()) {
    for (const [key, row] of memTokens) if (row.userId === userId) memTokens.delete(key);
    return;
  }
  await createPool().query('DELETE FROM auth_tokens WHERE user_id = $1', [userId]);
}

// ---------------------------------------------------------------------------
// Límite de intentos (por IP + email), en memoria
// ---------------------------------------------------------------------------

const attempts = new Map<string, { count: number; resetAt: number }>();
const ATTEMPT_LIMIT = 10;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(req: express.Request, email: string) {
  const key = `${req.ip}|${email}`;
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS });
    return;
  }
  entry.count += 1;
  if (entry.count > ATTEMPT_LIMIT) {
    throw new AuthError('Demasiados intentos. Esperá 15 minutos y probá de nuevo.', 429);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.resetAt < now) attempts.delete(key);
  for (const [key, row] of memTokens) if (row.expiresAt < now) memTokens.delete(key);
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Cookies de sesión
// ---------------------------------------------------------------------------

function readSessionCookie(req: express.Request): string | null {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join('='));
  }
  return null;
}

async function startSession(res: express.Response, user: UserRow) {
  const token = await createToken(user.id, 'session', SESSION_DAYS * 24 * 60 * 60 * 1000);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
}

function publicUser(user: UserRow): AuthenticatedUser {
  return { id: user.id, email: user.email, isAdmin: isAdminEmail(user.email) };
}

// ---------------------------------------------------------------------------
// Rutas /api/auth/*
// ---------------------------------------------------------------------------

function handle(fn: (req: express.Request, res: express.Response) => Promise<unknown>) {
  return async (req: express.Request, res: express.Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof AuthError) return res.status(error.status).json({ error: error.message });
      console.error('Error de autenticación:', error);
      return res.status(500).json({ error: 'No se pudo completar la solicitud. Probá de nuevo.' });
    }
  };
}

export function createAuthRouter(): express.Router {
  const router = express.Router();

  // Registro: crea la cuenta y deja la sesión iniciada.
  router.post('/signup', handle(async (req, res) => {
    const { email, password } = validateCredentials(req.body);
    checkRateLimit(req, email);
    const user = await createUser(email, await hashPassword(password));
    await startSession(res, user);
    res.json({ user: publicUser(user) });
  }));

  // Ingreso: email + contraseña.
  router.post('/login', handle(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    checkRateLimit(req, email);
    const user = await findUserByEmail(email);
    const ok = await verifyPassword(password, user?.passwordHash ?? null);
    if (!user || !ok) throw new AuthError('Email o contraseña incorrectos.', 401);
    await startSession(res, user);
    res.json({ user: publicUser(user) });
  }));

  router.get('/me', handle(async (req, res) => {
    const user = await userFromRequest(req);
    if (!user) return res.status(401).json({ error: 'No hay sesión iniciada.' });
    res.json({ user });
  }));

  router.post('/logout', handle(async (req, res) => {
    const token = readSessionCookie(req);
    if (token) await deleteToken(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ success: true });
  }));

  return router;
}

async function userFromRequest(req: express.Request): Promise<AuthenticatedUser | null> {
  const token = readSessionCookie(req);
  if (!token) return null;
  const session = await readToken(token, 'session');
  if (!session) return null;
  const user = await findUserById(session.userId);
  return user ? publicUser(user) : null;
}

export function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Solo un administrador puede hacer esto.' });
  return next();
}

// Rutas /api/admin/* (montar después de requireSession + requireAdmin).
export function createAdminRouter(): express.Router {
  const router = express.Router();

  router.get('/users', handle(async (_req, res) => {
    const users = await listUsers();
    res.json(users.map((u) => ({ ...u, isAdmin: isAdminEmail(u.email) })));
  }));

  // Restablece la contraseña de quien la olvidó: genera una temporal, cierra
  // todas las sesiones de esa persona y se la muestra una sola vez al administrador.
  router.post('/users/:id/reset-password', handle(async (req, res) => {
    if (req.params.id === req.user!.id) {
      throw new AuthError('No podés restablecer tu propia contraseña desde acá. Pedíselo a otro administrador.');
    }
    const user = await findUserById(req.params.id);
    if (!user) throw new AuthError('El usuario no existe.', 404);
    const password = temporaryPassword();
    await setPassword(user, await hashPassword(password));
    await deleteUserTokens(user.id);
    console.log(`[admin] ${req.user!.email} restableció la contraseña de ${user.email}`);
    res.json({ success: true, user: { id: user.id, email: user.email }, temporaryPassword: password });
  }));

  return router;
}

export async function requireSession(req: express.Request, res: express.Response, next: express.NextFunction) {
  try {
    const user = await userFromRequest(req);
    if (!user) return res.status(401).json({ error: 'No autorizado. Iniciá sesión.' });
    req.user = user;
    return next();
  } catch (error) {
    console.error('No se pudo verificar la sesión:', error);
    return res.status(503).json({ error: 'No se pudo verificar la sesión. Probá de nuevo.' });
  }
}
