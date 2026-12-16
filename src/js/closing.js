/**
 * closing.js — Cierre de caja del día.
 * Quien cierra cuenta cada medio de pago (efectivo, Yape/Plin, transferencias, tarjeta) y lo compara con lo
 * que debía haber según las ventas, cobros de reparaciones, retiros y pagos a terceros del día.
 * El cierre queda PENDIENTE hasta que el administrador lo valida desde "Cierres anteriores".
 * Lo esperado en efectivo usa la misma regla que el cuadre de Administración (finance.js).
 */
import { getSession, showToast } from './supabase.js';
import { safeAdd, safeSubtract } from './math.js';
import { buildProfitEvents, sumBy, PAYMENT_METHODS } from './finance.js';
import { esc, money, parseDate } from './ui.js';
import { printHtml, loadDesign } from './receipts.js';

const METHODS = [
    { key: 'Caja', name: 'Efectivo en cajón', short: 'Efectivo', tag: 'Efectivo', hint: '¿Cuánto contaste en el cajón?' },
    { key: 'Yape/Plin', name: 'Yape / Plin', short: 'Yape/Plin', tag: 'Yape/Plin', hint: 'Suma de los pagos recibidos hoy en el app' },
    { key: 'Transferencia', name: 'Transferencias', short: 'Transfer.', tag: 'Transfer.', hint: 'Abonos recibidos hoy en la cuenta' },
    { key: 'POS', name: 'Tarjeta (POS)', short: 'Tarjeta', tag: 'Tarjeta', hint: 'Total del reporte de cierre del POS' }
];
const TAG = Object.fromEntries(METHODS.map(m => [m.key, m.tag]));
const CLOSERS = ['Juan', 'Junior'];
const DENOMS = [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1];
const TOLERANCE = 0.05;

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const timeOf = d => d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
const signed = n => (n < 0 ? '−' : n > 0 ? '+' : '') + money(Math.abs(n));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

let today = localDay(new Date());
let data = { opening: null, expected: {}, lines: {}, moves: [], closing: null, history: [] };
// Lo que se va escribiendo: se guarda en esta PC por día para no perderlo si se recarga la vista
let draft = null;
let ui = { tab: 'close', filter: 'all', denomsOpen: false, editing: false };

const isAdmin = () => getSession()?.profile?.role === 'admin';
const draftKey = () => `cash_closing_draft_${today}`;

function loadDraft() {
    try { draft = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) { draft = null; }
    draft = { counted: {}, denoms: {}, closer: '', fondoNext: null, note: '', ...(draft || {}) };
}
const saveDraft = () => localStorage.setItem(draftKey(), JSON.stringify(draft));

/** Diferencia contado − esperado de un medio. null = todavía no se contó. */
function diffOf(key) {
    const raw = draft.counted[key];
    if (raw === '' || raw === undefined || raw === null || isNaN(parseFloat(raw))) return null;
    return r2(parseFloat(raw) - (data.expected[key] || 0));
}
const diffClass = d => d === null ? '' : Math.abs(d) < TOLERANCE ? 'ok' : d < 0 ? 'short' : 'over';
const diffText = d => d === null ? 'Por contar' : Math.abs(d) < TOLERANCE ? 'Cuadra' : (d < 0 ? 'Falta ' : 'Sobra ') + money(Math.abs(d));

// ─── Datos ──────────────────────────────────
export async function loadClosingView() {
    today = localDay(new Date());
    loadDraft();
    ui = { tab: ui.tab, filter: 'all', denomsOpen: false, editing: false };
    bindClosingEvents();
    await refresh();
}

async function refresh() {
    try {
        const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Error de conexión'); return r.json(); };
        const [raw, withdrawals, opening, closing, history] = await Promise.all([
            get('/api/dashboard/raw'), get('/api/cash'), get(`/api/cash/opening?date=${today}`),
            get(`/api/cash/closing?date=${today}`), get('/api/cash/closings')
        ]);
        computeDay(raw, withdrawals, opening);
        data.closing = closing;
        data.history = history || [];
        // Caja ya cerrada: los campos muestran lo que se guardó en el cierre
        if (closing && !ui.editing) {
            draft.counted = Object.fromEntries(METHODS.map(m => [m.key, String(closing.counted?.[m.key] ?? '')]));
            draft.denoms = {};
        }
        if (draft.fondoNext === null) draft.fondoNext = String(closing?.fondo_next ?? opening.amount ?? 0);
        render();
    } catch (e) {
        console.error(e);
        showToast('No se pudo cargar el cierre de caja: ' + e.message, 'error');
    }
}

function computeDay(raw, withdrawals, opening) {
    const start = new Date(`${today}T00:00:00`), end = new Date(start); end.setDate(end.getDate() + 1);
    const inDay = v => { const d = parseDate(v); return !!d && d >= start && d < end; };
    const repCode = new Map((raw.reparaciones || []).map(r => [r.id, r]));
    const moves = [];

    buildProfitEvents(raw).filter(ev => ev.kind !== 'revalorizacion' && ev.income > 0 && inDay(ev.date)).forEach(ev => {
        const ref = ev.ref || {};
        let desc, kind;
        if (ev.kind === 'venta') {
            const items = (ref.items || []).map(i => `${i.product_name || 'Producto'}${i.quantity > 1 ? ' ×' + i.quantity : ''}`);
            desc = items.length ? items.join(', ') : (ref.ticket_code || 'Venta');
            if (ref.customer_name && !/^cliente (general|anónimo)$/i.test(ref.customer_name)) desc += ` · ${ref.customer_name}`;
            kind = 'Venta';
        } else {
            desc = ref.brand_model || ref.equipment_type || 'Reparación';
            if (ref.fault_description) desc += ` · ${ref.fault_description}`;
            if (ref.ticket_code) desc += ` (${ref.ticket_code})`;
            kind = ev.stage === 'saldo' ? 'Reparación · saldo al entregar' : 'Reparación · adelanto (terminado)';
            if (ev.direct) kind = ev.stage === 'saldo' ? 'Reparación · saldo (entrega directa)' : 'Reparación · adelanto (entrega directa)';
        }
        moves.push({ date: parseDate(ev.date), type: ev.kind === 'venta' ? 'venta' : 'rep', desc, kind, who: ev.operator || '—', method: ev.method || 'Caja', amount: ev.income });
    });
    (withdrawals || []).filter(w => w.status === 'ACTIVO' && inDay(w.created_at)).forEach(w => {
        moves.push({ date: parseDate(w.created_at), type: 'retiro', desc: [w.reason, w.notes].filter(Boolean).join(' · ') || 'Retiro', kind: 'Retiro de caja', who: w.operator_name || '—', method: w.source || 'Caja', amount: -parseFloat(w.amount || 0) });
    });
    (raw.costosExternos || []).filter(c => inDay(c.recorded_at) && parseFloat(c.cost_amount) > 0).forEach(c => {
        const r = repCode.get(c.repair_id);
        moves.push({ date: parseDate(c.recorded_at), type: 'tercero', desc: r ? `${r.brand_model || 'Reparación'}${r.ticket_code ? ' (' + r.ticket_code + ')' : ''}` : 'Reparación', kind: 'Pago a terceros', who: '—', method: c.payment_method || 'Caja', amount: -parseFloat(c.cost_amount || 0) });
    });
    moves.sort((a, b) => a.date - b.date);

    const fondo = parseFloat(opening?.amount || 0);
    data.opening = opening;
    data.moves = moves;
    PAYMENT_METHODS.forEach(key => {
        const mv = moves.filter(m => m.method === key);
        const of = t => sumBy(mv.filter(m => m.type === t), 'amount');
        const ventas = of('venta'), reps = of('rep'), retiros = -of('retiro'), terceros = -of('tercero');
        const isCash = key === 'Caja';
        data.expected[key] = r2(safeSubtract(safeSubtract(safeAdd(safeAdd(isCash ? fondo : 0, ventas), reps), retiros), terceros));
        const lines = [];
        if (isCash) lines.push({ label: opening?.confirmed ? 'Fondo inicial' : (opening?.suggested_from ? 'Fondo inicial (del cierre anterior)' : 'Fondo inicial (sin confirmar)'), v: fondo });
        lines.push({ label: '+ Ventas', v: ventas });
        if (reps) lines.push({ label: '+ Cobros de reparaciones', v: reps });
        if (retiros) lines.push({ label: '− Retiros de caja', v: retiros, out: true });
        if (terceros) lines.push({ label: '− Pagos a terceros', v: terceros, out: true });
        data.lines[key] = { lines, nTx: mv.filter(m => m.type === 'venta' || m.type === 'rep').length };
    });
}

// ─── Render ─────────────────────────────────
function render() {
    const $ = id => document.getElementById(id);
    if (!$('cc-methods')) return;
    const d = new Date();
    const fondo = data.opening?.amount || 0;
    $('cc-sub').textContent = `${cap(d.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' }))} · fondo inicial ${money(fondo)}`;
    const pending = data.history.filter(h => h.status === 'PENDIENTE').length;
    $('cc-pending-n').textContent = pending ? `${pending} por validar` : '';

    document.querySelectorAll('#cc-tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
    $('cc-close').classList.toggle('hidden', ui.tab !== 'close');
    $('cc-hist').classList.toggle('hidden', ui.tab !== 'hist');

    renderMethods();
    renderMoves();
    renderAside();
    renderHistory();
}

function renderMethods() {
    const box = document.getElementById('cc-methods');
    const locked = !!data.closing && !ui.editing;
    box.innerHTML = METHODS.map(m => {
        const info = data.lines[m.key];
        const isCash = m.key === 'Caja';
        return `<div class="cc-method" data-m="${m.key}">
            <div class="cc-m-head">
                <div class="cc-m-name"><span class="cc-tag" data-m="${m.key}">${m.tag}</span><b>${m.name}</b><small>${info.nTx} ${info.nTx === 1 ? 'cobro' : 'cobros'}</small></div>
                <div class="cc-m-exp"><span>Debe haber</span><b>${money(data.expected[m.key])}</b></div>
            </div>
            <div class="cc-breakdown">${info.lines.map(l => `<div><span>${l.label}</span><b class="${l.out ? 'out' : ''}">${money(l.v)}</b></div>`).join('')}</div>
            <div class="cc-m-count">
                <label>${m.hint}<input type="number" class="cc-m-input" data-count="${m.key}" min="0" step="any" inputmode="decimal" placeholder="0.00" value="${esc(draft.counted[m.key] ?? '')}"${locked ? ' disabled' : ''}></label>
                <div class="cc-m-actions">
                    ${isCash && !locked ? `<button type="button" class="cc-outline" data-act="denoms">${ui.denomsOpen ? 'Ocultar billetes' : 'Contar billetes y monedas'}</button>` : ''}
                    <span class="cc-diff" data-diff="${m.key}"></span>
                </div>
            </div>
            ${isCash && ui.denomsOpen && !locked ? denomsHtml() : ''}
        </div>`;
    }).join('');
    updateLive();
}

function denomTotal() { return r2(DENOMS.reduce((a, x) => a + x * (draft.denoms[x] || 0), 0)); }

function denomsHtml() {
    return `<div class="cc-denoms">
        <div class="cc-denoms-head"><span>Billetes y monedas</span><span>Suma: <b id="cc-denom-total">${money(denomTotal())}</b></span></div>
        <div class="cc-denoms-grid">${DENOMS.map(d => `<div class="cc-denom"><span>S/ ${d < 1 ? d.toFixed(2) : d}</span><div>
            <button type="button" data-denom="${d}" data-d="-1" aria-label="Quitar">−</button><b data-denom-qty="${d}">${draft.denoms[d] || 0}</b>
            <button type="button" data-denom="${d}" data-d="1" aria-label="Añadir">+</button></div></div>`).join('')}</div>
    </div>`;
}

function renderMoves() {
    const list = data.moves.filter(m => ui.filter === 'all' || m.method === ui.filter);
    document.getElementById('cc-mov-count').textContent = `${data.moves.length} ${data.moves.length === 1 ? 'movimiento' : 'movimientos'}`;
    document.getElementById('cc-filters').innerHTML = [['all', 'Todos'], ...METHODS.map(m => [m.key, m.tag])]
        .map(([k, l]) => `<button type="button" class="ui-chip${ui.filter === k ? ' active' : ''}" data-filter="${k}">${l}</button>`).join('');
    document.getElementById('cc-mov-rows').innerHTML = list.length ? list.map(m => `<div class="cc-tr">
        <span class="t">${timeOf(m.date)}</span>
        <div class="d"><span title="${esc(m.desc)}">${esc(m.desc)}</span><small>${esc(m.kind)}</small></div>
        <span class="who">${esc(m.who)}</span>
        <span><span class="cc-tag" data-m="${m.method}">${TAG[m.method] || esc(m.method)}</span></span>
        <span class="amt${m.amount < 0 ? ' out' : ''}">${m.amount < 0 ? '−' : ''}${money(Math.abs(m.amount))}</span>
    </div>`).join('') : '<div class="cc-empty">Sin movimientos hoy</div>';
}

/** Estado del formulario: qué falta para poder cerrar */
function formState() {
    let counted = 0, anyDiff = false, totalCnt = 0, totalExp = 0;
    METHODS.forEach(m => {
        const d = diffOf(m.key);
        totalExp = safeAdd(totalExp, data.expected[m.key] || 0);
        if (d !== null) { counted++; totalCnt = safeAdd(totalCnt, parseFloat(draft.counted[m.key])); }
        if (d !== null && Math.abs(d) >= TOLERANCE) anyDiff = true;
    });
    const allCounted = counted === METHODS.length;
    const noteOk = !anyDiff || draft.note.trim().length >= 5;
    const cash = parseFloat(draft.counted.Caja) || 0;
    const fondoRaw = parseFloat(draft.fondoNext);
    const fondo = isNaN(fondoRaw) ? 0 : Math.max(0, fondoRaw);
    const fondoOk = !isNaN(fondoRaw) && fondoRaw >= 0 && fondo <= cash + 0.001;
    return { counted, allCounted, anyDiff, noteOk, fondoOk, fondo, cash, totalCnt: r2(totalCnt), totalExp: r2(totalExp),
        totalDiff: r2(totalCnt - totalExp), canClose: allCounted && noteOk && !!draft.closer && fondoOk };
}

// Partes que cambian mientras se escribe (sin volver a dibujar los campos, para no perder el foco)
function updateLive() {
    METHODS.forEach(m => {
        const chip = document.querySelector(`[data-diff="${m.key}"]`);
        if (!chip) return;
        const d = diffOf(m.key);
        chip.className = `cc-diff ${diffClass(d)}`;
        chip.textContent = diffText(d);
    });
    const tot = document.getElementById('cc-denom-total');
    if (tot) tot.textContent = money(denomTotal());
    if (!data.closing || ui.editing) updateForm();
}

function renderAside() {
    const closed = !!data.closing && !ui.editing;
    document.getElementById('cc-form').classList.toggle('hidden', closed);
    document.getElementById('cc-done').classList.toggle('hidden', !closed);
    if (closed) return renderDone();
    document.getElementById('cc-closers').innerHTML = CLOSERS.map(n => `<button type="button" data-closer="${n}" class="${draft.closer === n ? 'active' : ''}">${n}</button>`).join('');
    document.getElementById('cc-fondo').value = draft.fondoNext ?? '';
    document.getElementById('cc-note').value = draft.note;
    updateForm();
}

function updateForm() {
    const s = formState();
    const $ = id => document.getElementById(id);
    if (!$('cc-sum-rows')) return;
    $('cc-progress').textContent = `${s.counted} de ${METHODS.length} contados`;
    $('cc-sum-rows').innerHTML = METHODS.map(m => {
        const raw = draft.counted[m.key];
        const d = diffOf(m.key);
        return `<div class="cc-sum-row"><span>${m.short}</span><span class="e">${money(data.expected[m.key]).replace('S/ ', '')}</span>
            <span class="c">${d === null ? '—' : r2(raw).toFixed(2)}</span><span class="dot ${diffClass(d)}"></span></div>`;
    }).join('');
    $('cc-total-counted').textContent = money(s.totalCnt);
    $('cc-total-expected').textContent = `de ${money(s.totalExp)}`;
    const diffEl = $('cc-total-diff');
    diffEl.textContent = s.allCounted ? signed(s.totalDiff) : '—';
    diffEl.className = s.allCounted ? diffClass(s.totalDiff) : '';

    $('cc-handover').textContent = !s.cash ? 'Primero cuenta el efectivo'
        : !s.fondoOk ? 'El fondo no puede ser mayor al efectivo contado'
        : `Entregar al administrador: ${money(r2(s.cash - s.fondo))}`;
    $('cc-fondo').classList.toggle('err', !!s.cash && !s.fondoOk);
    $('cc-note-label').textContent = s.anyDiff ? 'Explica la diferencia *' : 'Nota (opcional)';
    $('cc-note').classList.toggle('err', s.anyDiff && !s.noteOk);
    const check = (ok, label) => `<div class="${ok ? 'on' : ''}"><i></i>${label}</div>`;
    $('cc-checks').innerHTML = check(s.allCounted, 'Contaste los 4 medios de pago')
        + check(s.noteOk, s.anyDiff ? 'Explicaste la diferencia' : 'Sin diferencias que explicar')
        + check(!!draft.closer, 'Indicaste quién cierra');
    $('cc-close-btn').disabled = !s.canClose;
    $('cc-close-btn').textContent = ui.editing ? 'Guardar corrección' : 'Cerrar caja del día';
}

function renderDone() {
    const c = data.closing;
    const validated = c.status === 'VALIDADO';
    const at = parseDate(c.closed_at);
    const cls = diffClass(c.difference);
    // Movimientos registrados después del cierre: lo esperado de hoy ya no coincide con el guardado
    const changed = METHODS.some(m => Math.abs((data.expected[m.key] || 0) - (c.expected?.[m.key] || 0)) >= TOLERANCE);
    document.getElementById('cc-done').innerHTML = `
        <div class="cc-aside-head"><div class="cc-aside-title">Caja cerrada</div>
            <span class="cc-badge ${validated ? 'blue' : 'yellow'}">${validated ? 'Validado' : 'Pendiente de validación'}</span></div>
        <div class="cc-receipt">
            <div><span>Cerró</span><b>${esc(c.closer_name)}${at ? ' · ' + timeOf(at) : ''}</b></div>
            ${METHODS.map(m => `<div><span>${m.short}</span><b>${money(c.counted?.[m.key] || 0)}</b></div>`).join('')}
            <div class="tot"><span>Total contado</span><b>${money(c.total_counted)}</b></div>
            <div><span>Diferencia</span><b class="${cls}">${Math.abs(c.difference) < TOLERANCE ? 'Cuadra' : signed(c.difference)}</b></div>
            <div class="sep"><span>Fondo para mañana</span><b>${money(c.fondo_next)}</b></div>
            <div><span>Entregar al administrador</span><b style="font-weight:500">${money(c.hand_over)}</b></div>
        </div>
        ${c.note ? `<span class="cc-done-note">Nota: ${esc(c.note)}</span>` : ''}
        ${validated ? `<span class="cc-done-note">Validado por ${esc(c.validated_by || 'admin')}</span>` : ''}
        ${changed && !validated ? '<span class="cc-warn">Hubo movimientos después del cierre: lo que debía haber cambió. Corrige el cierre para incluirlos.</span>' : ''}
        <button type="button" class="cc-white-btn" data-act="print">Imprimir cierre</button>
        ${!validated && isAdmin() ? `<button type="button" class="cc-white-btn" data-act="validate" data-date="${c.business_date}">Validar cierre</button>` : ''}
        ${!validated ? '<button type="button" class="cc-ghost-btn" data-act="reopen">Corregir antes de que lo validen</button>' : ''}`;
}

function renderHistory() {
    const admin = isAdmin();
    document.getElementById('cc-hist-hint').textContent = admin ? 'Valida los cierres después de recibir el dinero' : 'Solo el administrador puede validar un cierre';
    const rows = data.history;
    document.getElementById('cc-hist-rows').innerHTML = rows.length ? rows.map(h => {
        const d = new Date(`${h.business_date}T00:00:00`);
        const date = cap(d.toLocaleDateString('es-PE', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/\./g, ''));
        const cls = diffClass(h.difference);
        const result = cls === 'ok' ? 'Cuadró' : (cls === 'short' ? 'Faltó ' : 'Sobró ') + money(Math.abs(h.difference));
        const pending = h.status === 'PENDIENTE';
        return `<div class="cc-tr h">
            <span>${date}</span><span class="who">${esc(h.closer_name)}</span>
            <span class="r">${money(h.total_expected)}</span><span class="r">${money(h.total_counted)}</span>
            <span><span class="cc-res ${cls}">${result}</span></span>
            <span class="who ell" title="${esc(h.note || '')}">${esc(h.note || '—')}</span>
            <span class="cc-st${pending ? ' pending' : ''}">${pending ? 'Pendiente' : 'Validado por ' + esc(h.validated_by || 'admin')}
                ${pending && admin ? `<button type="button" class="cc-validate" data-act="validate" data-date="${h.business_date}">Validar</button>` : ''}</span>
        </div>`;
    }).join('') : '<div class="cc-empty">Todavía no hay cierres</div>';
}

// ─── Acciones ───────────────────────────────
async function doClose() {
    const s = formState();
    if (!s.canClose) return;
    const btn = document.getElementById('cc-close-btn');
    btn.disabled = true;
    try {
        const counted = Object.fromEntries(METHODS.map(m => [m.key, r2(draft.counted[m.key])]));
        const res = await fetch('/api/cash/closing', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ date: today, closer_name: draft.closer, expected: data.expected, counted, fondo_next: s.fondo, note: draft.note })
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || 'Error de conexión');
        showToast(ui.editing ? 'Cierre corregido' : 'Caja cerrada. El administrador la validará');
        ui.editing = false;
        await refresh();
    } catch (e) {
        showToast('No se pudo cerrar la caja: ' + e.message, 'error');
        btn.disabled = false;
    }
}

async function validate(date) {
    if (!isAdmin()) return showToast('Solo el administrador puede validar un cierre', 'error');
    if (!confirm('¿Validar este cierre? Ya no se podrá corregir.')) return;
    try {
        const res = await fetch(`/api/cash/closing/${date}/validate`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operator_name: getSession()?.profile?.username || 'admin' })
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || 'Error de conexión');
        showToast('Cierre validado');
        await refresh();
    } catch (e) {
        showToast('No se pudo validar: ' + e.message, 'error');
    }
}

function reopen() {
    const c = data.closing;
    draft.counted = Object.fromEntries(METHODS.map(m => [m.key, String(c.counted?.[m.key] ?? '')]));
    draft.closer = c.closer_name;
    draft.fondoNext = String(c.fondo_next);
    draft.note = c.note || '';
    saveDraft();
    ui.editing = true;
    render();
}

function printClosing() {
    const c = data.closing;
    if (!c) return;
    const at = parseDate(c.closed_at);
    const day = cap(new Date(`${c.business_date}T00:00:00`).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
    // Mismo ancho que las boletas (papel de 58 u 80 mm) para que aplique el centrado de esta PC
    const printWidth = String(loadDesign().paper) === '58' ? 48 : 72;
    const row = (l, v, b = false) => `<tr${b ? ' class="b"' : ''}><td>${l}</td><td class="r">${v}</td></tr>`;
    const html = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Cierre de caja ${c.business_date}</title>
        <style>body{font-family:system-ui,sans-serif;font-size:12px;margin:0 auto;padding:4mm 2mm 6mm;width:${printWidth}mm;box-sizing:border-box;color:#000}
        h1{font-size:15px;margin:0 0 2px}p{margin:0 0 8px}table{width:100%;border-collapse:collapse}td{padding:3px 0}
        th{text-align:left;font-size:11px;border-bottom:1px solid #000;padding:3px 0}.r{text-align:right}
        tr.b td{font-weight:700;border-top:1px dashed #000}.sig{margin-top:28px;border-top:1px solid #000;padding-top:4px;text-align:center}</style></head><body data-print-width="${printWidth}">
        <h1>Cierre de caja</h1><p>${day}<br>Cerró: ${esc(c.closer_name)}${at ? ' · ' + timeOf(at) : ''}<br>Estado: ${c.status === 'VALIDADO' ? 'Validado por ' + esc(c.validated_by || 'admin') : 'Pendiente de validación'}</p>
        <table><tr><th>Medio</th><th class="r">Debía</th><th class="r">Contado</th></tr>
        ${METHODS.map(m => `<tr><td>${m.short}</td><td class="r">${money(c.expected?.[m.key] || 0)}</td><td class="r">${money(c.counted?.[m.key] || 0)}</td></tr>`).join('')}
        <tr class="b"><td>Total</td><td class="r">${money(c.total_expected)}</td><td class="r">${money(c.total_counted)}</td></tr></table>
        <table style="margin-top:8px">${row('Diferencia', Math.abs(c.difference) < TOLERANCE ? 'Cuadra' : signed(c.difference))}
        ${row('Fondo para mañana', money(c.fondo_next))}${row('Entregar al administrador', money(c.hand_over), true)}</table>
        ${c.note ? `<p style="margin-top:8px">Nota: ${esc(c.note)}</p>` : ''}
        <div class="sig">Firma de quien recibe</div></body></html>`;
    printHtml(html, () => showToast('No se pudo imprimir el cierre', 'error'));
}

// ─── Eventos (delegados sobre la vista; se vuelven a enlazar cada vez que se carga) ───
function bindClosingEvents() {
    const root = document.querySelector('.closing-view');
    if (!root) return;
    root.addEventListener('input', e => {
        const t = e.target;
        if (t.dataset.count) {
            draft.counted[t.dataset.count] = t.value;
            // Escribir el efectivo a mano reemplaza el conteo por billetes
            if (t.dataset.count === 'Caja') draft.denoms = {};
            document.querySelectorAll('[data-denom-qty]').forEach(el => { el.textContent = draft.denoms[el.dataset.denomQty] || 0; });
        } else if (t.id === 'cc-fondo') draft.fondoNext = t.value;
        else if (t.id === 'cc-note') draft.note = t.value;
        else return;
        saveDraft();
        updateLive();
    });
    root.addEventListener('click', e => {
        const t = e.target.closest('button');
        if (!t) return;
        if (t.dataset.tab) { ui.tab = t.dataset.tab; render(); return; }
        if (t.dataset.filter) { ui.filter = t.dataset.filter; renderMoves(); return; }
        if (t.dataset.closer) { draft.closer = t.dataset.closer; saveDraft(); document.querySelectorAll('[data-closer]').forEach(b => b.classList.toggle('active', b === t)); updateForm(); return; }
        if (t.dataset.denom) {
            const d = t.dataset.denom;
            draft.denoms[d] = Math.max(0, (draft.denoms[d] || 0) + Number(t.dataset.d));
            const sum = denomTotal();
            draft.counted.Caja = sum ? sum.toFixed(2) : '';
            saveDraft();
            const qty = document.querySelector(`[data-denom-qty="${d}"]`);
            if (qty) qty.textContent = draft.denoms[d];
            const input = document.querySelector('[data-count="Caja"]');
            if (input) input.value = draft.counted.Caja;
            updateLive();
            return;
        }
        if (t.id === 'cc-close-btn') return doClose();
        switch (t.dataset.act) {
            case 'denoms': ui.denomsOpen = !ui.denomsOpen; renderMethods(); break;
            case 'validate': validate(t.dataset.date); break;
            case 'reopen': reopen(); break;
            case 'print': printClosing(); break;
        }
    });
}
