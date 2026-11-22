import { Router } from 'express';
import crypto from 'node:crypto';
import pool from '../db/pool.js';
import { authenticateDevice } from '../middleware/auth.js';

const router = Router();

function verifyPin(pin, expectedHashHex, saltHex) {
  if (typeof pin !== 'string' && typeof pin !== 'number') return false;
  const computedKey = crypto.scryptSync(String(pin), saltHex, 64);
  const expectedBuffer = Buffer.from(expectedHashHex, 'hex');
  if (computedKey.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(computedKey, expectedBuffer);
}

function hashPin(pin, saltHex) {
  const key = crypto.scryptSync(String(pin), saltHex, 64);
  return key.toString('hex');
}

async function handleDeviceLink(req, res, next) {
  const { store_code, pin, admin_pin, device_id, device_name } = req.body ?? {};
  const inputPin = pin ?? admin_pin;

  if (!store_code || !inputPin || !device_id) {
    return res.status(400).json({ ok: false, error: 'store_code, pin y device_id son obligatorios' });
  }

  const client = await pool.connect();
  try {
    const { rows: stores } = await client.query(
      'SELECT * FROM stores WHERE code = $1 AND status = $2',
      [String(store_code).trim(), 'active']
    );

    if (stores.length === 0) {
      return res.status(404).json({ ok: false, error: 'Bodega no encontrada o suspendida' });
    }

    const store = stores[0];
    const isPinValid = verifyPin(inputPin, store.admin_pin_hash, store.admin_pin_salt);
    if (!isPinValid) {
      return res.status(401).json({ ok: false, error: 'PIN administrativo incorrecto' });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const devName = (device_name && String(device_name).trim()) || 'Dispositivo Vinculado';

    await client.query(
      `INSERT INTO store_devices (store_id, id, device_name, sync_token_hash, status, last_synced_at)
       VALUES ($1, $2, $3, $4, 'active', NOW())
       ON CONFLICT (store_id, id) DO UPDATE
         SET device_name = EXCLUDED.device_name,
             sync_token_hash = EXCLUDED.sync_token_hash,
             status = 'active',
             updated_at = NOW()`,
      [store.id, device_id, devName, tokenHash]
    );

    res.json({
      ok: true,
      data: {
        store_id: store.id,
        store_name: store.name,
        sync_auth_token: rawToken,
        admin_pin_hash: store.admin_pin_hash,
        admin_pin_salt: store.admin_pin_salt,
        pin_version: store.pin_version
      }
    });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
}

router.post('/link', handleDeviceLink);
router.post('/devices/link', handleDeviceLink);

router.post('/pin/change', authenticateDevice, async (req, res, next) => {
  const { current_pin, new_pin } = req.body ?? {};
  if (!current_pin || !new_pin) {
    return res.status(400).json({ ok: false, error: 'current_pin y new_pin son obligatorios' });
  }

  const cleanNewPin = String(new_pin).trim();
  if (!/^\d{6,10}$/.test(cleanNewPin)) {
    return res.status(400).json({ ok: false, error: 'El nuevo PIN debe tener entre 6 y 10 digitos' });
  }

  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      'SELECT id, admin_pin_hash, admin_pin_salt, pin_version FROM stores WHERE id = $1',
      [req.store_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Bodega no encontrada' });
    }

    const store = rows[0];
    const isValid = verifyPin(current_pin, store.admin_pin_hash, store.admin_pin_salt);
    if (!isValid) {
      return res.status(401).json({ ok: false, error: 'PIN actual incorrecto' });
    }

    const newSalt = crypto.randomBytes(16).toString('hex');
    const newHash = hashPin(cleanNewPin, newSalt);
    const newVersion = (store.pin_version ?? 1) + 1;

    await client.query(
      `UPDATE stores
          SET admin_pin_hash = $1,
              admin_pin_salt = $2,
              pin_version = $3,
              updated_at = NOW()
        WHERE id = $4`,
      [newHash, newSalt, newVersion, req.store_id]
    );

    res.json({
      ok: true,
      data: {
        admin_pin_hash: newHash,
        admin_pin_salt: newSalt,
        pin_version: newVersion
      }
    });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
});

export default router;
