// PERMAS Nasional - Portal Pentadbiran, Pendaftaran Anak Selangor & Kertas Kerja Kolaborasi

const TOKEN_KEY = 'permas_portal_token';
let CURRENT_USER = null;
let CURRENT_STUDENT_PROFILE = null;
let ALL_BRANCHES = [];

const ROLE_META = {
  admin: { label: 'Pentadbir (Admin)', badgeClass: 'bg-red-500/20 text-red-300 border border-red-500/40' },
  presiden: { label: 'Presiden PERMAS', badgeClass: 'bg-amber-500/20 text-amber-300 border border-amber-400/50' },
  mt: { label: 'Majlis Tertinggi PERMAS', badgeClass: 'bg-indigo-500/20 text-indigo-300 border border-indigo-400/40' },
  ydp: { label: 'YDP Cawangan', badgeClass: 'bg-sky-500/20 text-sky-300 border border-sky-400/40' },
  pelajar: { label: 'Anak Selangor', badgeClass: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40' },
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

function showToast(msg, type = 'success') {
  const el = document.getElementById('portal-toast');
  const styles = {
    success: 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200',
    error: 'bg-red-950/95 border-red-500/50 text-red-200',
    info: 'bg-slate-900/95 border-amber-500/50 text-amber-200',
  };
  el.className = `fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl shadow-2xl border text-sm font-semibold transition-all ${styles[type] || styles.info}`;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

async function apiFetch(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(path, Object.assign({}, options, { headers }));
  const data = await res.json().catch(() => ({ status: 'error', message: 'Respons pelayan tidak sah.' }));
  if (res.status === 401 && token && !path.endsWith('/login')) {
    setToken('');
    CURRENT_USER = null;
    renderAuthView();
  }
  return { ok: res.ok, status: res.status, data };
}

function buildBranchList() {
  const raw = (typeof PERMAS_DATA !== 'undefined' && Array.isArray(PERMAS_DATA.campusBranches))
    ? PERMAS_DATA.campusBranches
    : [];
  ALL_BRANCHES = raw.map((b) => ({
    id: b.id,
    label: `${b.code} — ${b.university}`,
    shortLabel: b.code,
  }));
  // Fallback extra option for other IPTA/IPTS
  if (!ALL_BRANCHES.some((b) => b.id === 'ipts-lain')) {
    ALL_BRANCHES.push({ id: 'ipts-lain', label: 'PERMAS IPTS / Politeknik / Kolej Lain', shortLabel: 'IPTS / Lain-lain' });
  }

  const populate = (selectId, includeAll = false, placeholder = '-- Pilih Cawangan / Universiti --') => {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.innerHTML = includeAll
      ? '<option value="all">Semua Cawangan / IPT</option>'
      : `<option value="">${placeholder}</option>`;
    ALL_BRANCHES.forEach((b) => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.label;
      sel.appendChild(opt);
    });
  };

  populate('reg-branch');
  populate('prof-branch');
  populate('new-inv-branch');
  populate('filter-student-branch', true);
}

function getBranchLabel(branchId) {
  const found = ALL_BRANCHES.find((b) => b.id === branchId);
  return found ? found.label : branchId;
}

// ============================================================
// AUTH VIEW & TABS
// ============================================================

function switchAuthTab(tab) {
  ['login', 'register', 'invite'].forEach((t) => {
    const btn = document.getElementById(`auth-tab-${t}`);
    const panel = document.getElementById(`auth-panel-${t}`);
    const isActive = t === tab;
    if (btn) btn.classList.toggle('active', isActive);
    if (panel) panel.classList.toggle('hidden', !isActive);
  });
}

function renderAuthView() {
  document.getElementById('auth-view').classList.remove('hidden');
  document.getElementById('app-view').classList.add('hidden');
}

function renderAppView() {
  document.getElementById('auth-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');

  const meta = ROLE_META[CURRENT_USER.role] || ROLE_META.pelajar;
  document.getElementById('user-avatar').textContent = (CURRENT_USER.fullName || 'P').charAt(0).toUpperCase();
  document.getElementById('user-name').textContent = CURRENT_USER.fullName;
  const badge = document.getElementById('user-role-badge');
  badge.textContent = meta.label;
  badge.className = `px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider ${meta.badgeClass}`;
  document.getElementById('user-subtitle').textContent = [
    CURRENT_USER.positionTitle,
    CURRENT_USER.branchName,
    CURRENT_USER.email,
  ].filter(Boolean).join(' • ');

  if (CURRENT_USER.role === 'pelajar') {
    document.getElementById('student-workspace').classList.remove('hidden');
    document.getElementById('admin-workspace').classList.add('hidden');
    renderStudentWorkspace();
  } else {
    document.getElementById('student-workspace').classList.add('hidden');
    document.getElementById('admin-workspace').classList.remove('hidden');
    setupAdminWorkspaceForRole();
  }
}

// ============================================================
// STUDENT (ANAK SELANGOR) WORKSPACE
// ============================================================

function renderStudentWorkspace() {
  const sp = CURRENT_STUDENT_PROFILE;
  if (!sp) return;

  const banner = document.getElementById('student-status-banner');
  const pill = document.getElementById('card-status-pill');

  if (sp.approvalStatus === 'approved') {
    banner.className = 'rounded-2xl p-5 border bg-emerald-950/60 border-emerald-500/40 text-emerald-100';
    banner.innerHTML = `
      <div class="font-heading font-black text-base text-emerald-300">Status Disahkan: Mahasiswa Anak Selangor Sah</div>
      <p class="text-xs text-emerald-100/90 mt-1">Pendaftaran anda di <strong>${escapeHtml(sp.branchName)}</strong> telah disahkan oleh <strong>${escapeHtml(sp.reviewedByName || 'YDP Cawangan')}</strong>.${sp.reviewNote ? ` Catatan: "${escapeHtml(sp.reviewNote)}"` : ''}</p>
    `;
    pill.textContent = 'DISAHKAN';
    pill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-400/40';
  } else if (sp.approvalStatus === 'rejected') {
    banner.className = 'rounded-2xl p-5 border bg-red-950/60 border-red-500/40 text-red-100';
    banner.innerHTML = `
      <div class="font-heading font-black text-base text-red-300">Permohonan Pengesahan Ditolak oleh Cawangan</div>
      <p class="text-xs text-red-100/90 mt-1"><strong>Sebab:</strong> ${escapeHtml(sp.reviewNote || 'Maklumat pelajar tidak dapat disahkan.')}</p>
      <p class="text-xs text-amber-300 mt-1.5">Sila semak &amp; kemaskini maklumat profil di bawah (cth: No. Matrik atau Cawangan) dan simpan untuk menghantar permohonan pengesahan semula.</p>
    `;
    pill.textContent = 'DITOLAK';
    pill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-red-500/20 text-red-300 border border-red-400/40';
  } else {
    banner.className = 'rounded-2xl p-5 border bg-amber-950/50 border-amber-500/40 text-amber-100';
    banner.innerHTML = `
      <div class="font-heading font-black text-base text-amber-300">Menunggu Pengesahan YDP Cawangan</div>
      <p class="text-xs text-amber-100/90 mt-1">Permohonan anda sedang menunggu pengesahan daripada <strong>YDP ${escapeHtml(sp.branchName)}</strong> bagi mengesahkan anda merupakan pelajar berdaftar di kampus tersebut.</p>
    `;
    pill.textContent = 'MENUNGGU';
    pill.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-400/40';
  }

  document.getElementById('card-member-code').textContent = sp.memberCode;
  document.getElementById('card-name').textContent = sp.fullName || CURRENT_USER.fullName;
  document.getElementById('card-matric').textContent = sp.matricNumber;
  document.getElementById('card-branch').textContent = sp.branchName;
  document.getElementById('card-daerah').textContent = sp.daerahSelangor;
  document.getElementById('card-reviewer').textContent = sp.reviewedByName || 'Belum disahkan';

  document.getElementById('prof-fullname').value = sp.fullName || CURRENT_USER.fullName;
  document.getElementById('prof-matric').value = sp.matricNumber || '';
  document.getElementById('prof-phone').value = sp.phone || '';
  document.getElementById('prof-daerah').value = sp.daerahSelangor || 'Petaling';
  document.getElementById('prof-branch').value = sp.branchId || '';
  document.getElementById('prof-faculty').value = sp.faculty || '';
  document.getElementById('prof-course').value = sp.course || '';
  document.getElementById('prof-level').value = sp.studyLevel || 'Ijazah Sarjana Muda';
  document.getElementById('prof-year').value = sp.studyYear || 'Tahun 1';
  document.getElementById('prof-address').value = sp.currentAddress || '';
}

// ============================================================
// ADMIN / PRESIDEN / MT / YDP WORKSPACE
// ============================================================

function setupAdminWorkspaceForRole() {
  const role = CURRENT_USER.role;

  // Admin-only invites tab
  document.getElementById('ws-tab-invites').classList.toggle('hidden', role !== 'admin');

  // Branch filter on students tab (hidden for YDP since locked to own branch)
  document.getElementById('filter-student-branch').classList.toggle('hidden', role === 'ydp');

  // New proposal button (strictly YDP Cawangan)
  document.getElementById('btn-new-proposal').classList.toggle('hidden', role !== 'ydp');

  // Role guidance note on proposals tab
  const noteEl = document.getElementById('proposal-role-note');
  if (role === 'presiden') {
    noteEl.innerHTML = '<span class="text-amber-300 font-bold">Kuasa Presiden:</span> Anda boleh meluluskan atau menolak kertas kerja serta meletakkan nota sebab keputusan.';
  } else if (role === 'ydp') {
    noteEl.innerHTML = '<span class="text-sky-300 font-bold">YDP Cawangan:</span> Hantar kertas kerja kolaborasi dengan PERMAS Nasional &amp; pantau keputusan Presiden.';
  } else {
    noteEl.innerHTML = '<span class="text-indigo-300 font-bold">Mod Semakan:</span> Anda boleh melihat &amp; memuat turun semua kertas kerja. Keputusan kelulusan adalah kuasa eksklusif Presiden.';
  }

  switchWorkspaceTab('overview');
}

function switchWorkspaceTab(tab) {
  ['overview', 'students', 'proposals', 'invites'].forEach((t) => {
    const btn = document.getElementById(`ws-tab-${t}`);
    const panel = document.getElementById(`ws-panel-${t}`);
    const isActive = t === tab;
    if (btn) btn.classList.toggle('active', isActive);
    if (panel) panel.classList.toggle('hidden', !isActive);
  });

  if (tab === 'overview') loadDashboard();
  if (tab === 'students') loadStudents();
  if (tab === 'proposals') loadProposals();
  if (tab === 'invites' && CURRENT_USER.role === 'admin') {
    loadInvites();
    loadUsers();
  }
}

async function loadDashboard() {
  const { ok, data } = await apiFetch('/api/portal/dashboard');
  if (!ok) return;
  const s = data.stats;
  const isYdp = CURRENT_USER.role === 'ydp';

  const cards = [
    {
      label: isYdp ? 'Anak Selangor Cawangan' : 'Jumlah Anak Selangor Berdaftar',
      value: s.students.total,
      sub: `${s.students.approved} Disahkan • ${s.students.pending} Menunggu`,
      accent: 'text-amber-300',
    },
    {
      label: 'Permohonan Menunggu Sah',
      value: s.students.pending,
      sub: isYdp ? 'Perlu pengesahan anda' : 'Menunggu YDP Cawangan',
      accent: 'text-sky-300',
    },
    {
      label: 'Kertas Kerja Kolaborasi',
      value: s.proposals.total,
      sub: `${s.proposals.pending} Menunggu • ${s.proposals.approved} Diluluskan`,
      accent: 'text-emerald-300',
    },
  ];

  if (CURRENT_USER.role === 'admin') {
    cards.push({
      label: 'Akaun & Jemputan Pentadbiran',
      value: s.adminUsers,
      sub: `${s.activeInvites} jemputan aktif`,
      accent: 'text-red-300',
    });
  } else {
    cards.push({
      label: 'Kertas Kerja Diluluskan',
      value: s.proposals.approved,
      sub: `${s.proposals.rejected} Ditolak`,
      accent: 'text-indigo-300',
    });
  }

  document.getElementById('admin-kpi-grid').innerHTML = cards.map((c) => `
    <div class="portal-card rounded-2xl p-4 sm:p-5">
      <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400">${escapeHtml(c.label)}</div>
      <div class="font-heading text-3xl font-black ${c.accent} mt-1">${c.value}</div>
      <div class="text-xs text-slate-400 mt-1">${escapeHtml(c.sub)}</div>
    </div>
  `).join('');

  // Daerah breakdown
  const daerahEl = document.getElementById('overview-daerah-list');
  if (!s.byDaerah.length) {
    daerahEl.innerHTML = '<div class="text-slate-500 py-4">Belum ada data Anak Selangor didaftarkan.</div>';
  } else {
    const maxD = Math.max(...s.byDaerah.map((d) => d.count), 1);
    daerahEl.innerHTML = s.byDaerah.map((d) => {
      const pct = Math.round((d.count / maxD) * 100);
      return `
        <div>
          <div class="flex justify-between mb-1">
            <span class="font-semibold text-slate-200">${escapeHtml(d.daerah)}</span>
            <span class="font-mono text-amber-300 font-bold">${d.count} pelajar</span>
          </div>
          <div class="h-2 rounded-full bg-slate-800 overflow-hidden">
            <div class="h-full rounded-full bg-gradient-to-r from-red-600 to-amber-500" style="width:${pct}%"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  // Branch breakdown
  const rightTitle = document.getElementById('overview-right-title');
  const branchEl = document.getElementById('overview-branch-list');
  if (isYdp) {
    rightTitle.textContent = 'Ringkasan Cawangan Anda';
    branchEl.innerHTML = `
      <div class="rounded-xl bg-slate-900/70 border border-slate-800 p-4 space-y-2">
        <div class="font-bold text-white text-sm">${escapeHtml(CURRENT_USER.branchName)}</div>
        <div class="text-slate-400">Anak Selangor Disahkan: <strong class="text-emerald-300">${s.students.approved}</strong></div>
        <div class="text-slate-400">Menunggu Pengesahan Anda: <strong class="text-amber-300">${s.students.pending}</strong></div>
        <div class="text-slate-400">Kertas Kerja Dihantar: <strong class="text-sky-300">${s.proposals.total}</strong></div>
      </div>
    `;
  } else {
    rightTitle.textContent = 'Pecahan Mengikut Cawangan / IPT';
    if (!s.byBranch.length) {
      branchEl.innerHTML = '<div class="text-slate-500 py-4">Belum ada pendaftaran mengikut cawangan.</div>';
    } else {
      branchEl.innerHTML = s.byBranch.map((b) => `
        <div class="flex items-center justify-between gap-2 rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5">
          <div class="font-semibold text-slate-200 truncate">${escapeHtml(b.branchName)}</div>
          <div class="flex items-center gap-2 shrink-0 font-mono">
            <span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">${b.approved} sah</span>
            <span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">${b.pending} tunggu</span>
          </div>
        </div>
      `).join('');
    }
  }
}

// ============================================================
// STUDENTS LIST & BRANCH VERIFICATION
// ============================================================

async function loadStudents() {
  const q = document.getElementById('filter-student-q')?.value || '';
  const status = document.getElementById('filter-student-status')?.value || '';
  const branch = document.getElementById('filter-student-branch')?.value || '';

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (branch && branch !== 'all') params.set('branch', branch);

  const { ok, data } = await apiFetch(`/api/portal/students?${params.toString()}`);
  if (!ok) return;

  const container = document.getElementById('students-list-container');
  const canReview = CURRENT_USER.role === 'ydp' || CURRENT_USER.role === 'admin';

  if (!data.students.length) {
    container.innerHTML = `
      <div class="portal-card rounded-2xl p-8 text-center text-sm text-slate-400">
        Tiada rekod Anak Selangor ditemui untuk penapis ini.
      </div>
    `;
    return;
  }

  container.innerHTML = data.students.map((st) => {
    const statusBadge = {
      pending: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-400/40">MENUNGGU SAH</span>',
      approved: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">DISAHKAN</span>',
      rejected: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-500/20 text-red-300 border border-red-400/40">DITOLAK</span>',
    }[st.approvalStatus];

    const reviewButtons = canReview ? `
      <div class="flex flex-wrap gap-2 mt-3 sm:mt-0">
        ${st.approvalStatus !== 'approved' ? `<button onclick="openReviewStudentModal(${st.id}, 'approved', '${escapeHtml(st.fullName)}', '${escapeHtml(st.matricNumber)}')" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer">Sahkan Pelajar</button>` : ''}
        ${st.approvalStatus !== 'rejected' ? `<button onclick="openReviewStudentModal(${st.id}, 'rejected', '${escapeHtml(st.fullName)}', '${escapeHtml(st.matricNumber)}')" class="px-3.5 py-1.5 rounded-lg bg-red-800/80 hover:bg-red-700 text-red-100 text-xs font-bold cursor-pointer">Tolak</button>` : ''}
      </div>
    ` : '';

    return `
      <div class="portal-card rounded-2xl p-4 sm:p-5 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-heading font-bold text-base text-white">${escapeHtml(st.fullName)}</span>
              ${statusBadge}
              <span class="font-mono text-[11px] text-slate-400">${escapeHtml(st.memberCode)}</span>
            </div>
            <div class="text-xs text-amber-300 font-semibold mt-0.5">${escapeHtml(st.branchName)}</div>
          </div>
          ${reviewButtons}
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-800/80">
          <div><span class="text-slate-500 block">No. Matrik / IC</span><span class="font-mono text-slate-200">${escapeHtml(st.matricNumber)} / ${escapeHtml(st.icNumber)}</span></div>
          <div><span class="text-slate-500 block">Daerah Selangor</span><span class="text-slate-200">${escapeHtml(st.daerahSelangor)}</span></div>
          <div><span class="text-slate-500 block">Kursus &amp; Tahun</span><span class="text-slate-200">${escapeHtml(st.course)} (${escapeHtml(st.studyYear)})</span></div>
          <div><span class="text-slate-500 block">Hubungi</span><span class="text-slate-200">${escapeHtml(st.phone)} &bull; ${escapeHtml(st.email)}</span></div>
        </div>
        ${st.reviewedByName ? `<div class="text-[11px] text-slate-400 bg-slate-900/70 rounded-lg px-3 py-1.5">Disemak oleh <strong>${escapeHtml(st.reviewedByName)}</strong>${st.reviewNote ? ` — "${escapeHtml(st.reviewNote)}"` : ''}</div>` : ''}
      </div>
    `;
  }).join('');
}

function openReviewStudentModal(studentId, decision, fullName, matric) {
  document.getElementById('review-student-id').value = studentId;
  document.getElementById('review-student-decision').value = decision;
  document.getElementById('review-student-note').value = '';
  document.getElementById('review-student-note').required = (decision === 'rejected');
  document.getElementById('review-student-title').textContent = decision === 'approved' ? 'Sahkan Mahasiswa Anak Selangor' : 'Tolak Pendaftaran Pelajar';
  document.getElementById('review-student-info').innerHTML = `Pelajar: <strong class="text-white">${escapeHtml(fullName)}</strong> (No. Matrik: <span class="font-mono text-amber-300">${escapeHtml(matric)}</span>)`;
  const btn = document.getElementById('review-student-submit');
  btn.textContent = decision === 'approved' ? 'Sahkan Pelajar Ini' : 'Rekod Penolakan';
  btn.className = decision === 'approved'
    ? 'px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer'
    : 'px-5 py-2 rounded-xl bg-red-700 hover:bg-red-600 text-white font-bold text-xs cursor-pointer';
  openModal('modal-review-student');
}

function exportStudentsCsv() {
  const q = document.getElementById('filter-student-q')?.value || '';
  const status = document.getElementById('filter-student-status')?.value || '';
  const branch = document.getElementById('filter-student-branch')?.value || '';
  const params = new URLSearchParams({ token: getToken() });
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (branch && branch !== 'all') params.set('branch', branch);
  window.open(`/api/portal/students/export?${params.toString()}`, '_blank');
}

// ============================================================
// KERTAS KERJA KOLABORASI (YDP SUBMIT -> MT VIEW -> PRESIDEN DECIDE)
// ============================================================

async function loadProposals() {
  const status = document.getElementById('filter-proposal-status')?.value || '';
  const params = new URLSearchParams();
  if (status) params.set('status', status);

  const { ok, data } = await apiFetch(`/api/portal/proposals?${params.toString()}`);
  if (!ok) return;

  const container = document.getElementById('proposals-list-container');
  const isPresiden = CURRENT_USER.role === 'presiden';

  if (!data.proposals.length) {
    container.innerHTML = `
      <div class="portal-card rounded-2xl p-8 text-center text-sm text-slate-400">
        Tiada Kertas Kerja Kolaborasi ditemui buat masa ini.
      </div>
    `;
    return;
  }

  container.innerHTML = data.proposals.map((p) => {
    const statusBadge = {
      pending: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-400/40">MENUNGGU KEPUTUSAN PRESIDEN</span>',
      approved: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">DILULUSKAN PRESIDEN</span>',
      rejected: '<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-500/20 text-red-300 border border-red-400/40">DITOLAK PRESIDEN</span>',
    }[p.status];

    const downloadLink = p.hasAttachment
      ? `<a href="/api/portal/proposals/download?id=${p.id}&token=${encodeURIComponent(getToken())}" target="_blank" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-amber-300">Muat Turun Lampiran (${escapeHtml(p.attachmentName)})</a>`
      : '';
    const extLink = p.externalLink
      ? `<a href="${escapeHtml(p.externalLink)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-sky-300">Buka Pautan Dokumen</a>`
      : '';

    const presidenAction = isPresiden
      ? `<button onclick="openDecideProposalModal(${p.id}, '${escapeHtml(p.refCode)}', '${escapeHtml(p.title)}', '${escapeHtml(p.branchName)}')" class="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs shadow-lg cursor-pointer">${p.status === 'pending' ? 'Buat Keputusan (Lulus / Tolak)' : 'Kemaskini Keputusan'}</button>`
      : '';

    const decisionBox = p.decisionNote ? `
      <div class="rounded-xl p-3.5 border text-xs ${p.status === 'approved' ? 'bg-emerald-950/50 border-emerald-500/35 text-emerald-100' : 'bg-red-950/50 border-red-500/35 text-red-100'}">
        <div class="font-bold mb-1">Nota Keputusan Presiden (${escapeHtml(p.decidedByName || 'Presiden PERMAS')}):</div>
        <div class="whitespace-pre-line leading-relaxed">${escapeHtml(p.decisionNote)}</div>
      </div>
    ` : '';

    return `
      <div class="portal-card rounded-2xl p-5 space-y-3.5">
        <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2 mb-1">
              <span class="font-mono text-xs font-bold text-amber-400">${escapeHtml(p.refCode)}</span>
              ${statusBadge}
              <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px]">${escapeHtml(p.category)}</span>
            </div>
            <h4 class="font-heading font-black text-lg text-white">${escapeHtml(p.title)}</h4>
            <p class="text-xs text-slate-400 mt-0.5">Dihantar oleh <strong class="text-slate-200">${escapeHtml(p.submittedByName)}</strong> &bull; <span class="text-sky-300">${escapeHtml(p.branchName)}</span></p>
          </div>
          ${presidenAction}
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-900/60 rounded-xl p-3 border border-slate-800">
          <div><span class="text-slate-500 block">Tarikh Cadangan</span><span class="text-white font-semibold">${escapeHtml(p.proposedDate)}</span></div>
          <div><span class="text-slate-500 block">Lokasi</span><span class="text-white font-semibold">${escapeHtml(p.venue)}</span></div>
          <div><span class="text-slate-500 block">Sasaran Peserta</span><span class="text-white font-semibold">${p.expectedParticipants} orang</span></div>
          <div><span class="text-slate-500 block">Anggaran Bajet</span><span class="text-amber-300 font-mono font-bold">RM ${Number(p.budgetRm || 0).toLocaleString('ms-MY', { minimumFractionDigits: 2 })}</span></div>
        </div>

        <div class="text-xs text-slate-300 space-y-1.5">
          ${p.collabNeeds ? `<div><strong class="text-amber-300">Keperluan Kolaborasi:</strong> ${escapeHtml(p.collabNeeds)}</div>` : ''}
          <div class="whitespace-pre-line leading-relaxed text-slate-300">${escapeHtml(p.summary)}</div>
        </div>

        <div class="flex flex-wrap gap-2">${downloadLink}${extLink}</div>
        ${decisionBox}
      </div>
    `;
  }).join('');
}

function openNewProposalModal() {
  document.getElementById('new-proposal-form').reset();
  openModal('modal-new-proposal');
}

function openDecideProposalModal(id, refCode, title, branchName) {
  document.getElementById('decide-proposal-id').value = id;
  document.getElementById('decide-proposal-note').value = '';
  document.getElementById('decide-proposal-info').innerHTML = `
    <div class="font-mono text-amber-400 font-bold">${escapeHtml(refCode)}</div>
    <div class="font-bold text-white text-sm mt-0.5">${escapeHtml(title)}</div>
    <div class="text-slate-400 mt-0.5">Cawangan: ${escapeHtml(branchName)}</div>
  `;
  openModal('modal-decide-proposal');
}

// ============================================================
// ADMIN INVITES & USER MANAGEMENT
// ============================================================

function toggleInviteBranchField() {
  const role = document.getElementById('new-inv-role').value;
  const wrap = document.getElementById('new-inv-branch-wrap');
  const sel = document.getElementById('new-inv-branch');
  wrap.classList.toggle('hidden', role !== 'ydp');
  sel.required = (role === 'ydp');
}

async function loadInvites() {
  const { ok, data } = await apiFetch('/api/portal/invites');
  if (!ok) return;

  const container = document.getElementById('invites-list-container');
  if (!data.invites.length) {
    container.innerHTML = '<div class="text-xs text-slate-500 py-3">Belum ada jemputan dijana.</div>';
    return;
  }

  container.innerHTML = data.invites.map((inv) => {
    const roleInfo = ROLE_META[inv.role] || ROLE_META.mt;
    const inviteUrl = `${window.location.origin}${window.location.pathname}?invite=${encodeURIComponent(inv.code)}`;
    const statusPill = {
      active: '<span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">AKTIF</span>',
      used: '<span class="px-2 py-0.5 rounded bg-slate-700 text-slate-300 text-[10px] font-bold">DIGUNAKAN</span>',
      revoked: '<span class="px-2 py-0.5 rounded bg-red-500/20 text-red-300 text-[10px] font-bold">DIBATALKAN</span>',
    }[inv.status];

    return `
      <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-3 rounded-xl bg-slate-900/75 border border-slate-800 px-4 py-3 text-xs">
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono font-bold text-amber-300">${escapeHtml(inv.code)}</span>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${roleInfo.badgeClass}">${roleInfo.label}</span>
            ${statusPill}
          </div>
          <div class="text-slate-300">
            ${escapeHtml(inv.positionTitle)}${inv.branchName ? ` &bull; <span class="text-sky-300">${escapeHtml(inv.branchName)}</span>` : ''}
            ${inv.targetEmail ? ` &bull; Emel: <span class="font-mono">${escapeHtml(inv.targetEmail)}</span>` : ''}
            ${inv.usedByEmail ? ` &bull; Diaktifkan oleh: <span class="text-emerald-300">${escapeHtml(inv.usedByEmail)}</span>` : ''}
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${inv.status === 'active' ? `
            <button onclick="copyText('${escapeHtml(inviteUrl)}')" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold cursor-pointer">Salin Pautan</button>
            <button onclick="revokeInvite(${inv.id})" class="px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800 text-red-200 font-bold cursor-pointer">Batal</button>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');
}

async function loadUsers() {
  const { ok, data } = await apiFetch('/api/portal/users');
  if (!ok) return;

  const container = document.getElementById('users-list-container');
  container.innerHTML = data.users.map((u) => {
    const roleInfo = ROLE_META[u.role] || ROLE_META.mt;
    const isSelf = u.id === CURRENT_USER.id;
    return `
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-xl bg-slate-900/75 border border-slate-800 px-4 py-3 text-xs">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-bold text-white">${escapeHtml(u.fullName)}</span>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${roleInfo.badgeClass}">${roleInfo.label}</span>
            ${u.isActive ? '<span class="text-emerald-400 font-bold">● Aktif</span>' : '<span class="text-red-400 font-bold">● Dinyahaktif</span>'}
          </div>
          <div class="text-slate-400 mt-0.5">${escapeHtml(u.email)} ${u.branchName ? `• ${escapeHtml(u.branchName)}` : ''}</div>
        </div>
        ${!isSelf ? `
          <button onclick="toggleUserActive(${u.id})" class="px-3 py-1.5 rounded-lg ${u.isActive ? 'bg-red-900/60 hover:bg-red-800 text-red-200' : 'bg-emerald-700 hover:bg-emerald-600 text-white'} font-bold cursor-pointer">
            ${u.isActive ? 'Nyahaktifkan' : 'Aktifkan Semula'}
          </button>
        ` : '<span class="text-[11px] text-slate-500 italic">Akaun Anda</span>'}
      </div>
    `;
  }).join('');
}

async function revokeInvite(inviteId) {
  const { ok } = await apiFetch('/api/portal/invites/revoke', {
    method: 'POST',
    body: JSON.stringify({ inviteId }),
  });
  if (ok) {
    showToast('Jemputan telah dibatalkan.', 'info');
    loadInvites();
    loadDashboard();
  }
}

async function toggleUserActive(userId) {
  const { ok, data } = await apiFetch('/api/portal/users/toggle', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
  if (ok) {
    showToast(data.isActive ? 'Akaun diaktifkan semula.' : 'Akaun telah dinyahaktifkan.', 'info');
    loadUsers();
    loadDashboard();
  } else {
    showToast(data.message || 'Gagal mengemaskini akaun.', 'error');
  }
}

function copyText(text) {
  navigator.clipboard.writeText(text).then(() => {
    showToast('Pautan jemputan disalin ke papan keratan!', 'success');
  }).catch(() => {
    showToast('Sila salin pautan secara manual.', 'info');
  });
}

function copyGeneratedInvite() {
  copyText(document.getElementById('generated-invite-link').value);
}

// ============================================================
// INVITE VERIFICATION & ACTIVATION
// ============================================================

async function verifyInviteCode() {
  const code = document.getElementById('inv-code-input').value.trim().toUpperCase();
  const errEl = document.getElementById('inv-error');
  const preview = document.getElementById('inv-preview-box');
  const form = document.getElementById('accept-invite-form');

  errEl.classList.add('hidden');
  preview.classList.add('hidden');
  form.classList.add('hidden');

  if (!code) {
    errEl.textContent = 'Sila masukkan kod jemputan.';
    errEl.classList.remove('hidden');
    return;
  }

  const { ok, data } = await apiFetch(`/api/portal/invite-info?code=${encodeURIComponent(code)}`);
  if (!ok) {
    errEl.textContent = data.message || 'Kod jemputan tidak sah.';
    errEl.classList.remove('hidden');
    return;
  }

  const inv = data.invite;
  const roleInfo = ROLE_META[inv.role] || ROLE_META.mt;
  document.getElementById('inv-preview-role').textContent = `Jemputan Sah: ${roleInfo.label}`;
  document.getElementById('inv-preview-meta').textContent = [
    inv.positionTitle,
    inv.branchName ? `Cawangan: ${inv.branchName}` : '',
    inv.targetEmail ? `Emel dikhaskan: ${inv.targetEmail}` : '',
  ].filter(Boolean).join(' • ');

  document.getElementById('inv-fullname').value = inv.targetName || '';
  const emailInput = document.getElementById('inv-email');
  emailInput.value = inv.targetEmail || '';
  emailInput.readOnly = Boolean(inv.targetEmail);

  preview.classList.remove('hidden');
  form.classList.remove('hidden');
}

// ============================================================
// MODALS & LOGOUT
// ============================================================

function openModal(id) {
  const el = document.getElementById(id);
  el.classList.remove('hidden');
  el.classList.add('flex');
}

function closeModal(id) {
  const el = document.getElementById(id);
  el.classList.add('hidden');
  el.classList.remove('flex');
}

function openChangePasswordModal() {
  document.getElementById('change-password-form').reset();
  openModal('modal-change-password');
}

async function handleLogout() {
  await apiFetch('/api/portal/logout', { method: 'POST', body: '{}' });
  setToken('');
  CURRENT_USER = null;
  CURRENT_STUDENT_PROFILE = null;
  renderAuthView();
  showToast('Anda telah log keluar.', 'info');
}

// ============================================================
// FORM SUBMISSIONS
// ============================================================

function bindForms() {
  // 1. Login
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    errEl.classList.add('hidden');
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    const { ok, data } = await apiFetch('/api/portal/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (!ok) {
      errEl.textContent = data.message || 'Log masuk gagal.';
      errEl.classList.remove('hidden');
      return;
    }
    setToken(data.token);
    CURRENT_USER = data.user;
    CURRENT_STUDENT_PROFILE = data.studentProfile || null;
    renderAppView();
    showToast(`Selamat datang, ${CURRENT_USER.fullName}!`, 'success');
  });

  // 2. Public Student Registration
  document.getElementById('register-student-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('register-error');
    errEl.classList.add('hidden');
    const branchId = document.getElementById('reg-branch').value;

    const payload = {
      fullName: document.getElementById('reg-fullname').value.trim(),
      email: document.getElementById('reg-email').value.trim(),
      password: document.getElementById('reg-password').value,
      icNumber: document.getElementById('reg-ic').value.trim(),
      matricNumber: document.getElementById('reg-matric').value.trim(),
      phone: document.getElementById('reg-phone').value.trim(),
      daerahSelangor: document.getElementById('reg-daerah').value,
      branchId,
      branchName: getBranchLabel(branchId),
      faculty: document.getElementById('reg-faculty').value.trim(),
      course: document.getElementById('reg-course').value.trim(),
      studyLevel: document.getElementById('reg-level').value,
      studyYear: document.getElementById('reg-year').value,
      currentAddress: document.getElementById('reg-address').value.trim(),
    };

    const { ok, data } = await apiFetch('/api/portal/register-student', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      errEl.textContent = data.message || 'Pendaftaran gagal.';
      errEl.classList.remove('hidden');
      return;
    }
    setToken(data.token);
    CURRENT_USER = data.user;
    CURRENT_STUDENT_PROFILE = data.studentProfile;
    renderAppView();
    showToast(data.message || 'Pendaftaran berjaya!', 'success');
  });

  // 3. Accept Invite
  document.getElementById('accept-invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('inv-error');
    errEl.classList.add('hidden');
    const payload = {
      code: document.getElementById('inv-code-input').value.trim().toUpperCase(),
      fullName: document.getElementById('inv-fullname').value.trim(),
      email: document.getElementById('inv-email').value.trim(),
      password: document.getElementById('inv-password').value,
    };
    const { ok, data } = await apiFetch('/api/portal/accept-invite', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      errEl.textContent = data.message || 'Pengaktifan akaun gagal.';
      errEl.classList.remove('hidden');
      return;
    }
    setToken(data.token);
    CURRENT_USER = data.user;
    CURRENT_STUDENT_PROFILE = null;
    renderAppView();
    showToast('Akaun pentadbiran berjaya diaktifkan!', 'success');
  });

  // 4. Student Profile Update
  document.getElementById('student-update-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const branchId = document.getElementById('prof-branch').value;
    const payload = {
      fullName: document.getElementById('prof-fullname').value.trim(),
      matricNumber: document.getElementById('prof-matric').value.trim(),
      phone: document.getElementById('prof-phone').value.trim(),
      daerahSelangor: document.getElementById('prof-daerah').value,
      branchId,
      branchName: getBranchLabel(branchId),
      faculty: document.getElementById('prof-faculty').value.trim(),
      course: document.getElementById('prof-course').value.trim(),
      studyLevel: document.getElementById('prof-level').value,
      studyYear: document.getElementById('prof-year').value,
      currentAddress: document.getElementById('prof-address').value.trim(),
    };
    const { ok, data } = await apiFetch('/api/portal/student/update-profile', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal mengemaskini profil.', 'error');
      return;
    }
    CURRENT_USER = data.user;
    CURRENT_STUDENT_PROFILE = data.studentProfile;
    renderAppView();
    showToast(data.message || 'Profil dikemaskini.', 'success');
  });

  // 5. Admin Create Invite
  document.getElementById('create-invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const role = document.getElementById('new-inv-role').value;
    const branchId = role === 'ydp' ? document.getElementById('new-inv-branch').value : '';
    const payload = {
      role,
      branchId,
      branchName: branchId ? getBranchLabel(branchId) : '',
      positionTitle: document.getElementById('new-inv-position').value.trim(),
      targetName: document.getElementById('new-inv-name').value.trim(),
      targetEmail: document.getElementById('new-inv-email').value.trim(),
    };
    const { ok, data } = await apiFetch('/api/portal/invites', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal menjana jemputan.', 'error');
      return;
    }
    const link = `${window.location.origin}${window.location.pathname}?invite=${encodeURIComponent(data.invite.code)}`;
    document.getElementById('generated-invite-link').value = link;
    document.getElementById('generated-invite-box').classList.remove('hidden');
    document.getElementById('create-invite-form').reset();
    toggleInviteBranchField();
    loadInvites();
    loadDashboard();
    showToast(`Kod jemputan ${data.invite.code} berjaya dijana!`, 'success');
  });

  // 6. YDP Review Student
  document.getElementById('review-student-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      studentId: Number(document.getElementById('review-student-id').value),
      decision: document.getElementById('review-student-decision').value,
      note: document.getElementById('review-student-note').value.trim(),
    };
    const { ok, data } = await apiFetch('/api/portal/students/review', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal mengemas kini pengesahan.', 'error');
      return;
    }
    closeModal('modal-review-student');
    loadStudents();
    loadDashboard();
    showToast(payload.decision === 'approved' ? 'Pelajar berjaya disahkan!' : 'Pendaftaran pelajar ditolak.', 'success');
  });

  // 7. YDP Submit Proposal
  document.getElementById('new-proposal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fileInput = document.getElementById('prop-file');
    let attachmentName = '';
    let attachmentDataUrl = '';

    if (fileInput.files && fileInput.files[0]) {
      const f = fileInput.files[0];
      if (f.size > 10 * 1024 * 1024) {
        showToast('Saiz fail melebihi had 10MB.', 'error');
        return;
      }
      attachmentName = f.name;
      attachmentDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(f);
      });
    }

    const payload = {
      title: document.getElementById('prop-title').value.trim(),
      category: document.getElementById('prop-category').value,
      proposedDate: document.getElementById('prop-date').value,
      venue: document.getElementById('prop-venue').value.trim(),
      expectedParticipants: Number(document.getElementById('prop-participants').value || 0),
      budgetRm: Number(document.getElementById('prop-budget').value || 0),
      collabNeeds: document.getElementById('prop-needs').value.trim(),
      summary: document.getElementById('prop-summary').value.trim(),
      externalLink: document.getElementById('prop-link').value.trim(),
      attachmentName,
      attachmentDataUrl,
    };

    const { ok, data } = await apiFetch('/api/portal/proposals', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal menghantar kertas kerja.', 'error');
      return;
    }
    closeModal('modal-new-proposal');
    loadProposals();
    loadDashboard();
    showToast(`Kertas kerja ${data.proposal.refCode} berjaya dihantar!`, 'success');
  });

  // 8. Presiden Decide Proposal
  document.getElementById('decide-proposal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      proposalId: Number(document.getElementById('decide-proposal-id').value),
      decision: document.getElementById('decide-proposal-status').value,
      decisionNote: document.getElementById('decide-proposal-note').value.trim(),
    };
    const { ok, data } = await apiFetch('/api/portal/proposals/decide', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal merekod keputusan.', 'error');
      return;
    }
    closeModal('modal-decide-proposal');
    loadProposals();
    loadDashboard();
    showToast(payload.decision === 'approved' ? 'Kertas kerja telah DILULUSKAN.' : 'Kertas kerja telah DITOLAK.', 'success');
  });

  // 9. Change Password
  document.getElementById('change-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      currentPassword: document.getElementById('cp-current').value,
      newPassword: document.getElementById('cp-new').value,
    };
    const { ok, data } = await apiFetch('/api/portal/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      showToast(data.message || 'Gagal menukar kata laluan.', 'error');
      return;
    }
    closeModal('modal-change-password');
    showToast('Kata laluan berjaya dikemaskini!', 'success');
  });
}

// ============================================================
// INIT
// ============================================================

async function initPortal() {
  buildBranchList();
  toggleInviteBranchField();
  bindForms();

  const urlParams = new URLSearchParams(window.location.search);
  const inviteParam = urlParams.get('invite');
  const tabParam = urlParams.get('tab');

  if (getToken()) {
    const { ok, data } = await apiFetch('/api/portal/me');
    if (ok && data.user) {
      CURRENT_USER = data.user;
      CURRENT_STUDENT_PROFILE = data.studentProfile || null;
      renderAppView();
      return;
    }
    setToken('');
  }

  renderAuthView();
  if (inviteParam) {
    switchAuthTab('invite');
    document.getElementById('inv-code-input').value = inviteParam;
    verifyInviteCode();
  } else if (tabParam === 'register') {
    switchAuthTab('register');
  }
}

document.addEventListener('DOMContentLoaded', initPortal);
