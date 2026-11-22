import crypto from 'node:crypto';
import pool from '../db/pool.js';

export async function authenticateDevice(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ ok: false, error: 'Falta cabecera Authorization Bearer' });
  }

  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) {
    return res.status(401).json({ ok: false, error: 'Token de sincronizacion vacio' });
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  try {
    const query = `
      SELECT sd.store_id, sd.id AS device_id, sd.device_name, sd.status AS device_status,
             s.code AS store_code, s.name AS store_name, s.status AS store_status
        FROM store_devices sd
        JOIN stores s ON s.id = sd.store_id
       WHERE sd.sync_token_hash = $1 OR sd.sync_token_hash = $2
       LIMIT 1
    `;
    const { rows } = await pool.query(query, [tokenHash, rawToken]);

    if (rows.length === 0) {
      return res.status(401).json({ ok: false, error: 'Token de sincronizacion no valido' });
    }

    const device = rows[0];
    if (device.device_status !== 'active') {
      return res.status(403).json({ ok: false, error: 'Dispositivo inactivo o revocado' });
    }
    if (device.store_status !== 'active') {
      return res.status(403).json({ ok: false, error: 'Bodega suspendida o inactiva' });
    }

    req.store_id = device.store_id;
    req.device_id = device.device_id;
    req.device = device;

    pool.query(
      'UPDATE store_devices SET last_synced_at = NOW() WHERE store_id = $1 AND id = $2',
      [device.store_id, device.device_id]
    ).catch(() => {});

    next();
  } catch (err) {
    next(err);
  }
}

