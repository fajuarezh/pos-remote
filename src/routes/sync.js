import { Router } from 'express';
import pool from '../db/pool.js';
import { authenticateDevice } from '../middleware/auth.js';

const router = Router();
router.use(authenticateDevice);

router.post('/products', async (req, res, next) => {
  const { store_id, products } = req.body ?? {};
  if (store_id && store_id !== req.store_id) {
    return res.status(403).json({ ok: false, error: 'Aislamiento de tienda violado' });
  }

  if (!Array.isArray(products) || products.length === 0) {
    return res.json({ ok: true, data: { accepted: [], aliased: [], rejected: [] } });
  }

  const client = await pool.connect();
  const accepted = [];
  const aliased = [];
  const rejected = [];

  try {
    await client.query('BEGIN');

    for (const prod of products) {
      if (!prod.id || !prod.name) {
        rejected.push({ id: prod.id, message: 'ID y nombre son obligatorios' });
        continue;
      }

      const barcode = prod.barcode && String(prod.barcode).trim() !== '' ? String(prod.barcode).trim() : null;

      if (barcode) {
        const { rows: existingBarcode } = await client.query(
          'SELECT id FROM cloud_products WHERE store_id = $1 AND barcode = $2 AND id <> $3 LIMIT 1',
          [req.store_id, barcode, prod.id]
        );

        if (existingBarcode.length > 0) {
          const canonicalId = existingBarcode[0].id;
          await client.query(
            `INSERT INTO cloud_product_aliases (store_id, alias_product_id, canonical_product_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (store_id, alias_product_id) DO UPDATE
               SET canonical_product_id = EXCLUDED.canonical_product_id`,
            [req.store_id, prod.id, canonicalId]
          );
          aliased.push({ id: prod.id, canonical_id: canonicalId });
          continue;
        }
      }

      const category = prod.category && String(prod.category).trim() ? String(prod.category).trim() : 'Otros';
      const unitPrice = Number(prod.unit_price_cents ?? 0);
      const isActive = Boolean(prod.is_active);
      const updatedAt = prod.updated_at ? new Date(prod.updated_at) : new Date();

      await client.query(
        `INSERT INTO cloud_products (
           store_id, id, barcode, name, category, unit_price_cents, is_active, updated_at, server_updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (store_id, id) DO UPDATE
           SET name = EXCLUDED.name,
               category = EXCLUDED.category,
               barcode = EXCLUDED.barcode,
               unit_price_cents = EXCLUDED.unit_price_cents,
               is_active = EXCLUDED.is_active,
               updated_at = EXCLUDED.updated_at,
               server_updated_at = NOW()
          WHERE EXCLUDED.updated_at >= cloud_products.updated_at`,
        [req.store_id, prod.id, barcode, prod.name, category, unitPrice, isActive, updatedAt]
      );

      accepted.push(prod.id);
    }

    await client.query('COMMIT');
    res.json({ ok: true, data: { accepted, aliased, rejected } });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

router.post('/prices', async (req, res, next) => {
  const { store_id, prices } = req.body ?? {};
  if (store_id && store_id !== req.store_id) {
    return res.status(403).json({ ok: false, error: 'Aislamiento de tienda violado' });
  }

  if (!Array.isArray(prices) || prices.length === 0) {
    return res.json({ ok: true, data: { accepted: [], rejected: [] } });
  }

  const client = await pool.connect();
  const accepted = [];
  const rejected = [];

  try {
    await client.query('BEGIN');

    for (const item of prices) {
      if (item.local_id === undefined || !item.product_id) {
        rejected.push({ id: item.local_id, message: 'local_id y product_id son obligatorios' });
        continue;
      }

      const { rows: aliasRows } = await client.query(
        'SELECT canonical_product_id FROM cloud_product_aliases WHERE store_id = $1 AND alias_product_id = $2',
        [req.store_id, item.product_id]
      );
      const effectiveProductId = aliasRows.length > 0 ? aliasRows[0].canonical_product_id : item.product_id;

      const { rows: prodCheck } = await client.query(
        'SELECT id FROM cloud_products WHERE store_id = $1 AND id = $2',
        [req.store_id, effectiveProductId]
      );

      if (prodCheck.length === 0) {
        rejected.push({ id: item.local_id, message: 'Producto no encontrado en el catalogo de la nube' });
        continue;
      }

      const effectiveFrom = item.effective_from ? new Date(item.effective_from) : new Date();
      await client.query(
        `INSERT INTO cloud_product_price_history (
           store_id, device_id, local_id, product_id, unit_price_cents, effective_from, synced_at
         ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (store_id, device_id, local_id) DO NOTHING`,
        [req.store_id, req.device_id, item.local_id, effectiveProductId, item.unit_price_cents, effectiveFrom]
      );
      accepted.push(item.local_id);
    }

    await client.query('COMMIT');
    res.json({ ok: true, data: { accepted, rejected } });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

router.post('/sales', async (req, res, next) => {
  const { store_id, sales } = req.body ?? {};
  if (store_id && store_id !== req.store_id) {
    return res.status(403).json({ ok: false, error: 'Aislamiento de tienda violado' });
  }

  if (!Array.isArray(sales) || sales.length === 0) {
    return res.json({ ok: true, data: { accepted: [], rejected: [], server_time: new Date().toISOString() } });
  }

  const client = await pool.connect();
  const accepted = [];
  const rejected = [];

  try {
    await client.query('BEGIN');

    for (const sale of sales) {
      if (!sale.id || !sale.sold_at || sale.total_cents === undefined) {
        rejected.push({ id: sale.id, message: 'Cabecera de venta incompleta' });
        continue;
      }

      const saleDate = sale.sale_date || sale.sold_at.slice(0, 10);
      const paymentMethod = sale.payment_method || 'cash';
      const amountPaid = Number(sale.amount_paid_cents ?? sale.total_cents);
      const changeCents = Number(sale.change_cents ?? (amountPaid > sale.total_cents ? amountPaid - sale.total_cents : 0));
      const creditBalance = Number(sale.credit_balance_cents ?? (paymentMethod === 'credit' ? sale.total_cents - amountPaid : 0));
      const status = sale.status === 'voided' ? 'voided' : 'completed';
      const voidedAt = status === 'voided' ? (sale.voided_at ? new Date(sale.voided_at) : new Date()) : null;
      const voidReason = status === 'voided' ? (sale.void_reason || 'Anulado en POS') : null;

      await client.query(
        `INSERT INTO cloud_sale_headers (
           store_id, id, device_id, sale_date, sold_at, total_cents,
           payment_method, amount_paid_cents, change_cents, credit_balance_cents,
           status, voided_at, void_reason, received_at, server_updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
         ON CONFLICT (store_id, id) DO UPDATE
           SET status = EXCLUDED.status,
               voided_at = EXCLUDED.voided_at,
               void_reason = EXCLUDED.void_reason,
               server_updated_at = NOW()`,
        [
          req.store_id, sale.id, req.device_id, saleDate, new Date(sale.sold_at),
          sale.total_cents, paymentMethod, amountPaid, changeCents, creditBalance,
          status, voidedAt, voidReason
        ]
      );

      if (Array.isArray(sale.items) && sale.items.length > 0) {
        for (let i = 0; i < sale.items.length; i++) {
          const item = sale.items[i];
          const lineNo = item.line_no || i + 1;
          const barcode = item.barcode ? String(item.barcode).trim() : null;
          const productName = item.product_name || 'Producto';
          const category = item.category || 'Otros';
          const quantity = Number(item.quantity ?? 1);
          const unitPrice = Number(item.unit_price_cents ?? 0);
          const subtotal = Number(item.subtotal_cents ?? (quantity * unitPrice));

          await client.query(
            `INSERT INTO cloud_sale_details (
               store_id, sale_id, line_no, product_id, barcode, product_name, category,
               quantity, unit_price_cents, subtotal_cents
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (store_id, sale_id, line_no) DO NOTHING`,
            [
              req.store_id, sale.id, lineNo, item.product_id, barcode, productName,
              category, quantity, unitPrice, subtotal
            ]
          );
        }
      }

      accepted.push(sale.id);
    }

    await client.query('COMMIT');
    res.json({
      ok: true,
      data: {
        accepted,
        rejected,
        server_time: new Date().toISOString()
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

router.post('/pull', async (req, res, next) => {
  const { store_id, cursor_time, limit = 100, current_pin_version = 0 } = req.body ?? {};
  if (store_id && store_id !== req.store_id) {
    return res.status(403).json({ ok: false, error: 'Aislamiento de tienda violado' });
  }

  const client = await pool.connect();
  try {
    const since = cursor_time ? new Date(cursor_time) : new Date(0);
    const maxItems = Math.min(Math.max(Number(limit), 1), 500);

    const { rows: products } = await client.query(
      `SELECT id, barcode, name, category, unit_price_cents, is_active, updated_at, server_updated_at
         FROM cloud_products
        WHERE store_id = $1 AND server_updated_at > $2
        ORDER BY server_updated_at ASC, id ASC
        LIMIT $3`,
      [req.store_id, since, maxItems]
    );

    const { rows: storeRows } = await client.query(
      'SELECT admin_pin_hash, admin_pin_salt, pin_version FROM stores WHERE id = $1',
      [req.store_id]
    );
    const storeInfo = storeRows[0] || {};
    const pinChanged = Number(storeInfo.pin_version ?? 1) > Number(current_pin_version ?? 0);

    const hasMore = products.length >= maxItems;
    const nextCursorTime = products.length > 0 ? products[products.length - 1].server_updated_at : cursor_time;
    const nextCursorId = products.length > 0 ? products[products.length - 1].id : null;

    res.json({
      ok: true,
      data: {
        products_upsert: products,
        pin_update: {
          has_changed: pinChanged,
          pin_version: storeInfo.pin_version,
          admin_pin_hash: pinChanged ? storeInfo.admin_pin_hash : undefined,
          admin_pin_salt: pinChanged ? storeInfo.admin_pin_salt : undefined
        },
        has_more: hasMore,
        next_cursor_time: nextCursorTime,
        next_cursor_id: nextCursorId,
        server_time: new Date().toISOString()
      }
    });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
});

export default router;
