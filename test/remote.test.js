import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import app from '../src/app.js';
import pool from '../src/db/pool.js';

let server;
let baseUrl;
let syncToken;
let storeId;
const deviceId = randomUUID();

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  const client = await pool.connect();
  try {
    await client.query('DELETE FROM cloud_sale_headers WHERE device_id = $1', [deviceId]);
    await client.query('DELETE FROM cloud_product_price_history WHERE device_id = $1', [deviceId]);
    await client.query('DELETE FROM store_devices WHERE id = $1', [deviceId]);
  } finally {
    client.release();
  }
  await pool.end();
});

test('1. Health check responde 200 OK', async () => {
  const res = await fetch(`${baseUrl}/api/v1/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
});

test('2. Vinculacion de dispositivo (link) con PIN correcto', async () => {
  const res = await fetch(`${baseUrl}/api/v1/stores/devices/link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      store_code: 'BODEGA-001',
      pin: '123456',
      device_id: deviceId,
      device_name: 'Celular Test Automatizado'
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(typeof json.data.sync_auth_token, 'string');
  assert.equal(json.data.store_name, 'Bodega Don Pepe');

  syncToken = json.data.sync_auth_token;
  storeId = json.data.store_id;
});

test('3. Rechaza peticiones sin token o con token invalido', async () => {
  const noTokenRes = await fetch(`${baseUrl}/api/v1/sync/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ products: [] })
  });
  assert.equal(noTokenRes.status, 401);

  const badTokenRes = await fetch(`${baseUrl}/api/v1/sync/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer token-falso-123'
    },
    body: JSON.stringify({ products: [] })
  });
  assert.equal(badTokenRes.status, 401);
});

test('4. Sincronizacion de productos y resolucion de alias por barcode', async () => {
  const prod1Id = randomUUID();
  const prod2Id = randomUUID();
  const testBarcode = `BC-${Date.now()}`;

  const res = await fetch(`${baseUrl}/api/v1/sync/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      device_id: deviceId,
      products: [
        {
          id: prod1Id,
          name: 'Galleta Rellena',
          category: 'Golosinas',
          barcode: testBarcode,
          unit_price_cents: 150,
          is_active: 1,
          updated_at: new Date().toISOString()
        }
      ]
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.accepted.includes(prod1Id), true);

  // Segundo producto con mismo barcode (debe generar alias)
  const aliasRes = await fetch(`${baseUrl}/api/v1/sync/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      device_id: deviceId,
      products: [
        {
          id: prod2Id,
          name: 'Galleta Rellena Alias',
          category: 'Golosinas',
          barcode: testBarcode,
          unit_price_cents: 150,
          is_active: 1,
          updated_at: new Date().toISOString()
        }
      ]
    })
  });

  assert.equal(aliasRes.status, 200);
  const aliasJson = await aliasRes.json();
  assert.equal(aliasJson.ok, true);
  assert.equal(aliasJson.data.aliased.length, 1);
  assert.equal(aliasJson.data.aliased[0].id, prod2Id);
  assert.equal(aliasJson.data.aliased[0].canonical_id, prod1Id);
});

test('5. Sincronizacion de historico de precios', async () => {
  const prodId = randomUUID();
  await fetch(`${baseUrl}/api/v1/sync/products`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      device_id: deviceId,
      products: [
        {
          id: prodId,
          name: 'Producto Precio Test',
          category: 'Abarrotes',
          barcode: `P-${Date.now()}`,
          unit_price_cents: 180,
          is_active: 1,
          updated_at: new Date().toISOString()
        }
      ]
    })
  });

  const res = await fetch(`${baseUrl}/api/v1/sync/prices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      device_id: deviceId,
      prices: [
        {
          local_id: 1,
          product_id: prodId,
          unit_price_cents: 200,
          effective_from: new Date().toISOString()
        },
        {
          local_id: 99,
          product_id: randomUUID(),
          unit_price_cents: 500,
          effective_from: new Date().toISOString()
        }
      ]
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.accepted.includes(1), true);
  assert.equal(json.data.rejected.some((r) => r.id === 99), true);
});

test('6. Sincronizacion de ventas (efectivo, yape y credito)', async () => {
  const saleCashId = randomUUID();
  const saleCreditId = randomUUID();
  const prodId = randomUUID();
  const today = new Date().toISOString().slice(0, 10);

  const res = await fetch(`${baseUrl}/api/v1/sync/sales`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      device_id: deviceId,
      sales: [
        {
          id: saleCashId,
          device_id: deviceId,
          sale_date: today,
          sold_at: new Date().toISOString(),
          total_cents: 1000,
          payment_method: 'cash',
          amount_paid_cents: 1000,
          change_cents: 0,
          status: 'completed',
          items: [
            {
              line_no: 1,
              product_id: prodId,
              product_name: 'Bebida Energetica',
              category: 'Bebidas',
              quantity: 2,
              unit_price_cents: 500,
              subtotal_cents: 1000
            }
          ]
        },
        {
          id: saleCreditId,
          device_id: deviceId,
          sale_date: today,
          sold_at: new Date().toISOString(),
          total_cents: 1500,
          payment_method: 'credit',
          amount_paid_cents: 500,
          change_cents: 0,
          credit_balance_cents: 1000,
          status: 'completed',
          items: [
            {
              line_no: 1,
              product_id: prodId,
              product_name: 'Bebida Energetica',
              category: 'Bebidas',
              quantity: 3,
              unit_price_cents: 500,
              subtotal_cents: 1500
            }
          ]
        }
      ]
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.accepted.includes(saleCashId), true);
  assert.equal(json.data.accepted.includes(saleCreditId), true);
});

test('7. Descarga incremental de catalogo (pull)', async () => {
  const res = await fetch(`${baseUrl}/api/v1/sync/pull`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      store_id: storeId,
      cursor_time: '1970-01-01T00:00:00.000Z',
      limit: 10,
      current_pin_version: 1
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(Array.isArray(json.data.products_upsert), true);
  assert.equal(typeof json.data.pin_update, 'object');
});

test('8. Ejecucion del ETL y consulta de BI', async () => {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT etl.run() AS result');
    assert.equal(typeof rows[0].result, 'string');
  } finally {
    client.release();
  }

  const today = new Date().toISOString().slice(0, 10);
  const biRes = await fetch(`${baseUrl}/api/v1/bi/summary?from=${today}&to=${today}`, {
    headers: { 'Authorization': `Bearer ${syncToken}` }
  });

  assert.equal(biRes.status, 200);
  const biJson = await biRes.json();
  assert.equal(biJson.ok, true);
  assert.equal(typeof biJson.data.kpis.net_revenue, 'string');
  assert.equal(typeof biJson.data.kpis.payment_split, 'object');
});

test('9. Cambio remoto de PIN administrativo', async () => {
  const res = await fetch(`${baseUrl}/api/v1/stores/pin/change`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      current_pin: '123456',
      new_pin: '654321'
    })
  });

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.data.pin_version > 1, true);

  // Restaurar PIN a 123456
  const resetRes = await fetch(`${baseUrl}/api/v1/stores/pin/change`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${syncToken}`
    },
    body: JSON.stringify({
      current_pin: '654321',
      new_pin: '123456'
    })
  });
  assert.equal(resetRes.status, 200);
});

test('10. Rechaza hash directo como Bearer token y fechas BI invalidas', async () => {
  const crypto = await import('node:crypto');
  const tokenHash = crypto.createHash('sha256').update(syncToken).digest('hex');

  const hashAsTokenRes = await fetch(`${baseUrl}/api/v1/bi/summary`, {
    headers: { 'Authorization': `Bearer ${tokenHash}` }
  });
  assert.equal(hashAsTokenRes.status, 401);

  const badDateRes = await fetch(`${baseUrl}/api/v1/bi/summary?from=invalid-date`, {
    headers: { 'Authorization': `Bearer ${syncToken}` }
  });
  assert.equal(badDateRes.status, 400);
});
