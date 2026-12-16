const express = require('express');
const router = express.Router();
const db = require('../db');

const SOURCES = ['Caja', 'Yape/Plin', 'Transferencia', 'POS'];

// Listar retiros (activos y anulados: el historial no se borra)
router.get('/', (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM cash_movements ORDER BY created_at DESC, id DESC').all();
        res.json(rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Día del negocio en formato YYYY-MM-DD (lo envía el cliente en su hora local)
function validDay(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return false;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.toISOString().slice(0, 10) === value;
}

// Fondo inicial de un día. confirmed = false: nadie lo ha indicado aún y se toma 0
router.get('/opening', (req, res) => {
    const { date } = req.query;
    if (!validDay(date)) return res.status(400).json({ error: 'Fecha inválida' });
    try {
        const row = db.prepare('SELECT * FROM cash_openings WHERE business_date = ?').get(date);
        // Sin fondo confirmado se sugiere lo que el último cierre dejó en el cajón para el día siguiente
        const prev = row ? null : db.prepare('SELECT business_date, fondo_next FROM cash_closings WHERE business_date < ? ORDER BY business_date DESC LIMIT 1').get(date);
        res.json({
            date, amount: row ? row.amount : (prev ? prev.fondo_next : 0), confirmed: !!row,
            suggested_from: prev ? prev.business_date : null,
            operator_name: row?.operator_name || null, updated_at: row?.updated_at || null
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Guardar (o corregir) el fondo inicial de un día
router.put('/opening', (req, res) => {
    const { date, amount, operator_name } = req.body || {};
    if (!validDay(date)) return res.status(400).json({ error: 'Fecha inválida' });
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
        return res.status(400).json({ error: 'El fondo inicial debe ser 0 o más' });
    }
    const value = Math.round(amount * 100) / 100;
    const operator = operator_name || 'admin';
    const updatedAt = new Date().toISOString();
    try {
        db.prepare(`
            INSERT INTO cash_openings (business_date, amount, operator_name, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(business_date) DO UPDATE SET amount = excluded.amount, operator_name = excluded.operator_name, updated_at = excluded.updated_at
        `).run(date, value, operator, updatedAt);
        res.json({ date, amount: value, confirmed: true, operator_name: operator, updated_at: updatedAt });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ─── Cierre de caja ─────────────────────────
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

function closingRow(row) {
    if (!row) return null;
    const parse = txt => { try { return JSON.parse(txt || '{}'); } catch (e) { return {}; } };
    return { ...row, expected: parse(row.expected_json), counted: parse(row.counted_json) };
}

// Cierres anteriores (más reciente primero)
router.get('/closings', (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM cash_closings ORDER BY business_date DESC LIMIT 120').all();
        res.json(rows.map(closingRow));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Cierre de un día (null si todavía no se cerró)
router.get('/closing', (req, res) => {
    const { date } = req.query;
    if (!validDay(date)) return res.status(400).json({ error: 'Fecha inválida' });
    try {
        res.json(closingRow(db.prepare('SELECT * FROM cash_closings WHERE business_date = ?').get(date)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Cerrar (o corregir) la caja de un día. Un cierre ya validado no se puede cambiar.
router.put('/closing', (req, res) => {
    const { date, closer_name, expected, counted, fondo_next, note } = req.body || {};
    if (!validDay(date)) return res.status(400).json({ error: 'Fecha inválida' });
    if (!closer_name || !String(closer_name).trim()) return res.status(400).json({ error: 'Indica quién cierra la caja' });
    const exp = {}, cnt = {};
    for (const m of SOURCES) {
        const e = Number(expected?.[m]), c = Number(counted?.[m]);
        if (!Number.isFinite(e)) return res.status(400).json({ error: `Falta lo esperado en ${m}` });
        if (!Number.isFinite(c) || c < 0) return res.status(400).json({ error: `Falta lo contado en ${m}` });
        exp[m] = r2(e); cnt[m] = r2(c);
    }
    const fondo = r2(fondo_next);
    if (fondo < 0) return res.status(400).json({ error: 'El fondo para mañana debe ser 0 o más' });
    const totalExpected = r2(SOURCES.reduce((a, m) => a + exp[m], 0));
    const totalCounted = r2(SOURCES.reduce((a, m) => a + cnt[m], 0));
    const difference = r2(totalCounted - totalExpected);
    const anyDiff = SOURCES.some(m => Math.abs(cnt[m] - exp[m]) >= 0.05);
    const text = String(note || '').trim().slice(0, 200);
    if (anyDiff && text.length < 5) return res.status(400).json({ error: 'Explica la diferencia antes de cerrar' });
    if (fondo > cnt.Caja) return res.status(400).json({ error: 'El fondo para mañana no puede ser mayor al efectivo contado' });
    const handOver = r2(Math.max(0, cnt.Caja - fondo));

    try {
        const current = db.prepare('SELECT status FROM cash_closings WHERE business_date = ?').get(date);
        if (current?.status === 'VALIDADO') return res.status(409).json({ error: 'Este cierre ya fue validado por el administrador' });
        db.prepare(`
            INSERT INTO cash_closings (business_date, closer_name, expected_json, counted_json, total_expected, total_counted, difference, fondo_next, hand_over, note, status, closed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?)
            ON CONFLICT(business_date) DO UPDATE SET closer_name = excluded.closer_name, expected_json = excluded.expected_json,
                counted_json = excluded.counted_json, total_expected = excluded.total_expected, total_counted = excluded.total_counted,
                difference = excluded.difference, fondo_next = excluded.fondo_next, hand_over = excluded.hand_over,
                note = excluded.note, closed_at = excluded.closed_at
        `).run(date, String(closer_name).trim(), JSON.stringify(exp), JSON.stringify(cnt), totalExpected, totalCounted, difference,
            fondo, handOver, text, new Date().toISOString());
        res.json(closingRow(db.prepare('SELECT * FROM cash_closings WHERE business_date = ?').get(date)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// El administrador valida un cierre (queda cerrado para siempre)
router.post('/closing/:date/validate', (req, res) => {
    const { date } = req.params;
    if (!validDay(date)) return res.status(400).json({ error: 'Fecha inválida' });
    try {
        const row = db.prepare('SELECT status FROM cash_closings WHERE business_date = ?').get(date);
        if (!row) return res.status(404).json({ error: 'Ese día no tiene cierre' });
        if (row.status === 'VALIDADO') return res.status(409).json({ error: 'El cierre ya estaba validado' });
        db.prepare("UPDATE cash_closings SET status = 'VALIDADO', validated_by = ?, validated_at = ? WHERE business_date = ?")
            .run(String(req.body?.operator_name || 'admin'), new Date().toISOString(), date);
        res.json(closingRow(db.prepare('SELECT * FROM cash_closings WHERE business_date = ?').get(date)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Registrar un retiro
router.post('/', (req, res) => {
    const { amount, source, reason, notes, operator_name } = req.body || {};
    const value = Math.round((Number(amount) || 0) * 100) / 100;
    if (!(value > 0)) return res.status(400).json({ error: 'El monto debe ser mayor a 0' });
    if (!SOURCES.includes(source)) return res.status(400).json({ error: 'Origen del dinero inválido' });
    if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'Indica el motivo del retiro' });

    try {
        const info = db.prepare(`
            INSERT INTO cash_movements (movement_type, amount, source, reason, notes, operator_name)
            VALUES ('RETIRO', ?, ?, ?, ?, ?)
        `).run(value, source, String(reason).trim(), String(notes || '').trim(), operator_name || 'admin');
        res.json({ success: true, data: db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(info.lastInsertRowid) });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Anular un retiro (no se elimina: queda marcado como ANULADO con quién y por qué)
router.post('/:id/void', (req, res) => {
    const { operator_name, void_reason } = req.body || {};
    try {
        const row = db.prepare('SELECT status FROM cash_movements WHERE id = ?').get(Number(req.params.id));
        if (!row) return res.status(404).json({ error: 'El retiro no existe' });
        if (row.status === 'ANULADO') return res.status(409).json({ error: 'El retiro ya estaba anulado' });
        db.prepare(`
            UPDATE cash_movements SET status = 'ANULADO', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ?
        `).run(String(void_reason || '').trim(), operator_name || 'admin', new Date().toISOString(), Number(req.params.id));
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;
