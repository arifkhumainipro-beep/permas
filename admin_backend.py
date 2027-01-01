#!/usr/bin/env python3
"""
PERMAS Nasional - Sistem Pentadbiran, Pendaftaran Anak Selangor & Kertas Kerja Kolaborasi
SQLite3 backend with PBKDF2 password hashing, token sessions, and strict RBAC:
  - admin    : Super Admin (ONLY role that can create/revoke admin/presiden/mt/ydp invites)
  - presiden : Presiden PERMAS Nasional (ONLY role that can approve/reject Kertas Kerja with reason)
  - mt       : Majlis Tertinggi PERMAS (views Anak Selangor database & all Kertas Kerja)
  - ydp      : YDP Cawangan (approves/rejects Anak Selangor at their branch, submits Kertas Kerja)
  - pelajar  : Anak Selangor (public self-registration, own login, status tracking, profile editing)
"""

import base64
import csv
import datetime
import hashlib
import hmac
import io
import os
import re
import secrets
import sqlite3
import threading

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(ROOT_DIR, 'permas_admin.db')
UPLOADS_DIR = os.path.join(ROOT_DIR, 'uploads', 'kertas-kerja')
DB_LOCK = threading.RLock()

VALID_ADMIN_ROLES = ('admin', 'presiden', 'mt', 'ydp')
VALID_ALL_ROLES = ('admin', 'presiden', 'mt', 'ydp', 'pelajar')
MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB

DEFAULT_ADMIN_EMAIL = 'admin@permas.org.my'
DEFAULT_ADMIN_PASSWORD = 'PermasAdmin@2026'

DAERAH_SELANGOR = [
    'Petaling',
    'Hulu Langat',
    'Klang',
    'Gombak',
    'Kuala Langat',
    'Sepang',
    'Kuala Selangor',
    'Hulu Selangor',
    'Sabak Bernam',
]


def _now_iso() -> str:
    tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(tz).replace(microsecond=0).isoformat()


def _future_iso(days: int) -> str:
    tz = datetime.timezone(datetime.timedelta(hours=8))
    return (datetime.datetime.now(tz) + datetime.timedelta(days=days)).replace(microsecond=0).isoformat()


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 120_000)
    return f'pbkdf2_sha256${salt.hex()}${dk.hex()}'


def _verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored.split('$', 2)
        if scheme != 'pbkdf2_sha256':
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        actual = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 120_000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    return conn


def init_db():
    os.makedirs(UPLOADS_DIR, exist_ok=True)
    with DB_LOCK:
        conn = _get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    full_name TEXT NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('admin', 'presiden', 'mt', 'ydp', 'pelajar')),
                    position_title TEXT DEFAULT '',
                    branch_id TEXT DEFAULT '',
                    branch_name TEXT DEFAULT '',
                    is_active INTEGER DEFAULT 1,
                    invited_by INTEGER NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS invites (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    code TEXT UNIQUE NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('admin', 'presiden', 'mt', 'ydp')),
                    target_email TEXT DEFAULT '',
                    target_name TEXT DEFAULT '',
                    position_title TEXT DEFAULT '',
                    branch_id TEXT DEFAULT '',
                    branch_name TEXT DEFAULT '',
                    created_by INTEGER NOT NULL REFERENCES users(id),
                    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'revoked')),
                    used_by INTEGER NULL REFERENCES users(id),
                    used_at TEXT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS student_profiles (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    member_code TEXT UNIQUE NOT NULL,
                    ic_number TEXT NOT NULL,
                    matric_number TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    daerah_selangor TEXT NOT NULL,
                    branch_id TEXT NOT NULL,
                    branch_name TEXT NOT NULL,
                    faculty TEXT NOT NULL,
                    course TEXT NOT NULL,
                    study_level TEXT NOT NULL,
                    study_year TEXT NOT NULL,
                    current_address TEXT DEFAULT '',
                    approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
                    reviewed_by INTEGER NULL REFERENCES users(id),
                    reviewed_by_name TEXT DEFAULT '',
                    review_note TEXT DEFAULT '',
                    reviewed_at TEXT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS proposals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ref_code TEXT UNIQUE NOT NULL,
                    title TEXT NOT NULL,
                    category TEXT NOT NULL,
                    branch_id TEXT NOT NULL,
                    branch_name TEXT NOT NULL,
                    submitted_by INTEGER NOT NULL REFERENCES users(id),
                    submitted_by_name TEXT NOT NULL,
                    proposed_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    expected_participants INTEGER DEFAULT 0,
                    budget_rm REAL DEFAULT 0,
                    collab_needs TEXT DEFAULT '',
                    summary TEXT NOT NULL,
                    attachment_name TEXT DEFAULT '',
                    attachment_path TEXT DEFAULT '',
                    external_link TEXT DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
                    decision_note TEXT DEFAULT '',
                    decided_by INTEGER NULL REFERENCES users(id),
                    decided_by_name TEXT DEFAULT '',
                    decided_at TEXT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )
            # Seed default Super Admin if none exists
            row = conn.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()
            if not row:
                now = _now_iso()
                conn.execute(
                    """
                    INSERT INTO users (email, password_hash, full_name, role, position_title, branch_id, branch_name, is_active, created_at, updated_at)
                    VALUES (?, ?, ?, 'admin', 'Pentadbir Sistem Utama PERMAS', '', 'Ibu Pejabat PERMAS Nasional', 1, ?, ?)
                    """,
                    (DEFAULT_ADMIN_EMAIL, _hash_password(DEFAULT_ADMIN_PASSWORD), 'Pentadbir Utama PERMAS', now, now),
                )
            conn.commit()
        finally:
            conn.close()


def _serialize_user(row: sqlite3.Row) -> dict:
    return {
        'id': row['id'],
        'email': row['email'],
        'fullName': row['full_name'],
        'role': row['role'],
        'positionTitle': row['position_title'] or '',
        'branchId': row['branch_id'] or '',
        'branchName': row['branch_name'] or '',
        'isActive': bool(row['is_active']),
        'createdAt': row['created_at'],
    }


def _serialize_student(row: sqlite3.Row) -> dict:
    return {
        'id': row['id'],
        'userId': row['user_id'],
        'memberCode': row['member_code'],
        'fullName': row['full_name'] if 'full_name' in row.keys() else '',
        'email': row['email'] if 'email' in row.keys() else '',
        'icNumber': row['ic_number'],
        'matricNumber': row['matric_number'],
        'phone': row['phone'],
        'daerahSelangor': row['daerah_selangor'],
        'branchId': row['branch_id'],
        'branchName': row['branch_name'],
        'faculty': row['faculty'],
        'course': row['course'],
        'studyLevel': row['study_level'],
        'studyYear': row['study_year'],
        'currentAddress': row['current_address'] or '',
        'approvalStatus': row['approval_status'],
        'reviewedByName': row['reviewed_by_name'] or '',
        'reviewNote': row['review_note'] or '',
        'reviewedAt': row['reviewed_at'] or '',
        'createdAt': row['created_at'],
        'updatedAt': row['updated_at'],
    }


def _serialize_proposal(row: sqlite3.Row) -> dict:
    return {
        'id': row['id'],
        'refCode': row['ref_code'],
        'title': row['title'],
        'category': row['category'],
        'branchId': row['branch_id'],
        'branchName': row['branch_name'],
        'submittedBy': row['submitted_by'],
        'submittedByName': row['submitted_by_name'],
        'proposedDate': row['proposed_date'],
        'venue': row['venue'],
        'expectedParticipants': row['expected_participants'] or 0,
        'budgetRm': row['budget_rm'] or 0,
        'collabNeeds': row['collab_needs'] or '',
        'summary': row['summary'],
        'attachmentName': row['attachment_name'] or '',
        'hasAttachment': bool(row['attachment_path']),
        'externalLink': row['external_link'] or '',
        'status': row['status'],
        'decisionNote': row['decision_note'] or '',
        'decidedByName': row['decided_by_name'] or '',
        'decidedAt': row['decided_at'] or '',
        'createdAt': row['created_at'],
        'updatedAt': row['updated_at'],
    }


def _create_session(conn: sqlite3.Connection, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    now = _now_iso()
    expires = _future_iso(7)
    conn.execute(
        'INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
        (token, user_id, expires, now),
    )
    return token


def authenticate_token(token: str):
    if not token:
        return None
    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute(
                """
                SELECT u.*, s.expires_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()
            if not row:
                return None
            if not row['is_active']:
                return None
            if row['expires_at'] < _now_iso():
                conn.execute('DELETE FROM sessions WHERE token = ?', (token,))
                conn.commit()
                return None
            return dict(row)
        finally:
            conn.close()


def handle_login(data: dict) -> tuple[int, dict]:
    email = str(data.get('email', '')).strip().lower()
    password = str(data.get('password', ''))
    if not email or not password:
        return 400, {'status': 'error', 'message': 'Sila masukkan emel dan kata laluan.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            user = conn.execute('SELECT * FROM users WHERE email = ?', (email,)).fetchone()
            if not user or not _verify_password(password, user['password_hash']):
                return 401, {'status': 'error', 'message': 'Emel atau kata laluan tidak sah.'}
            if not user['is_active']:
                return 403, {'status': 'error', 'message': 'Akaun ini telah dinyahaktifkan oleh Pentadbir.'}
            token = _create_session(conn, user['id'])
            profile = None
            if user['role'] == 'pelajar':
                p_row = conn.execute(
                    """
                    SELECT sp.*, u.full_name, u.email
                    FROM student_profiles sp
                    JOIN users u ON u.id = sp.user_id
                    WHERE sp.user_id = ?
                    """,
                    (user['id'],),
                ).fetchone()
                if p_row:
                    profile = _serialize_student(p_row)
            conn.commit()
            return 200, {
                'status': 'ok',
                'token': token,
                'user': _serialize_user(user),
                'studentProfile': profile,
            }
        finally:
            conn.close()


def handle_logout(token: str) -> tuple[int, dict]:
    if token:
        with DB_LOCK:
            conn = _get_conn()
            try:
                conn.execute('DELETE FROM sessions WHERE token = ?', (token,))
                conn.commit()
            finally:
                conn.close()
    return 200, {'status': 'ok'}


def handle_me(user: dict) -> tuple[int, dict]:
    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute('SELECT * FROM users WHERE id = ?', (user['id'],)).fetchone()
            if not row:
                return 404, {'status': 'error', 'message': 'Pengguna tidak ditemui.'}
            profile = None
            if row['role'] == 'pelajar':
                p_row = conn.execute(
                    """
                    SELECT sp.*, u.full_name, u.email
                    FROM student_profiles sp
                    JOIN users u ON u.id = sp.user_id
                    WHERE sp.user_id = ?
                    """,
                    (row['id'],),
                ).fetchone()
                if p_row:
                    profile = _serialize_student(p_row)
            return 200, {'status': 'ok', 'user': _serialize_user(row), 'studentProfile': profile}
        finally:
            conn.close()


def handle_change_password(user: dict, data: dict) -> tuple[int, dict]:
    current_pw = str(data.get('currentPassword', ''))
    new_pw = str(data.get('newPassword', ''))
    if len(new_pw) < 6:
        return 400, {'status': 'error', 'message': 'Kata laluan baharu mesti sekurang-kurangnya 6 aksara.'}
    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute('SELECT * FROM users WHERE id = ?', (user['id'],)).fetchone()
            if not row or not _verify_password(current_pw, row['password_hash']):
                return 400, {'status': 'error', 'message': 'Kata laluan semasa tidak tepat.'}
            conn.execute(
                'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
                (_hash_password(new_pw), _now_iso(), user['id']),
            )
            conn.commit()
            return 200, {'status': 'ok', 'message': 'Kata laluan berjaya dikemaskini.'}
        finally:
            conn.close()


# ============================================================
# INVITE SYSTEM (STRICTLY ADMIN ONLY)
# ============================================================

def handle_create_invite(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] != 'admin':
        return 403, {'status': 'error', 'message': 'Hanya Pentadbir (Admin) sahaja yang dibenarkan menjana jemputan.'}

    role = str(data.get('role', '')).strip().lower()
    if role not in VALID_ADMIN_ROLES:
        return 400, {'status': 'error', 'message': 'Peranan jemputan tidak sah (pilih Admin, Presiden, MT, atau YDP Cawangan).'}

    target_email = str(data.get('targetEmail', '')).strip().lower()
    target_name = str(data.get('targetName', '')).strip()
    position_title = str(data.get('positionTitle', '')).strip()
    branch_id = str(data.get('branchId', '')).strip().lower()
    branch_name = str(data.get('branchName', '')).strip()

    if role == 'ydp' and (not branch_id or not branch_name):
        return 400, {'status': 'error', 'message': 'Sila pilih Cawangan / IPT untuk jemputan YDP Cawangan.'}

    if not position_title:
        default_titles = {
            'admin': 'Pentadbir Sistem PERMAS',
            'presiden': 'Presiden PERMAS Nasional',
            'mt': 'Majlis Tertinggi PERMAS Nasional',
            'ydp': f'YDP {branch_name}',
        }
        position_title = default_titles[role]

    code = f"INV-PMS-{secrets.token_hex(4).upper()}"
    now = _now_iso()
    expires = _future_iso(14)

    with DB_LOCK:
        conn = _get_conn()
        try:
            if target_email:
                existing = conn.execute('SELECT id FROM users WHERE email = ?', (target_email,)).fetchone()
                if existing:
                    return 409, {'status': 'error', 'message': f'Emel {target_email} sudah berdaftar dalam sistem.'}
            cur = conn.execute(
                """
                INSERT INTO invites (code, role, target_email, target_name, position_title, branch_id, branch_name, created_by, status, expires_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
                """,
                (code, role, target_email, target_name, position_title, branch_id, branch_name, user['id'], expires, now),
            )
            inv_id = cur.lastrowid
            conn.commit()
            return 200, {
                'status': 'ok',
                'invite': {
                    'id': inv_id,
                    'code': code,
                    'role': role,
                    'targetEmail': target_email,
                    'targetName': target_name,
                    'positionTitle': position_title,
                    'branchId': branch_id,
                    'branchName': branch_name,
                    'status': 'active',
                    'expiresAt': expires,
                    'createdAt': now,
                },
            }
        finally:
            conn.close()


def handle_list_invites(user: dict) -> tuple[int, dict]:
    if user['role'] != 'admin':
        return 403, {'status': 'error', 'message': 'Akses ditolak. Hanya Admin boleh melihat senarai jemputan.'}
    with DB_LOCK:
        conn = _get_conn()
        try:
            rows = conn.execute(
                """
                SELECT i.*, u_c.full_name AS created_by_name, u_u.email AS used_by_email
                FROM invites i
                LEFT JOIN users u_c ON u_c.id = i.created_by
                LEFT JOIN users u_u ON u_u.id = i.used_by
                ORDER BY i.id DESC
                """
            ).fetchall()
            invites = [
                {
                    'id': r['id'],
                    'code': r['code'],
                    'role': r['role'],
                    'targetEmail': r['target_email'] or '',
                    'targetName': r['target_name'] or '',
                    'positionTitle': r['position_title'] or '',
                    'branchId': r['branch_id'] or '',
                    'branchName': r['branch_name'] or '',
                    'status': r['status'],
                    'createdByName': r['created_by_name'] or '',
                    'usedByEmail': r['used_by_email'] or '',
                    'usedAt': r['used_at'] or '',
                    'expiresAt': r['expires_at'],
                    'createdAt': r['created_at'],
                }
                for r in rows
            ]
            return 200, {'status': 'ok', 'invites': invites}
        finally:
            conn.close()


def handle_revoke_invite(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] != 'admin':
        return 403, {'status': 'error', 'message': 'Akses ditolak.'}
    invite_id = int(data.get('inviteId', 0))
    with DB_LOCK:
        conn = _get_conn()
        try:
            conn.execute("UPDATE invites SET status = 'revoked' WHERE id = ? AND status = 'active'", (invite_id,))
            conn.commit()
            return 200, {'status': 'ok'}
        finally:
            conn.close()


def handle_invite_info(code: str) -> tuple[int, dict]:
    code = str(code or '').strip().upper()
    if not code:
        return 400, {'status': 'error', 'message': 'Kod jemputan diperlukan.'}
    with DB_LOCK:
        conn = _get_conn()
        try:
            inv = conn.execute('SELECT * FROM invites WHERE code = ?', (code,)).fetchone()
            if not inv:
                return 404, {'status': 'error', 'message': 'Kod jemputan tidak ditemui.'}
            if inv['status'] != 'active':
                return 410, {'status': 'error', 'message': f'Kod jemputan ini tidak lagi aktif (status: {inv["status"]}).'}
            if inv['expires_at'] < _now_iso():
                return 410, {'status': 'error', 'message': 'Kod jemputan ini telah tamat tempoh.'}
            return 200, {
                'status': 'ok',
                'invite': {
                    'code': inv['code'],
                    'role': inv['role'],
                    'targetEmail': inv['target_email'] or '',
                    'targetName': inv['target_name'] or '',
                    'positionTitle': inv['position_title'] or '',
                    'branchId': inv['branch_id'] or '',
                    'branchName': inv['branch_name'] or '',
                    'expiresAt': inv['expires_at'],
                },
            }
        finally:
            conn.close()


def handle_accept_invite(data: dict) -> tuple[int, dict]:
    code = str(data.get('code', '')).strip().upper()
    email = str(data.get('email', '')).strip().lower()
    full_name = str(data.get('fullName', '')).strip()
    password = str(data.get('password', ''))

    if not code or not email or not full_name or len(password) < 6:
        return 400, {'status': 'error', 'message': 'Sila lengkapkan kod jemputan, nama penuh, emel dan kata laluan (minimum 6 aksara).'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            inv = conn.execute('SELECT * FROM invites WHERE code = ?', (code,)).fetchone()
            if not inv:
                return 404, {'status': 'error', 'message': 'Kod jemputan tidak sah.'}
            if inv['status'] != 'active':
                return 410, {'status': 'error', 'message': 'Kod jemputan ini telah digunakan atau dibatalkan.'}
            if inv['expires_at'] < _now_iso():
                return 410, {'status': 'error', 'message': 'Kod jemputan ini telah tamat tempoh.'}
            if inv['target_email'] and inv['target_email'].lower() != email:
                return 403, {'status': 'error', 'message': f'Kod jemputan ini dikhaskan untuk emel {inv["target_email"]} sahaja.'}

            existing = conn.execute('SELECT id FROM users WHERE email = ?', (email,)).fetchone()
            if existing:
                return 409, {'status': 'error', 'message': 'Emel ini sudah mempunyai akaun. Sila log masuk.'}

            now = _now_iso()
            cur = conn.execute(
                """
                INSERT INTO users (email, password_hash, full_name, role, position_title, branch_id, branch_name, is_active, invited_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (
                    email,
                    _hash_password(password),
                    full_name,
                    inv['role'],
                    inv['position_title'] or '',
                    inv['branch_id'] or '',
                    inv['branch_name'] or '',
                    inv['created_by'],
                    now,
                    now,
                ),
            )
            new_uid = cur.lastrowid
            conn.execute(
                "UPDATE invites SET status = 'used', used_by = ?, used_at = ? WHERE id = ?",
                (new_uid, now, inv['id']),
            )
            token = _create_session(conn, new_uid)
            user_row = conn.execute('SELECT * FROM users WHERE id = ?', (new_uid,)).fetchone()
            conn.commit()
            return 200, {
                'status': 'ok',
                'token': token,
                'user': _serialize_user(user_row),
            }
        finally:
            conn.close()


# ============================================================
# USER MANAGEMENT (ADMIN ONLY)
# ============================================================

def handle_list_users(user: dict) -> tuple[int, dict]:
    if user['role'] != 'admin':
        return 403, {'status': 'error', 'message': 'Hanya Admin boleh menguruskan akaun pengguna.'}
    with DB_LOCK:
        conn = _get_conn()
        try:
            rows = conn.execute(
                """
                SELECT * FROM users
                WHERE role IN ('admin', 'presiden', 'mt', 'ydp')
                ORDER BY CASE role
                    WHEN 'admin' THEN 1
                    WHEN 'presiden' THEN 2
                    WHEN 'mt' THEN 3
                    WHEN 'ydp' THEN 4
                    ELSE 5
                END, id ASC
                """
            ).fetchall()
            return 200, {'status': 'ok', 'users': [_serialize_user(r) for r in rows]}
        finally:
            conn.close()


def handle_toggle_user(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] != 'admin':
        return 403, {'status': 'error', 'message': 'Hanya Admin boleh mengaktifkan/menyahaktifkan akaun.'}
    target_id = int(data.get('userId', 0))
    if target_id == user['id']:
        return 400, {'status': 'error', 'message': 'Anda tidak boleh menyahaktifkan akaun anda sendiri.'}
    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute('SELECT is_active FROM users WHERE id = ?', (target_id,)).fetchone()
            if not row:
                return 404, {'status': 'error', 'message': 'Akaun tidak ditemui.'}
            new_state = 0 if row['is_active'] else 1
            conn.execute('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', (new_state, _now_iso(), target_id))
            if new_state == 0:
                conn.execute('DELETE FROM sessions WHERE user_id = ?', (target_id,))
            conn.commit()
            return 200, {'status': 'ok', 'isActive': bool(new_state)}
        finally:
            conn.close()


# ============================================================
# ANAK SELANGOR REGISTRATION, PROFILE & BRANCH APPROVAL
# ============================================================

def handle_register_student(data: dict) -> tuple[int, dict]:
    full_name = str(data.get('fullName', '')).strip()
    email = str(data.get('email', '')).strip().lower()
    password = str(data.get('password', ''))
    ic_number = str(data.get('icNumber', '')).strip()
    matric_number = str(data.get('matricNumber', '')).strip().upper()
    phone = str(data.get('phone', '')).strip()
    daerah = str(data.get('daerahSelangor', '')).strip()
    branch_id = str(data.get('branchId', '')).strip().lower()
    branch_name = str(data.get('branchName', '')).strip()
    faculty = str(data.get('faculty', '')).strip()
    course = str(data.get('course', '')).strip()
    study_level = str(data.get('studyLevel', '')).strip()
    study_year = str(data.get('studyYear', '')).strip()
    current_address = str(data.get('currentAddress', '')).strip()

    required = [
        (full_name, 'Nama penuh'),
        (email, 'Emel'),
        (ic_number, 'No. Kad Pengenalan'),
        (matric_number, 'No. Matrik'),
        (phone, 'No. Telefon'),
        (daerah, 'Daerah Asal Selangor'),
        (branch_id, 'Cawangan / Universiti'),
        (branch_name, 'Nama Cawangan'),
        (faculty, 'Fakulti'),
        (course, 'Program / Kursus'),
        (study_level, 'Peringkat Pengajian'),
        (study_year, 'Tahun Pengajian'),
    ]
    for val, label in required:
        if not val:
            return 400, {'status': 'error', 'message': f'Sila lengkapkan ruangan {label}.'}
    if len(password) < 6:
        return 400, {'status': 'error', 'message': 'Kata laluan mesti sekurang-kurangnya 6 aksara.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            if conn.execute('SELECT id FROM users WHERE email = ?', (email,)).fetchone():
                return 409, {'status': 'error', 'message': 'Emel ini sudah berdaftar. Sila log masuk ke akaun Anak Selangor anda.'}

            now = _now_iso()
            cur = conn.execute(
                """
                INSERT INTO users (email, password_hash, full_name, role, position_title, branch_id, branch_name, is_active, created_at, updated_at)
                VALUES (?, ?, ?, 'pelajar', 'Mahasiswa Anak Selangor', ?, ?, 1, ?, ?)
                """,
                (email, _hash_password(password), full_name, branch_id, branch_name, now, now),
            )
            uid = cur.lastrowid

            year_str = datetime.datetime.now().strftime('%Y')
            count_row = conn.execute('SELECT COUNT(*) AS c FROM student_profiles').fetchone()
            seq = (count_row['c'] if count_row else 0) + 1
            member_code = f'AS-{year_str}-{seq:04d}-{secrets.token_hex(2).upper()}'

            conn.execute(
                """
                INSERT INTO student_profiles (
                    user_id, member_code, ic_number, matric_number, phone, daerah_selangor,
                    branch_id, branch_name, faculty, course, study_level, study_year,
                    current_address, approval_status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
                """,
                (
                    uid, member_code, ic_number, matric_number, phone, daerah,
                    branch_id, branch_name, faculty, course, study_level, study_year,
                    current_address, now, now,
                ),
            )
            token = _create_session(conn, uid)
            user_row = conn.execute('SELECT * FROM users WHERE id = ?', (uid,)).fetchone()
            p_row = conn.execute(
                """
                SELECT sp.*, u.full_name, u.email
                FROM student_profiles sp
                JOIN users u ON u.id = sp.user_id
                WHERE sp.user_id = ?
                """,
                (uid,),
            ).fetchone()
            conn.commit()
            return 200, {
                'status': 'ok',
                'message': f'Pendaftaran berjaya! Permohonan anda telah dihantar kepada YDP {branch_name} untuk pengesahan.',
                'token': token,
                'user': _serialize_user(user_row),
                'studentProfile': _serialize_student(p_row),
            }
        finally:
            conn.close()


def handle_update_student_profile(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] != 'pelajar':
        return 403, {'status': 'error', 'message': 'Endpoint ini khusus untuk akaun Anak Selangor.'}

    full_name = str(data.get('fullName', '')).strip()
    phone = str(data.get('phone', '')).strip()
    matric_number = str(data.get('matricNumber', '')).strip().upper()
    daerah = str(data.get('daerahSelangor', '')).strip()
    branch_id = str(data.get('branchId', '')).strip().lower()
    branch_name = str(data.get('branchName', '')).strip()
    faculty = str(data.get('faculty', '')).strip()
    course = str(data.get('course', '')).strip()
    study_level = str(data.get('studyLevel', '')).strip()
    study_year = str(data.get('studyYear', '')).strip()
    current_address = str(data.get('currentAddress', '')).strip()

    if not full_name or not phone or not matric_number or not branch_id or not branch_name:
        return 400, {'status': 'error', 'message': 'Sila lengkapkan maklumat wajib profil anda.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            existing = conn.execute('SELECT * FROM student_profiles WHERE user_id = ?', (user['id'],)).fetchone()
            if not existing:
                return 404, {'status': 'error', 'message': 'Profil pelajar tidak ditemui.'}

            now = _now_iso()
            branch_changed = (existing['branch_id'] != branch_id)
            was_rejected = (existing['approval_status'] == 'rejected')

            new_status = existing['approval_status']
            review_note = existing['review_note']
            if branch_changed or was_rejected:
                new_status = 'pending'
                review_note = ''

            conn.execute(
                'UPDATE users SET full_name = ?, branch_id = ?, branch_name = ?, updated_at = ? WHERE id = ?',
                (full_name, branch_id, branch_name, now, user['id']),
            )
            conn.execute(
                """
                UPDATE student_profiles
                SET matric_number = ?, phone = ?, daerah_selangor = ?, branch_id = ?, branch_name = ?,
                    faculty = ?, course = ?, study_level = ?, study_year = ?, current_address = ?,
                    approval_status = ?, review_note = ?, updated_at = ?
                WHERE user_id = ?
                """,
                (
                    matric_number, phone, daerah, branch_id, branch_name,
                    faculty, course, study_level, study_year, current_address,
                    new_status, review_note, now, user['id'],
                ),
            )
            user_row = conn.execute('SELECT * FROM users WHERE id = ?', (user['id'],)).fetchone()
            p_row = conn.execute(
                """
                SELECT sp.*, u.full_name, u.email
                FROM student_profiles sp
                JOIN users u ON u.id = sp.user_id
                WHERE sp.user_id = ?
                """,
                (user['id'],),
            ).fetchone()
            conn.commit()
            msg = 'Profil berjaya dikemaskini.'
            if branch_changed or was_rejected:
                msg = f'Profil dikemaskini dan dihantar semula kepada YDP {branch_name} untuk pengesahan.'
            return 200, {
                'status': 'ok',
                'message': msg,
                'user': _serialize_user(user_row),
                'studentProfile': _serialize_student(p_row),
            }
        finally:
            conn.close()


def handle_list_students(user: dict, qs: dict) -> tuple[int, dict]:
    if user['role'] not in VALID_ADMIN_ROLES:
        return 403, {'status': 'error', 'message': 'Akses ditolak.'}

    status_filter = (qs.get('status', [''])[0] or '').strip().lower()
    branch_filter = (qs.get('branch', [''])[0] or '').strip().lower()
    search = (qs.get('q', [''])[0] or '').strip().lower()

    clauses = []
    params = []

    if user['role'] == 'ydp':
        clauses.append('sp.branch_id = ?')
        params.append(user['branch_id'])
    elif branch_filter and branch_filter != 'all':
        clauses.append('sp.branch_id = ?')
        params.append(branch_filter)

    if status_filter in ('pending', 'approved', 'rejected'):
        clauses.append('sp.approval_status = ?')
        params.append(status_filter)

    if search:
        clauses.append(
            '(LOWER(u.full_name) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(sp.matric_number) LIKE ? OR LOWER(sp.ic_number) LIKE ? OR LOWER(sp.daerah_selangor) LIKE ? OR LOWER(sp.branch_name) LIKE ?)'
        )
        like = f'%{search}%'
        params.extend([like, like, like, like, like, like])

    where_sql = ('WHERE ' + ' AND '.join(clauses)) if clauses else ''
    with DB_LOCK:
        conn = _get_conn()
        try:
            rows = conn.execute(
                f"""
                SELECT sp.*, u.full_name, u.email
                FROM student_profiles sp
                JOIN users u ON u.id = sp.user_id
                {where_sql}
                ORDER BY CASE sp.approval_status WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, sp.id DESC
                """,
                params,
            ).fetchall()
            return 200, {'status': 'ok', 'students': [_serialize_student(r) for r in rows]}
        finally:
            conn.close()


def handle_review_student(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] not in ('ydp', 'admin'):
        return 403, {'status': 'error', 'message': 'Hanya YDP Cawangan (atau Admin) boleh mengesahkan pendaftaran pelajar.'}

    student_id = int(data.get('studentId', 0))
    decision = str(data.get('decision', '')).strip().lower()
    note = str(data.get('note', '')).strip()

    if decision not in ('approved', 'rejected'):
        return 400, {'status': 'error', 'message': 'Keputusan tidak sah (pilih approved atau rejected).'}
    if decision == 'rejected' and not note:
        return 400, {'status': 'error', 'message': 'Sila nyatakan sebab penolakan supaya pelajar boleh membetulkan maklumat.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            sp = conn.execute('SELECT * FROM student_profiles WHERE id = ?', (student_id,)).fetchone()
            if not sp:
                return 404, {'status': 'error', 'message': 'Rekod pelajar tidak ditemui.'}
            if user['role'] == 'ydp' and sp['branch_id'] != user['branch_id']:
                return 403, {'status': 'error', 'message': 'Anda hanya boleh mengesahkan pelajar bagi cawangan anda sendiri.'}

            now = _now_iso()
            reviewer_label = f"{user['full_name']} ({user['position_title'] or user['role'].upper()})"
            conn.execute(
                """
                UPDATE student_profiles
                SET approval_status = ?, reviewed_by = ?, reviewed_by_name = ?, review_note = ?, reviewed_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (decision, user['id'], reviewer_label, note, now, now, student_id),
            )
            conn.commit()
            return 200, {'status': 'ok', 'approvalStatus': decision}
        finally:
            conn.close()


def handle_export_students_csv(user: dict, qs: dict) -> tuple[int, bytes, str]:
    status_code, payload = handle_list_students(user, qs)
    if status_code != 200:
        return status_code, b'', ''

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        'Kod Ahli', 'Nama Penuh', 'Emel', 'No. IC', 'No. Matrik', 'No. Telefon',
        'Daerah Asal Selangor', 'Cawangan / IPT', 'Fakulti', 'Kursus',
        'Peringkat', 'Tahun', 'Status Pengesahan', 'Disahkan Oleh', 'Catatan', 'Tarikh Daftar',
    ])
    for s in payload['students']:
        writer.writerow([
            s['memberCode'], s['fullName'], s['email'], s['icNumber'], s['matricNumber'], s['phone'],
            s['daerahSelangor'], s['branchName'], s['faculty'], s['course'],
            s['studyLevel'], s['studyYear'], s['approvalStatus'].upper(), s['reviewedByName'], s['reviewNote'], s['createdAt'],
        ])
    csv_bytes = ('\ufeff' + buf.getvalue()).encode('utf-8')
    filename = f"Data-Anak-Selangor-PERMAS-{datetime.datetime.now().strftime('%Y%m%d')}.csv"
    return 200, csv_bytes, filename


# ============================================================
# KERTAS KERJA KOLABORASI (YDP SUBMIT -> MT VIEW -> PRESIDEN APPROVE/REJECT)
# ============================================================

def handle_list_proposals(user: dict, qs: dict) -> tuple[int, dict]:
    if user['role'] not in VALID_ADMIN_ROLES:
        return 403, {'status': 'error', 'message': 'Akses ditolak.'}

    status_filter = (qs.get('status', [''])[0] or '').strip().lower()
    clauses = []
    params = []

    if user['role'] == 'ydp':
        clauses.append('branch_id = ?')
        params.append(user['branch_id'])

    if status_filter in ('pending', 'approved', 'rejected'):
        clauses.append('status = ?')
        params.append(status_filter)

    where_sql = ('WHERE ' + ' AND '.join(clauses)) if clauses else ''
    with DB_LOCK:
        conn = _get_conn()
        try:
            rows = conn.execute(
                f"""
                SELECT * FROM proposals
                {where_sql}
                ORDER BY CASE status WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, id DESC
                """,
                params,
            ).fetchall()
            return 200, {'status': 'ok', 'proposals': [_serialize_proposal(r) for r in rows]}
        finally:
            conn.close()


def handle_create_proposal(user: dict, data: dict) -> tuple[int, dict]:
    if user['role'] != 'ydp':
        return 403, {'status': 'error', 'message': 'Hanya YDP Cawangan dibenarkan menghantar Kertas Kerja Kolaborasi.'}

    title = str(data.get('title', '')).strip()
    category = str(data.get('category', '')).strip()
    proposed_date = str(data.get('proposedDate', '')).strip()
    venue = str(data.get('venue', '')).strip()
    summary = str(data.get('summary', '')).strip()
    collab_needs = str(data.get('collabNeeds', '')).strip()
    external_link = str(data.get('externalLink', '')).strip()

    try:
        expected_participants = int(data.get('expectedParticipants') or 0)
    except Exception:
        expected_participants = 0
    try:
        budget_rm = float(data.get('budgetRm') or 0)
    except Exception:
        budget_rm = 0.0

    if not title or not category or not proposed_date or not venue or not summary:
        return 400, {'status': 'error', 'message': 'Sila lengkapkan tajuk, kategori, tarikh cadangan, lokasi dan ringkasan program.'}

    attachment_name = ''
    attachment_path = ''
    file_data_url = str(data.get('attachmentDataUrl', '')).strip()
    raw_file_name = str(data.get('attachmentName', '')).strip()

    if file_data_url and raw_file_name:
        if ',' not in file_data_url:
            return 400, {'status': 'error', 'message': 'Format lampiran fail tidak sah.'}
        b64_part = file_data_url.split(',', 1)[1]
        try:
            file_bytes = base64.b64decode(b64_part)
        except Exception:
            return 400, {'status': 'error', 'message': 'Fail lampiran gagal dibaca.'}
        if len(file_bytes) > MAX_UPLOAD_BYTES:
            return 400, {'status': 'error', 'message': 'Saiz fail melebihi had maksimum 10MB.'}

        safe_name = re.sub(r'[^a-zA-Z0-9._-]+', '_', os.path.basename(raw_file_name))
        ext = os.path.splitext(safe_name)[1].lower()
        if ext not in ('.pdf', '.doc', '.docx', '.ppt', '.pptx', '.png', '.jpg', '.jpeg'):
            return 400, {'status': 'error', 'message': 'Format fail dibenarkan: PDF, DOC/DOCX, PPT/PPTX, PNG/JPG sahaja.'}

        os.makedirs(UPLOADS_DIR, exist_ok=True)
        unique_file = f"{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(4)}_{safe_name}"
        full_path = os.path.join(UPLOADS_DIR, unique_file)
        with open(full_path, 'wb') as f:
            f.write(file_bytes)
        attachment_name = safe_name
        attachment_path = unique_file

    with DB_LOCK:
        conn = _get_conn()
        try:
            now = _now_iso()
            year_str = datetime.datetime.now().strftime('%Y')
            count_row = conn.execute('SELECT COUNT(*) AS c FROM proposals').fetchone()
            seq = (count_row['c'] if count_row else 0) + 1
            ref_code = f'KK-{year_str}-{seq:04d}'

            cur = conn.execute(
                """
                INSERT INTO proposals (
                    ref_code, title, category, branch_id, branch_name,
                    submitted_by, submitted_by_name, proposed_date, venue,
                    expected_participants, budget_rm, collab_needs, summary,
                    attachment_name, attachment_path, external_link,
                    status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
                """,
                (
                    ref_code, title, category, user['branch_id'], user['branch_name'],
                    user['id'], user['full_name'], proposed_date, venue,
                    expected_participants, budget_rm, collab_needs, summary,
                    attachment_name, attachment_path, external_link,
                    now, now,
                ),
            )
            pid = cur.lastrowid
            row = conn.execute('SELECT * FROM proposals WHERE id = ?', (pid,)).fetchone()
            conn.commit()
            return 200, {'status': 'ok', 'proposal': _serialize_proposal(row)}
        finally:
            conn.close()


def handle_decide_proposal(user: dict, data: dict) -> tuple[int, dict]:
    # STRICT RULE: ONLY PRESIDEN can approve/reject Kertas Kerja!
    if user['role'] != 'presiden':
        return 403, {
            'status': 'error',
            'message': 'Hanya Presiden PERMAS Nasional sahaja yang mempunyai kuasa meluluskan atau menolak Kertas Kerja Kolaborasi.',
        }

    proposal_id = int(data.get('proposalId', 0))
    decision = str(data.get('decision', '')).strip().lower()
    note = str(data.get('decisionNote', '')).strip()

    if decision not in ('approved', 'rejected'):
        return 400, {'status': 'error', 'message': 'Keputusan tidak sah (pilih approved atau rejected).'}
    if not note:
        return 400, {'status': 'error', 'message': 'Sila masukkan nota / sebab keputusan kelulusan atau penolakan.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute('SELECT * FROM proposals WHERE id = ?', (proposal_id,)).fetchone()
            if not row:
                return 404, {'status': 'error', 'message': 'Kertas kerja tidak ditemui.'}
            now = _now_iso()
            decider_label = f"{user['full_name']} (Presiden PERMAS Nasional)"
            conn.execute(
                """
                UPDATE proposals
                SET status = ?, decision_note = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (decision, note, user['id'], decider_label, now, now, proposal_id),
            )
            updated = conn.execute('SELECT * FROM proposals WHERE id = ?', (proposal_id,)).fetchone()
            conn.commit()
            return 200, {'status': 'ok', 'proposal': _serialize_proposal(updated)}
        finally:
            conn.close()


def handle_download_proposal(user: dict, proposal_id: int) -> tuple[int, bytes, str]:
    if user['role'] not in VALID_ADMIN_ROLES:
        return 403, b'', ''
    with DB_LOCK:
        conn = _get_conn()
        try:
            row = conn.execute('SELECT * FROM proposals WHERE id = ?', (proposal_id,)).fetchone()
            if not row or not row['attachment_path']:
                return 404, b'', ''
            if user['role'] == 'ydp' and row['branch_id'] != user['branch_id']:
                return 403, b'', ''
            file_path = os.path.join(UPLOADS_DIR, os.path.basename(row['attachment_path']))
            if not os.path.isfile(file_path):
                return 404, b'', ''
            with open(file_path, 'rb') as f:
                content = f.read()
            return 200, content, row['attachment_name'] or os.path.basename(file_path)
        finally:
            conn.close()


# ============================================================
# DASHBOARD SUMMARY METRICS
# ============================================================

def handle_dashboard(user: dict) -> tuple[int, dict]:
    if user['role'] not in VALID_ADMIN_ROLES:
        return 403, {'status': 'error', 'message': 'Akses ditolak.'}

    with DB_LOCK:
        conn = _get_conn()
        try:
            is_ydp = user['role'] == 'ydp'
            b_clause = 'WHERE branch_id = ?' if is_ydp else ''
            b_params = [user['branch_id']] if is_ydp else []

            st_rows = conn.execute(
                f'SELECT approval_status, COUNT(*) AS c FROM student_profiles {b_clause} GROUP BY approval_status',
                b_params,
            ).fetchall()
            st_counts = {'pending': 0, 'approved': 0, 'rejected': 0}
            for r in st_rows:
                st_counts[r['approval_status']] = r['c']
            st_total = sum(st_counts.values())

            pr_rows = conn.execute(
                f'SELECT status, COUNT(*) AS c FROM proposals {b_clause} GROUP BY status',
                b_params,
            ).fetchall()
            pr_counts = {'pending': 0, 'approved': 0, 'rejected': 0}
            for r in pr_rows:
                pr_counts[r['status']] = r['c']
            pr_total = sum(pr_counts.values())

            daerah_rows = conn.execute(
                f"SELECT daerah_selangor, COUNT(*) AS c FROM student_profiles {b_clause} GROUP BY daerah_selangor ORDER BY c DESC",
                b_params,
            ).fetchall()
            branch_rows = []
            if not is_ydp:
                branch_rows = conn.execute(
                    """
                    SELECT branch_id, branch_name,
                           COUNT(*) AS total,
                           SUM(CASE WHEN approval_status = 'approved' THEN 1 ELSE 0 END) AS approved,
                           SUM(CASE WHEN approval_status = 'pending' THEN 1 ELSE 0 END) AS pending
                    FROM student_profiles
                    GROUP BY branch_id, branch_name
                    ORDER BY total DESC
                    """
                ).fetchall()

            active_invites = 0
            admin_users_count = 0
            if user['role'] == 'admin':
                active_invites = conn.execute("SELECT COUNT(*) AS c FROM invites WHERE status = 'active'").fetchone()['c']
                admin_users_count = conn.execute("SELECT COUNT(*) AS c FROM users WHERE role IN ('admin','presiden','mt','ydp') AND is_active = 1").fetchone()['c']

            return 200, {
                'status': 'ok',
                'stats': {
                    'students': {'total': st_total, **st_counts},
                    'proposals': {'total': pr_total, **pr_counts},
                    'activeInvites': active_invites,
                    'adminUsers': admin_users_count,
                    'byDaerah': [{'daerah': r['daerah_selangor'], 'count': r['c']} for r in daerah_rows],
                    'byBranch': [
                        {
                            'branchId': r['branch_id'],
                            'branchName': r['branch_name'],
                            'total': r['total'],
                            'approved': r['approved'],
                            'pending': r['pending'],
                        }
                        for r in branch_rows
                    ],
                },
            }
        finally:
            conn.close()
