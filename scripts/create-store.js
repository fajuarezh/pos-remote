import crypto from 'node:crypto';
import pool from '../src/db/pool.js';

const args = process.argv.slice(2);

function getArg(flag, defaultValue) {
  const index = args.indexOf(flag);
  if (index !== -1 && args[index + 1]) {
    return args[index + 1];
  }
  return defaultValue;
}

const code = getArg('--code', args[0]);
const name = getArg('--name', args[1]);
const pin = getArg('--pin', args[2]);
const owner = getArg('--owner', args[3] || 'Administrador');

if (!code || !name || !pin) {
  console.log('Uso: node --env-file=.env scripts/create-store.js --code <CODIGO> --name <NOMBRE> --pin <PIN_6_DIGITOS> [--owner <DUEÑO>]');
  console.log('Ejemplo: node --env-file=.env scripts/create-store.js --code BODEGA-002 --name "Bodega San Isidro" --pin 654321');
  process.exit(1);
}

if (!/^\d{6,10}$/.test(String(pin).trim())) {
  console.error('Error: El PIN debe contener solo digitos numericos (entre 6 y 10 digitos).');
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const pinHash = crypto.scryptSync(String(pin).trim(), salt, 64).toString('hex');

const client = await pool.connect();
try {
  const result = await client.query(
    `INSERT INTO stores (code, name, owner_name, admin_pin_hash, admin_pin_salt, pin_version, status)
     VALUES ($1, $2, $3, $4, $5, 1, 'active')
     RETURNING id, code, name, status, created_at;`,
    [code.trim().toUpperCase(), name.trim(), owner.trim(), pinHash, salt]
  );

  const newStore = result.rows[0];
  console.log('Tienda creada exitosamente en la base de datos remota:');
  console.log('ID:', newStore.id);
  console.log('Codigo:', newStore.code);
  console.log('Nombre:', newStore.name);
  console.log('Estado:', newStore.status);
  console.log('PIN configurado:', pin);
  console.log('\nAhora puedes vincular cualquier POS local usando:');
  console.log(`curl -X POST http://localhost:3000/admin/link-cloud -H "Content-Type: application/json" -d '{"store_code": "${newStore.code}", "pin": "${pin}", "remote_api_url": "<URL_DE_AWS>"}'`);
} catch (err) {
  if (err.code === '23505') {
    console.error(`Error: Ya existe una tienda registrada con el codigo "${code.toUpperCase()}".`);
  } else {
    console.error('Error al crear tienda:', err.message);
  }
  process.exit(1);
} finally {
  client.release();
  await pool.end();
}

