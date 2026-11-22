import crypto from 'node:crypto';
import pool from '../src/db/pool.js';

const storeId = '11111111-1111-1111-1111-111111111111';
const salt = crypto.randomBytes(16).toString('hex');
const pinHash = crypto.scryptSync('123456', salt, 64).toString('hex');

const client = await pool.connect();
try {
  await client.query(`
    INSERT INTO stores (id, code, name, owner_name, admin_pin_hash, admin_pin_salt, pin_version, status)
    VALUES ($1, 'BODEGA-001', 'Bodega Don Pepe', 'Don Pepe', $2, $3, 1, 'active')
    ON CONFLICT (id) DO UPDATE
      SET code = 'BODEGA-001',
          name = 'Bodega Don Pepe',
          admin_pin_hash = EXCLUDED.admin_pin_hash,
          admin_pin_salt = EXCLUDED.admin_pin_salt,
          status = 'active';
  `, [storeId, pinHash, salt]);

  console.log('Tienda de desarrollo configurada:');
  console.log('Codigo: BODEGA-001 | PIN: 123456 | ID:', storeId);
} finally {
  client.release();
  await pool.end();
}

