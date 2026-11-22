-- SOLO DESARROLLO. No es una migración: ejecútalo a mano en el SQL Editor de Supabase.

-- Bodega, celular y productos
INSERT INTO stores (id, code, name, owner_name, admin_pin_hash, admin_pin_salt)
VALUES ('11111111-1111-1111-1111-111111111111', 'DEV-0001', 'Bodega de desarrollo', 'Dueño', 'x', 'x');

INSERT INTO store_devices (store_id, id, device_name, sync_token_hash)
VALUES ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'Celular dev', 'dev-token-hash');

INSERT INTO cloud_products (store_id, id, barcode, name, category, unit_price_cents) VALUES
 ('11111111-1111-1111-1111-111111111111', '33333333-0000-0000-0000-000000000001', '7750001', 'Arroz 1kg',  'Abarrotes',  450),
 ('11111111-1111-1111-1111-111111111111', '33333333-0000-0000-0000-000000000002', '7750002', 'Gaseosa 1L', 'gaseosas ', 350);

-- Alias: otro celular creó el mismo producto de gaseosa con otro UUID
INSERT INTO cloud_product_aliases (store_id, alias_product_id, canonical_product_id)
VALUES ('11111111-1111-1111-1111-111111111111', '33333333-0000-0000-0000-0000000000a2',
        '33333333-0000-0000-0000-000000000002');

-- Histórico de precios y costos
INSERT INTO cloud_product_price_history (store_id, device_id, local_id, product_id, unit_price_cents, effective_from) VALUES
 ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 1, '33333333-0000-0000-0000-000000000001', 400, '2026-10-01T00:00:00Z'),
 ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 2, '33333333-0000-0000-0000-000000000001', 450, '2026-11-01T00:00:00Z'),
 ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 3, '33333333-0000-0000-0000-000000000002', 350, '2026-10-01T00:00:00Z');

INSERT INTO cloud_product_costs (store_id, product_id, cost_cents, effective_from) VALUES
 ('11111111-1111-1111-1111-111111111111', '33333333-0000-0000-0000-000000000001', 380, '2026-10-01T00:00:00Z'),
 ('11111111-1111-1111-1111-111111111111', '33333333-0000-0000-0000-000000000002', 250, '2026-10-01T00:00:00Z');

-- Ventas: 1 efectivo con vuelto, 1 Yape con vuelto, 1 anulada, 1 Yape con el producto alias
INSERT INTO cloud_sale_headers
 (store_id, id, device_id, sale_date, sold_at, total_cents, payment_method, amount_paid_cents, change_cents, status, voided_at, void_reason) VALUES
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', '2026-11-02', '2026-11-02T14:10:00Z', 1250, 'cash', 2000, 750, 'completed', NULL, NULL),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', '2026-11-02', '2026-11-02T15:30:00Z',  450, 'yape', 1000, 550, 'completed', NULL, NULL),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', '2026-11-02', '2026-11-02T16:00:00Z',  700, 'cash',  700,   0, 'voided', '2026-11-02T16:05:00Z', 'Error de cobro'),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', '2026-11-02', '2026-11-02T18:45:00Z', 1050, 'yape', 1050,   0, 'completed', NULL, NULL);

INSERT INTO cloud_sale_details
 (store_id, sale_id, line_no, product_id, barcode, product_name, category, quantity, unit_price_cents, subtotal_cents) VALUES
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', 1, '33333333-0000-0000-0000-000000000001', '7750001', 'Arroz 1kg',        'Abarrotes', 2, 450,  900),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', 2, '33333333-0000-0000-0000-000000000002', '7750002', 'Gaseosa 1L',       'Gaseosas',  1, 350,  350),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002', 1, '33333333-0000-0000-0000-000000000001', '7750001', 'Arroz 1kg',        'Abarrotes', 1, 450,  450),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000003', 1, '33333333-0000-0000-0000-000000000002', '7750002', 'Gaseosa 1L',       'Gaseosas',  2, 350,  700),
 ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000004', 1, '33333333-0000-0000-0000-0000000000a2', '7750002', 'Gaseosa Inca 1L',  'gaseosas ', 3, 350, 1050);
